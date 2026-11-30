import type pg from "pg";
import { z } from "zod";
import { auditBestEffort, insertAudit } from "../audit";
import { authorize } from "../authz";
import { getPool, tx } from "../db";
import { AppError } from "../errors";
import { newShortId, sha256, SHORT_ID_RE, UUID_RE } from "../ids";
import type { Principal } from "../types";
import { createDocSchema, docRefSchema, parse, updateDocSchema } from "../validation";

export type DocRef = { id?: string; shortId?: string };
export const PAGE_MAX = 50;

const DOC_COLS = `d.id, d.short_id, d.type, d.title, d.description, d.tags, d.created_by, d.updated_by, d.created_at, d.updated_at,
  d.current_revision, cb.display_name AS created_by_name, cb.kind AS created_by_kind, ub.display_name AS updated_by_name, ub.kind AS updated_by_kind`;
const JOINS = `FROM documents d JOIN accounts cb ON cb.id = d.created_by JOIN accounts ub ON ub.id = d.updated_by`;

function shape(r: any) {
  return {
    id: r.id, shortId: r.short_id, type: r.type as "skill" | "prompt", title: r.title as string, description: r.description as string, tags: r.tags as string[],
    createdBy: { id: r.created_by as string, name: r.created_by_name as string, kind: r.created_by_kind as "human" | "agent" },
    updatedBy: { id: r.updated_by as string, name: r.updated_by_name as string, kind: r.updated_by_kind as "human" | "agent" },
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.current_revision,
    link: `/d/${r.short_id}`,
  };
}
export type DocumentMeta = ReturnType<typeof shape>;
export type DocumentFull = DocumentMeta & { content: string };

function where(ref: DocRef) {
  const { id, shortId } = parse(docRefSchema, ref);
  if (id) { if (!UUID_RE.test(id)) throw new AppError("not_found", "Document not found."); return { col: "d.id", val: id }; }
  if (!SHORT_ID_RE.test(shortId!)) throw new AppError("not_found", "Document not found.");
  return { col: "d.short_id", val: shortId! };
}

// ---------- list / search ----------
export const listSchema = z.object({
  q: z.string().trim().max(200).optional(),
  type: z.enum(["skill", "prompt"]).optional(),
  tags: z.array(z.string().trim().toLowerCase()).max(10).optional(),
  createdBy: z.string().uuid().optional(),
  modifiedAfter: z.coerce.date().optional(),
  modifiedBefore: z.coerce.date().optional(),
  limit: z.number().int().min(1).max(PAGE_MAX).default(20),
  cursor: z.string().max(300).optional(),
}).strict();
export type ListInput = z.input<typeof listSchema>;

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function dec<T>(c: string): T {
  try { return JSON.parse(Buffer.from(c, "base64url").toString()); } catch { throw new AppError("validation", "Invalid cursor."); }
}

function excerpt(text: string, q?: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  let start = 0;
  if (q) {
    const i = flat.toLowerCase().indexOf(q.toLowerCase().split(/\s+/)[0] ?? "");
    if (i > 80) start = i - 60;
  }
  return (start > 0 ? "…" : "") + flat.slice(start, start + 220) + (flat.length > start + 220 ? "…" : "");
}

