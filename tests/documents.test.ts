import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as docs from "../src/server/services/documents";
import { AppError } from "../src/server/errors";
import { auditFor, closeDb, insertHuman, mcp, q, resetDb, useFakeIdentity, web } from "./helpers";

let anna: string, bob: string, root: string;
beforeAll(async () => { await resetDb(); useFakeIdentity(); root = await insertHuman("Root", "superuser"); anna = await insertHuman("Anna"); bob = await insertHuman("Bob"); });
afterAll(closeDb);

const base = { type: "prompt" as const, title: "Summarise a ticket", description: "Short summaries", content: "# Hello\nSummarise the ticket.", tags: ["Support", "support", "summaries"] };
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof AppError ? e.code : "crash"; } };

describe("documents: CRUD, revisions, sharing ids", () => {
  it("creates revision 1 with a stable random short id, normalised tags, and attribution", async () => {
    const d = await docs.createDocument(web(anna), base);
    expect(d.revision).toBe(1);
    expect(d.shortId).toMatch(/^[a-z2-9]{10}$/);
    expect(d.tags).toEqual(["support", "summaries"]);
    expect(d.createdBy).toMatchObject({ id: anna, kind: "human" });
    const revs = await q("SELECT * FROM document_revisions WHERE document_id=$1", [d.id]);
    expect(revs).toHaveLength(1);
    expect(revs[0].content_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("another regular user can edit; short id and creator are preserved; each edit adds an immutable revision", async () => {
    const d = await docs.createDocument(web(anna), base);
    const u = await docs.updateDocument(web(bob), { id: d.id }, { expectedRevision: 1, title: "Better title" });
    expect(u.revision).toBe(2);
    expect(u.shortId).toBe(d.shortId);
    expect(u.createdBy.id).toBe(anna);
    expect(u.updatedBy.id).toBe(bob);
    const r1 = await docs.getRevision(web(anna), { shortId: d.shortId }, 1);
    expect(r1.title).toBe(base.title);
    const list = await docs.listRevisions(web(anna), { shortId: d.shortId });
    expect(list.items.map((x) => x.revision)).toEqual([2, 1]);
    await expect(q("UPDATE document_revisions SET title='x' WHERE document_id=$1", [d.id])).rejects.toThrow(/append-only/);
    await expect(q("DELETE FROM document_revisions WHERE document_id=$1", [d.id])).rejects.toThrow(/append-only/);
    await expect(q("UPDATE documents SET short_id='aaaaaaaaaa' WHERE id=$1", [d.id])).rejects.toThrow(/immutable/);
    await expect(q("DELETE FROM documents WHERE id=$1", [d.id])).rejects.toThrow(/hard-deleted/);
  });

  it("reads by id and by short id; rejects malformed refs as not found; no-op updates are rejected", async () => {
    const d = await docs.createDocument(web(anna), base);
    expect((await docs.getDocument(web(bob), { id: d.id })).content).toBe(base.content);
    expect((await docs.getDocument(web(bob), { shortId: d.shortId })).id).toBe(d.id);
    expect(await code(docs.getDocument(web(bob), { shortId: "nope" }))).toBe("not_found");
    expect(await code(docs.getDocument(web(bob), { id: "not-a-uuid" }))).toBe("not_found");
    expect(await code(docs.updateDocument(web(bob), { id: d.id }, { expectedRevision: 1, title: base.title }))).toBe("validation");
  });

  it("validates input and refuses unknown fields (no smuggled actor ids)", async () => {
    expect(await code(docs.createDocument(web(anna), { ...base, title: "" }))).toBe("validation");
    expect(await code(docs.createDocument(web(anna), { ...base, type: "script" }))).toBe("validation");
    expect(await code(docs.createDocument(web(anna), { ...base, createdBy: bob }))).toBe("validation");
    expect(await code(docs.createDocument(web(anna), { ...base, content: "x".repeat(100_001) }))).toBe("validation");
  });
});

describe("optimistic concurrency", () => {
  it("stale update returns a structured conflict and overwrites nothing", async () => {
    const d = await docs.createDocument(web(anna), base);
    await docs.updateDocument(web(bob), { id: d.id }, { expectedRevision: 1, content: "Bob's edit" });
    const err = await docs.updateDocument(web(anna), { id: d.id }, { expectedRevision: 1, content: "Anna's edit" }).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("conflict");
    expect(err.details).toMatchObject({ expectedRevision: 1, currentRevision: 2, currentUpdatedBy: "Bob" });
    expect((await docs.getDocument(web(anna), { id: d.id })).content).toBe("Bob's edit");
    expect((await auditFor("document.update")).some((e) => e.outcome === "failure" && e.reason_code === "conflict")).toBe(true);
  });

  it("20 simultaneous edits from the same revision: exactly one wins, 19 conflicts, no lost revision numbers", async () => {
    const d = await docs.createDocument(web(anna), base);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      docs.updateDocument(web(i % 2 ? anna : bob), { id: d.id }, { expectedRevision: 1, content: `edit ${i}` }).then(() => "ok", (e) => e.code ?? e.message)));
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "conflict"), JSON.stringify([...new Set(results)])).toHaveLength(19);
    const revs = await q("SELECT revision FROM document_revisions WHERE document_id=$1 ORDER BY revision", [d.id]);
    expect(revs.map((r) => r.revision)).toEqual([1, 2]);
  });

  it("deletion also requires the current revision", async () => {
    const d = await docs.createDocument(web(anna), base);
    await docs.updateDocument(web(bob), { id: d.id }, { expectedRevision: 1, content: "changed" });
    expect(await code(docs.deleteDocument(web(anna), { id: d.id }, { expectedRevision: 1 }))).toBe("conflict");
    expect((await docs.getDocument(web(anna), { id: d.id })).revision).toBe(2);
    expect(await code(docs.deleteDocument(web(anna), { id: d.id }, {} as any))).toBe("validation");
  });
});

