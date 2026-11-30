import { z } from "zod";
import { insertAudit } from "../audit";
import { authorize } from "../authz";
import { getPool } from "../db";
import { AppError } from "../errors";
import type { Principal } from "../types";
import { parse } from "../validation";

export const auditFilterSchema = z.object({
  accountId: z.string().uuid().optional(),
  action: z.string().trim().max(80).optional(),
  channel: z.enum(["web", "mcp", "system"]).optional(),
  outcome: z.enum(["success", "denied", "failure"]).optional(),
  targetId: z.string().trim().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
}).strict();
export type AuditFilter = z.input<typeof auditFilterSchema>;

const COLS = `e.id, e.occurred_at, e.actor_account_id, a.display_name AS actor_name, e.actor_kind, e.channel, e.credential_id, e.client_id, e.action,
  e.target_type, e.target_id, e.revision_from, e.revision_to, e.outcome, e.reason_code, e.request_id, e.source_ip, e.user_agent, e.metadata`;

function build(f: z.infer<typeof auditFilterSchema>) {
  const params: unknown[] = [];
  const add = (v: unknown) => (params.push(v), `$${params.length}`);
  const conds: string[] = [];
  if (f.accountId) conds.push(`e.actor_account_id=${add(f.accountId)}`);
  if (f.action) conds.push(`e.action LIKE ${add(f.action.replace(/[\\%_]/g, "\\$&") + "%")}`);
  if (f.channel) conds.push(`e.channel=${add(f.channel)}`);
  if (f.outcome) conds.push(`e.outcome=${add(f.outcome)}`);
  if (f.targetId) conds.push(`e.target_id=${add(f.targetId)}`);
  if (f.from) conds.push(`e.occurred_at >= ${add(f.from)}`);
  if (f.to) conds.push(`e.occurred_at < ${add(f.to)}`);
  return { params, where: conds.length ? "WHERE " + conds.join(" AND ") : "" };
}
const shape = (r: any) => ({
  id: r.id, occurredAt: r.occurred_at.toISOString(), actorAccountId: r.actor_account_id, actorName: r.actor_name, actorKind: r.actor_kind, channel: r.channel,
  credentialId: r.credential_id, clientId: r.client_id, action: r.action, targetType: r.target_type, targetId: r.target_id, revisionFrom: r.revision_from,
  revisionTo: r.revision_to, outcome: r.outcome, reasonCode: r.reason_code, requestId: r.request_id, sourceIp: r.source_ip, userAgent: r.user_agent, metadata: r.metadata,
});
export type AuditRow = ReturnType<typeof shape>;

export async function queryAudit(p: Principal, filter: AuditFilter & { limit?: number; cursor?: string } = {}) {
  const actor = await authorize(p, "admin", "audit.view");
  const { limit: l, cursor, ...rest } = filter;
  const f = parse(auditFilterSchema, rest);
  const limit = Math.min(Math.max(l ?? 50, 1), 200);
  const b = build(f);
  let where = b.where;
  if (cursor) {
    let c: { t: string; id: string };
    try { c = JSON.parse(Buffer.from(cursor, "base64url").toString()); } catch { throw new AppError("validation", "Invalid cursor."); }
    b.params.push(c.t, c.id);
    where += (where ? " AND " : "WHERE ") + `(e.occurred_at, e.id) < ($${b.params.length - 1}::timestamptz, $${b.params.length}::uuid)`;
  }
  const r = await getPool().query(`SELECT ${COLS} FROM audit_events e LEFT JOIN accounts a ON a.id=e.actor_account_id ${where} ORDER BY e.occurred_at DESC, e.id DESC LIMIT ${limit + 1}`, b.params);
  const page = r.rows.slice(0, limit);
  await insertAudit(getPool(), p, { action: "audit.view", outcome: "success", actorId: actor.id, actorKind: actor.kind, metadata: { count: page.length, filters: f as any } });
  const last = page[page.length - 1];
  return { items: page.map(shape), nextCursor: r.rows.length > limit ? Buffer.from(JSON.stringify({ t: last.occurred_at.toISOString(), id: last.id })).toString("base64url") : null };
}

export const EXPORT_MAX_ROWS = 50_000;
const CSV_COLUMNS = ["id", "occurredAt", "actorAccountId", "actorName", "actorKind", "channel", "credentialId", "clientId", "action", "targetType", "targetId", "revisionFrom", "revisionTo", "outcome", "reasonCode", "requestId", "sourceIp", "userAgent", "metadata"] as const;

/** Neutralise spreadsheet formulas: cells starting with = + - @ tab or CR are prefixed with a single quote. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(rows: AuditRow[]) {
  return [CSV_COLUMNS.join(","), ...rows.map((r) => CSV_COLUMNS.map((c) => csvCell((r as any)[c])).join(","))].join("\r\n") + "\r\n";
}

/** The export is audited BEFORE any data is returned (fail closed). */
export async function exportAudit(p: Principal, filter: AuditFilter, format: "json" | "csv") {
  const actor = await authorize(p, "admin", "audit.export");
  const f = parse(auditFilterSchema, filter);
  if (format !== "json" && format !== "csv") throw new AppError("validation", "format: use json or csv");
  const b = build(f);
  const r = await getPool().query(`SELECT ${COLS} FROM audit_events e LEFT JOIN accounts a ON a.id=e.actor_account_id ${b.where} ORDER BY e.occurred_at DESC, e.id DESC LIMIT ${EXPORT_MAX_ROWS + 1}`, b.params);
  const truncated = r.rows.length > EXPORT_MAX_ROWS;
  const rows = r.rows.slice(0, EXPORT_MAX_ROWS).map(shape);
  await insertAudit(getPool(), p, { action: "audit.export", outcome: "success", actorId: actor.id, actorKind: actor.kind, metadata: { format, rows: rows.length, truncated, filters: f as any } });
  return { body: format === "csv" ? toCsv(rows) : JSON.stringify({ exportedAt: new Date().toISOString(), truncated, events: rows }, null, 2), contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/json", truncated, rows: rows.length };
}