async function query(p: Principal, input: ListInput, action: "document.list" | "document.search") {
  const f = parse(listSchema, input);
  await authorize(p, "documents", action);
  const params: unknown[] = [];
  const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const conds = ["d.deleted_at IS NULL"];
  if (f.type) conds.push(`d.type = ${add(f.type)}`);
  if (f.tags?.length) conds.push(`d.tags @> ${add(f.tags)}::text[]`);
  if (f.createdBy) conds.push(`d.created_by = ${add(f.createdBy)}`);
  if (f.modifiedAfter) conds.push(`d.updated_at >= ${add(f.modifiedAfter)}`);
  if (f.modifiedBefore) conds.push(`d.updated_at < ${add(f.modifiedBefore)}`);

  let order = "d.updated_at DESC, d.id DESC";
  let offset = 0;
  let keyset = false;
  let rank = "";
  if (f.q) {
    const qv = add(f.q);
    const like = add(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`);
    conds.push(`(d.search_tsv @@ websearch_to_tsquery('simple', ${qv}) OR d.title ILIKE ${like} OR d.description ILIKE ${like}
      OR d.content_md ILIKE ${like} OR array_to_string(d.tags,' ') ILIKE ${like})`);
    rank = `, ts_rank(d.search_tsv, websearch_to_tsquery('simple', ${qv})) AS rank`;
    order = "rank DESC, d.updated_at DESC, d.id DESC";
    offset = f.cursor ? Math.min(dec<{ o: number }>(f.cursor).o, 1000) : 0;
  } else if (f.cursor) {
    keyset = true;
    const c = dec<{ t: string; id: string }>(f.cursor);
    if (!UUID_RE.test(c.id) || isNaN(Date.parse(c.t))) throw new AppError("validation", "Invalid cursor.");
    conds.push(`(d.updated_at, d.id) < (${add(c.t)}::timestamptz, ${add(c.id)}::uuid)`);
  }
  const sql = `SELECT ${DOC_COLS}, left(d.content_md, 4000) AS head ${rank} ${JOINS} WHERE ${conds.join(" AND ")}
    ORDER BY ${order} LIMIT ${f.limit + 1} ${f.q ? `OFFSET ${offset}` : ""}`;
  const rows = (await getPool().query(sql, params)).rows;
  const more = rows.length > f.limit;
  const page = rows.slice(0, f.limit);
  const last = page[page.length - 1];
  const nextCursor = !more ? null : f.q ? enc({ o: offset + f.limit }) : enc({ t: last.updated_at.toISOString(), id: last.id });
  void keyset;
  await auditBestEffort(p, {
    action, outcome: "success", actorId: p.accountId,
    metadata: { count: page.length, hasQuery: !!f.q, queryLength: f.q?.length, filters: { type: f.type, tags: f.tags, createdBy: f.createdBy, hasDateRange: !!(f.modifiedAfter || f.modifiedBefore) } },
  });
  return {
    items: page.map((r) => ({ ...shape(r), excerpt: excerpt(r.description ? `${r.description} — ${r.head}` : r.head, f.q) })),
    nextCursor,
  };
}
export const listDocuments = (p: Principal, input: ListInput = {}) => query(p, { ...input, q: undefined }, "document.list");
export const searchDocuments = (p: Principal, input: ListInput & { q: string }) => {
  if (!input.q?.trim()) throw new AppError("validation", "q: Enter something to search for.", { fields: { q: "required" } });
  return query(p, input, "document.search");
};

// ---------- read ----------
export async function getDocument(p: Principal, ref: DocRef): Promise<DocumentFull> {
  const actor = await authorize(p, "documents", "document.read");
  const w = where(ref);
  const r = await getPool().query(`SELECT ${DOC_COLS}, d.content_md ${JOINS} WHERE ${w.col} = $1 AND d.deleted_at IS NULL`, [w.val]);
  if (!r.rows[0]) {
    await auditBestEffort(p, { action: "document.read", outcome: "failure", reasonCode: "not_found", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: w.val });
    throw new AppError("not_found", "Document not found. It may have been deleted, or the link is wrong.");
  }
  const doc = r.rows[0];
  // Strict: if we cannot record the read, we do not return the content.
  await insertAudit(getPool(), p, { action: "document.read", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: doc.id, revisionTo: doc.current_revision });
  return { ...shape(doc), content: doc.content_md };
}

// ---------- create ----------
export async function createDocument(p: Principal, input: unknown): Promise<DocumentFull> {
  const actor = await authorize(p, "documents", "document.create");
  const v = parse(createDocSchema, input);
  return tx(async (c) => {
    let row: any;
    for (let attempt = 0; attempt < 8 && !row; attempt++) {
      const r = await c.query(
        `INSERT INTO documents (short_id, type, title, description, content_md, tags, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7) ON CONFLICT (short_id) DO NOTHING RETURNING id`,
        [newShortId(), v.type, v.title, v.description, v.content, v.tags, actor.id],
      );
      row = r.rows[0];
    }
    if (!row) throw new AppError("unavailable", "Could not allocate a sharing identifier. Please try again.");
    await insertRevision(c, row.id, 1, v, false, actor.id);
    await insertAudit(c, p, { action: "document.create", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: row.id, revisionTo: 1, metadata: { type: v.type } });
    return fetchFull(c, row.id);
  });
}

async function insertRevision(c: pg.PoolClient, docId: string, rev: number, v: { type: string; title: string; description: string; content: string; tags: string[] }, isDeletion: boolean, by: string) {
  await c.query(
    `INSERT INTO document_revisions (document_id, revision, type, title, description, content_md, tags, is_deletion, edited_by, content_sha256)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [docId, rev, v.type, v.title, v.description, v.content, v.tags, isDeletion, by, sha256(v.content)],
  );
}
async function fetchFull(c: pg.PoolClient, id: string): Promise<DocumentFull> {
  const r = await c.query(`SELECT ${DOC_COLS}, d.content_md ${JOINS} WHERE d.id = $1`, [id]);
  return { ...shape(r.rows[0]), content: r.rows[0].content_md };
}

/**
 * Lock the document row ALONE. Joining other tables here is a trap: under READ COMMITTED a waiting writer re-checks the
 * join against stale rows of the joined table and can wrongly see "no row" instead of the conflict.
 */
async function lockDoc(c: pg.PoolClient, w: { col: string; val: string }) {
  const r = await c.query(`SELECT d.* FROM documents d WHERE ${w.col} = $1 FOR UPDATE`, [w.val]);
  const cur = r.rows[0];
  if (cur) cur.updated_by_name = (await c.query(`SELECT display_name FROM accounts WHERE id=$1`, [cur.updated_by])).rows[0]?.display_name;
  return cur;
}

function conflict(cur: any, expected: number) {
  return new AppError("conflict", `This document changed since you opened it (you had revision ${expected}; it is now revision ${cur.current_revision}). Nothing was overwritten.`, {
    expectedRevision: expected, currentRevision: cur.current_revision, currentUpdatedBy: cur.updated_by_name, currentUpdatedAt: cur.updated_at.toISOString(),
  });
}

// ---------- update ----------
export async function updateDocument(p: Principal, ref: DocRef, input: unknown): Promise<DocumentFull> {
  const actor = await authorize(p, "documents", "document.update");
  const w = where(ref);
  const v = parse(updateDocSchema, input);
  try {
    return await tx(async (c) => {
      const cur = await lockDoc(c, w);
      if (!cur || cur.deleted_at) throw new AppError("not_found", "Document not found. It may have been deleted.");
      if (cur.current_revision !== v.expectedRevision) throw conflict(cur, v.expectedRevision);
      const next = {
        type: v.type ?? cur.type, title: v.title ?? cur.title, description: v.description ?? cur.description,
        content: v.content ?? cur.content_md, tags: v.tags ?? cur.tags,
      };
      const changed = next.type !== cur.type || next.title !== cur.title || next.description !== cur.description ||
        next.content !== cur.content_md || next.tags.join("\u0000") !== cur.tags.join("\u0000");
      if (!changed) throw new AppError("validation", "Nothing to save: no fields changed.", { reason: "no_change" });
      const rev = cur.current_revision + 1;
      await c.query(
        `UPDATE documents SET type=$2, title=$3, description=$4, content_md=$5, tags=$6, updated_by=$7, updated_at=now(), current_revision=$8 WHERE id=$1`,
        [cur.id, next.type, next.title, next.description, next.content, next.tags, actor.id, rev]);
      await insertRevision(c, cur.id, rev, next, false, actor.id);
      await insertAudit(c, p, { action: "document.update", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: cur.id, revisionFrom: cur.current_revision, revisionTo: rev });
      return fetchFull(c, cur.id);
    });
  } catch (e) {
    if (e instanceof AppError && e.code === "conflict") {
      await auditBestEffort(p, { action: "document.update", outcome: "failure", reasonCode: "conflict", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: w.val, revisionFrom: v.expectedRevision, revisionTo: e.details.currentRevision as number });
    }
    throw e;
  }
}

// ---------- delete (soft) ----------
export async function deleteDocument(p: Principal, ref: DocRef, input: { expectedRevision: number }) {
  const actor = await authorize(p, "documents", "document.delete");
  const w = where(ref);
  const expected = parse(z.object({ expectedRevision: z.number().int().min(1) }).strict(), input).expectedRevision;
  try {
    return await tx(async (c) => {
      const cur = await lockDoc(c, w);
      if (!cur || cur.deleted_at) throw new AppError("not_found", "Document not found. It may already have been deleted.");
      if (cur.current_revision !== expected) throw conflict(cur, expected);
      const rev = cur.current_revision + 1;
      await c.query(`UPDATE documents SET deleted_at=now(), deleted_by=$2, updated_by=$2, updated_at=now(), current_revision=$3 WHERE id=$1`, [cur.id, actor.id, rev]);
      await insertRevision(c, cur.id, rev, { type: cur.type, title: cur.title, description: cur.description, content: cur.content_md, tags: cur.tags }, true, actor.id);
      await insertAudit(c, p, { action: "document.delete", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: cur.id, revisionFrom: cur.current_revision, revisionTo: rev });
      return { id: cur.id, shortId: cur.short_id, deleted: true as const, revision: rev };
    });
  } catch (e) {
    if (e instanceof AppError && e.code === "conflict") {
      await auditBestEffort(p, { action: "document.delete", outcome: "failure", reasonCode: "conflict", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: w.val, revisionFrom: expected });
    }
    throw e;
  }
}

// ---------- revisions ----------
async function liveDocId(ref: DocRef) {
  const w = where(ref);
  const r = await getPool().query(`SELECT d.id, d.current_revision FROM documents d WHERE ${w.col} = $1 AND d.deleted_at IS NULL`, [w.val]);
  if (!r.rows[0]) throw new AppError("not_found", "Document not found. It may have been deleted, or the link is wrong.");
  return r.rows[0] as { id: string; current_revision: number };
}
const revMeta = (r: any) => ({ revision: r.revision, editedBy: { id: r.edited_by, name: r.edited_by_name, kind: r.edited_by_kind }, createdAt: r.created_at.toISOString(), title: r.title, contentSha256: r.content_sha256, isDeletion: r.is_deletion });

export async function listRevisions(p: Principal, ref: DocRef, opts: { limit?: number; cursor?: string } = {}) {
  const actor = await authorize(p, "documents", "document.revisions.list");
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), PAGE_MAX);
  const doc = await liveDocId(ref);
  const before = opts.cursor ? Number(dec<{ r: number }>(opts.cursor).r) : doc.current_revision + 1;
  const r = await getPool().query(
    `SELECT v.revision, v.title, v.created_at, v.edited_by, v.content_sha256, v.is_deletion, a.display_name AS edited_by_name, a.kind AS edited_by_kind
     FROM document_revisions v JOIN accounts a ON a.id = v.edited_by WHERE v.document_id=$1 AND v.revision < $2 ORDER BY v.revision DESC LIMIT $3`,
    [doc.id, before, limit + 1]);
  const page = r.rows.slice(0, limit);
  await auditBestEffort(p, { action: "document.revisions.list", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: doc.id, metadata: { count: page.length } });
  return { items: page.map(revMeta), nextCursor: r.rows.length > limit ? enc({ r: page[page.length - 1].revision }) : null };
}

export async function getRevision(p: Principal, ref: DocRef, revision: number) {
  const actor = await authorize(p, "documents", "document.revision.read");
  if (!Number.isInteger(revision) || revision < 1) throw new AppError("validation", "revision: must be a positive integer");
  const doc = await liveDocId(ref);
  const r = await getPool().query(
    `SELECT v.*, a.display_name AS edited_by_name, a.kind AS edited_by_kind FROM document_revisions v JOIN accounts a ON a.id = v.edited_by WHERE v.document_id=$1 AND v.revision=$2`,
    [doc.id, revision]);
  if (!r.rows[0]) throw new AppError("not_found", `Revision ${revision} does not exist for this document.`);
  await insertAudit(getPool(), p, { action: "document.revision.read", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "document", targetId: doc.id, revisionTo: revision });
  const v = r.rows[0];
  return { ...revMeta(v), documentId: doc.id, type: v.type, description: v.description, tags: v.tags, content: v.content_md };
}