describe("soft deletion", () => {
  it("deleted documents vanish from get, list, search, links and revisions, but history and audit remain", async () => {
    const d = await docs.createDocument(web(anna), { ...base, title: "Zebra unique title" });
    const del = await docs.deleteDocument(web(bob), { shortId: d.shortId }, { expectedRevision: 1 });
    expect(del).toMatchObject({ deleted: true, revision: 2 });
    expect(await code(docs.getDocument(web(anna), { id: d.id }))).toBe("not_found");
    expect(await code(docs.getDocument(mcp(anna), { shortId: d.shortId }))).toBe("not_found");
    expect(await code(docs.listRevisions(web(anna), { id: d.id }))).toBe("not_found");
    expect(await code(docs.getRevision(web(anna), { id: d.id }, 1))).toBe("not_found");
    expect(await code(docs.updateDocument(web(anna), { id: d.id }, { expectedRevision: 2, title: "x" }))).toBe("not_found");
    expect(await code(docs.deleteDocument(web(anna), { id: d.id }, { expectedRevision: 2 }))).toBe("not_found");
    const s = await docs.searchDocuments(web(anna), { q: "Zebra" });
    expect(s.items).toHaveLength(0);
    expect((await docs.listDocuments(web(anna), { limit: 50 })).items.find((i) => i.id === d.id)).toBeUndefined();
    expect(await q("SELECT count(*)::int AS n FROM document_revisions WHERE document_id=$1", [d.id])).toEqual([{ n: 2 }]);
    expect(await q("SELECT 1 FROM audit_events WHERE target_id=$1 AND action='document.delete'", [d.id])).toHaveLength(1);
  });
});

describe("list and search", () => {
  it("paginates without duplicates or gaps, filters, searches title/description/tags/content, returns excerpts only", async () => {
    await resetDb(); useFakeIdentity(); root = await insertHuman("Root", "superuser"); anna = await insertHuman("Anna"); bob = await insertHuman("Bob");
    for (let i = 0; i < 7; i++) await docs.createDocument(web(i % 2 ? anna : bob), { type: i % 3 ? "prompt" : "skill", title: `Doc ${i}`, description: i === 2 ? "contains pineapple" : "", content: i === 4 ? "body has kumquat deep inside" : "plain body " + "x".repeat(500), tags: i === 5 ? ["finance"] : ["general"] });
    const seen: string[] = [];
    let cursor: string | undefined;
    do { const r = await docs.listDocuments(web(anna), { limit: 3, cursor }); seen.push(...r.items.map((i) => i.id)); cursor = r.nextCursor ?? undefined; } while (cursor);
    expect(seen).toHaveLength(7); expect(new Set(seen).size).toBe(7);
    expect((await docs.listDocuments(web(anna), { type: "skill" })).items.every((i) => i.type === "skill")).toBe(true);
    expect((await docs.listDocuments(web(anna), { tags: ["finance"] })).items.map((i) => i.title)).toEqual(["Doc 5"]);
    expect((await docs.listDocuments(web(anna), { createdBy: anna })).items.every((i) => i.createdBy.id === anna)).toBe(true);
    expect((await docs.listDocuments(web(anna), { modifiedAfter: new Date(Date.now() + 60_000) as any })).items).toHaveLength(0);
    for (const [term, title] of [["pineapple", "Doc 2"], ["kumquat", "Doc 4"], ["finance", "Doc 5"], ["Doc 6", "Doc 6"]]) {
      const r = await docs.searchDocuments(web(anna), { q: term });
      expect(r.items.map((i) => i.title)).toContain(title);
    }
    const r = await docs.listDocuments(web(anna), {});
    expect(r.items[0]).not.toHaveProperty("content");
    expect(r.items[0].excerpt.length).toBeLessThanOrEqual(230);
    expect(await code(docs.listDocuments(web(anna), { limit: 500 }))).toBe("validation");
  });

  it("treats LIKE wildcards in the query literally", async () => {
    const r = await docs.searchDocuments(web(anna), { q: "100%" });
    expect(r.items).toHaveLength(0);
  });
});

