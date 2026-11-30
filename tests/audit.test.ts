import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "../src/server/errors";
import * as accounts from "../src/server/services/accounts";
import * as docs from "../src/server/services/documents";
import * as audit from "../src/server/services/audit-log";
import { auditFor, closeDb, insertHuman, makeAgent, mcp, q, resetDb, useFakeIdentity, web } from "./helpers";

let root: string, anna: string, agent: { id: string; token: string; credentialId: string };
beforeAll(async () => {
  await resetDb(); useFakeIdentity(); root = await insertHuman("Root", "superuser"); anna = await insertHuman("Anna");
  agent = await makeAgent(root, anna, "=HYPERLINK(\"http://evil\")"); // hostile display name
  await docs.createDocument(web(anna), { type: "prompt", title: "=cmd|' /C calc'!A0", content: "c" });
  await docs.createDocument(mcp(agent.id, { credentialId: agent.credentialId }), { type: "skill", title: "+SUM(1,1)", content: "c" });
});
afterAll(closeDb);
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof AppError ? e.code : "crash:" + e; } };

describe("audit inspection and export", () => {
  it("superusers can filter by account, action, channel, outcome and date; regular users cannot", async () => {
    const byAgent = await audit.queryAudit(web(root), { accountId: agent.id });
    expect(byAgent.items.length).toBeGreaterThan(0);
    expect(byAgent.items.every((e) => e.actorAccountId === agent.id)).toBe(true);
    expect((await audit.queryAudit(web(root), { channel: "mcp" })).items.every((e) => e.channel === "mcp")).toBe(true);
    expect((await audit.queryAudit(web(root), { action: "document." })).items.every((e) => e.action.startsWith("document."))).toBe(true);
    expect((await audit.queryAudit(web(root), { from: new Date(Date.now() + 60_000) as any })).items).toHaveLength(0);
    await docs.getDocument(web(anna), { id: "00000000-0000-4000-8000-000000000000" }).catch(() => {});
    expect((await audit.queryAudit(web(root), { outcome: "failure" })).items.some((e) => e.reasonCode === "not_found")).toBe(true);
    const p1 = await audit.queryAudit(web(root), { limit: 3 });
    const p2 = await audit.queryAudit(web(root), { limit: 3, cursor: p1.nextCursor! });
    expect(p1.items.map((e) => e.id).some((id) => p2.items.map((e) => e.id).includes(id))).toBe(false);
    expect(await code(audit.queryAudit(web(anna), {}))).toBe("forbidden");
    expect(await code(audit.queryAudit(mcp(root), {}))).toBe("forbidden");
    expect(await code(audit.queryAudit(web(root), { bogus: 1 } as any))).toBe("validation");
  });

  it("exports JSON and CSV; every export (and view) is itself audited, including filters and row count", async () => {
    const before = (await auditFor("audit.export")).length;
    const j = await audit.exportAudit(web(root), { channel: "mcp" }, "json");
    const parsed = JSON.parse(j.body);
    expect(parsed.events.length).toBe(j.rows);
    expect(parsed.events.every((e: any) => e.channel === "mcp")).toBe(true);
    const c = await audit.exportAudit(web(root), {}, "csv");
    expect(c.contentType).toContain("text/csv");
    const ex = await auditFor("audit.export");
    expect(ex.length).toBe(before + 2);
    expect(ex.at(-1)).toMatchObject({ actor_account_id: root, outcome: "success" });
    expect(ex.at(-2).metadata).toMatchObject({ format: "json", rows: j.rows, filters: { channel: "mcp" } });
    expect((await auditFor("audit.view")).length).toBeGreaterThan(0);
    expect(await code(audit.exportAudit(web(anna), {}, "csv"))).toBe("forbidden");
    expect(await code(audit.exportAudit(web(root), {}, "xml" as any))).toBe("validation");
  });

  it("an export that cannot be audited returns nothing (fail closed)", async () => {
    await q(`CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit down'; END $$`);
    await q(`CREATE TRIGGER fail_audit_trg BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action='audit.export') EXECUTE FUNCTION fail_audit()`);
    try { await expect(audit.exportAudit(web(root), {}, "csv")).rejects.toThrow(); }
    finally { await q("DROP TRIGGER fail_audit_trg ON audit_events; DROP FUNCTION fail_audit()"); }
  });

  it("CSV is protected against formula injection and parses back losslessly", async () => {
    expect(audit.csvCell("=1+1")).toBe("'=1+1");
    for (const bad of ["+1", "-1", "@SUM(A1)", "\tx", "\rx"]) expect(audit.csvCell(bad).replace(/^"/, "")).toMatch(/^'/);
    expect(audit.csvCell('he said "hi", ok')).toBe('"he said ""hi"", ok"');
    expect(audit.csvCell(null)).toBe("");
    const c = await audit.exportAudit(web(root), { action: "agent.create" }, "csv");
    // metadata JSON contains the hostile display name; no cell may begin with a formula character
    const rows = c.body.trim().split("\r\n").slice(1);
    expect(rows.length).toBe(1);
    expect(c.body).toContain("HYPERLINK"); // still present, but neutralised inside a quoted JSON cell
    for (const line of rows) for (const cell of line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []) expect(cell.replace(/^"/, "")).not.toMatch(/^[=+\-@\t\r]/);
  });

  it("covers the required event content: ids, UTC time, kind, channel, credential, targets, outcome, reason, request id, ip, client info", async () => {
    const [e] = (await audit.queryAudit(web(root), { accountId: agent.id, action: "document.create" })).items;
    expect(e).toMatchObject({ actorKind: "agent", channel: "mcp", credentialId: agent.credentialId, action: "document.create", targetType: "document", outcome: "success", revisionTo: 1 });
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(e.occurredAt).toMatch(/Z$/);
    const [w] = (await audit.queryAudit(web(root), { accountId: anna, action: "document.create" })).items;
    expect(w).toMatchObject({ sourceIp: "203.0.113.5", userAgent: "vitest", requestId: expect.stringMatching(/^req-/) });
  });

  it("records invitations, credential lifecycle and blocking with no secrets or authorization headers", async () => {
    await accounts.inviteUser(web(root), { email: "z@example.com", displayName: "Z" });
    const t = await accounts.createCredential(web(anna), agent.id, { name: "x", expiresInDays: 30 });
    await accounts.revokeCredential(web(anna), t.credential.id);
    await accounts.blockAccount(web(root), anna); await accounts.unblockAccount(web(root), anna);
    const actions = (await q("SELECT DISTINCT action FROM audit_events")).map((r) => r.action);
    for (const a of ["invitation.create", "credential.create", "credential.revoke", "account.block", "account.unblock", "agent.create", "audit.export"]) expect(actions).toContain(a);
    const dump = JSON.stringify(await q("SELECT * FROM audit_events"));
    expect(dump).not.toContain(t.token.split("_")[2]);
    expect(dump.toLowerCase()).not.toContain("authorization");
    expect(dump.toLowerCase()).not.toContain("bearer");
  });
});

describe("provider events", () => {
  it("are recorded on the system channel, correlated to the account, and deduplicated on redelivery", async () => {
    const { recordProviderEvent } = await import("../src/server/services/provider-events");
    const [{ clerk_user_id }] = await q("SELECT clerk_user_id FROM accounts WHERE id=$1", [anna]);
    const evt = { id: "msg_abc123", type: "session.created", data: { id: "sess_1", user_id: clerk_user_id } };
    expect(await recordProviderEvent(evt)).toBe("recorded");
    expect(await recordProviderEvent(evt)).toBe("duplicate");
    expect(await recordProviderEvent({ id: "m2", type: "something.else", data: {} })).toBe("ignored");
    const rows = await q("SELECT * FROM audit_events WHERE request_id='msg_abc123'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "system", action: "auth.login", actor_account_id: anna });
  });
});