describe("audit consistency", () => {
  it("a successful mutation and its audit record commit together; if the audit write fails the change rolls back", async () => {
    const d = await docs.createDocument(web(anna), base);
    await q(`CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit down'; END $$`);
    await q(`CREATE TRIGGER fail_audit_trg BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action='document.update' AND NEW.outcome='success') EXECUTE FUNCTION fail_audit()`);
    try {
      await expect(docs.updateDocument(web(anna), { id: d.id }, { expectedRevision: 1, title: "should not stick" })).rejects.toThrow();
    } finally { await q("DROP TRIGGER fail_audit_trg ON audit_events; DROP FUNCTION fail_audit()"); }
    const after = await docs.getDocument(web(anna), { id: d.id });
    expect(after.revision).toBe(1);
    expect(after.title).toBe(base.title);
    expect(await q("SELECT 1 FROM document_revisions WHERE document_id=$1 AND revision=2", [d.id])).toHaveLength(0);
  });

  it("content reads fail closed when the read cannot be audited", async () => {
    const d = await docs.createDocument(web(anna), base);
    await q(`CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit down'; END $$`);
    await q(`CREATE TRIGGER fail_audit_trg BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action IN ('document.read','document.list')) EXECUTE FUNCTION fail_audit()`);
    try {
      await expect(docs.getDocument(web(anna), { id: d.id })).rejects.toThrow();            // strict
      await expect(docs.listDocuments(web(anna), {})).resolves.toBeTruthy();                  // best effort: still serves, logs the failure
    } finally { await q("DROP TRIGGER fail_audit_trg ON audit_events; DROP FUNCTION fail_audit()"); }
  });

  it("records who did what, with channel, credential, revisions, request id, ip, and no document body or search text", async () => {
    const d = await docs.createDocument(web(anna), { ...base, content: "SECRET-BODY-TEXT" });
    await docs.updateDocument(mcp(bob, { credentialId: "cred-1", requestId: "rq-xyz", ip: "198.51.100.1" }), { id: d.id }, { expectedRevision: 1, content: "SECRET-BODY-TEXT v2" });
    await docs.searchDocuments(web(anna), { q: "very-private-search-words" });
    const [ev] = (await auditFor("document.update")).filter((e) => e.target_id === d.id);
    expect(ev).toMatchObject({ actor_account_id: bob, actor_kind: "human", channel: "mcp", credential_id: "cred-1", revision_from: 1, revision_to: 2, outcome: "success", request_id: "rq-xyz", source_ip: "198.51.100.1" });
    const all = JSON.stringify(await q("SELECT * FROM audit_events"));
    expect(all).not.toContain("SECRET-BODY-TEXT");
    expect(all).not.toContain("very-private-search-words");
    const [s] = (await auditFor("document.search")).slice(-1);
    expect(s.metadata).toMatchObject({ hasQuery: true, queryLength: 25 });
  });

  it("audit events cannot be updated, deleted or truncated even by the application's database role", async () => {
    await expect(q("UPDATE audit_events SET outcome='success'")).rejects.toThrow(/append-only/);
    await expect(q("DELETE FROM audit_events")).rejects.toThrow(/append-only/);
    await expect(q("TRUNCATE audit_events")).rejects.toThrow(/append-only/);
  });
});
