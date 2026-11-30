import type { Db } from "./db";
import { getPool } from "./db";
import type { Principal } from "./types";

export interface AuditInput {
  action: string;
  outcome: "success" | "denied" | "failure";
  targetType?: string;
  targetId?: string;
  revisionFrom?: number;
  revisionTo?: number;
  reasonCode?: string;
  actorKind?: string;
  metadata?: Record<string, unknown>;
}

// Metadata keys that may be stored. Anything else is dropped, so secrets, authorization headers,
// raw search text and document bodies cannot leak in by accident.
const ALLOWED_META = new Set([
  "count", "limit", "filters", "format", "hasQuery", "queryLength", "type", "tags", "name", "email",
  "role", "previousRole", "newRole", "ownerId", "previousOwnerId", "expiresAt", "credentialPublicId",
  "clientName", "invitationId", "rows", "truncated", "displayName", "kind", "provider", "step", "error",
]);

export function sanitizeMetadata(m: Record<string, unknown> | undefined) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m ?? {})) {
    if (!ALLOWED_META.has(k)) continue;
    out[k] = typeof v === "string" && v.length > 300 ? v.slice(0, 300) + "…" : v;
  }
  return out;
}

export async function insertAudit(db: Db, p: Partial<Principal> & { channel: Principal["channel"] }, e: AuditInput & { actorId?: string | null }) {
  await db.query(
    `INSERT INTO audit_events (actor_account_id, actor_kind, channel, credential_id, client_id, action, target_type, target_id,
       revision_from, revision_to, outcome, reason_code, request_id, source_ip, user_agent, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      e.actorId ?? p.accountId ?? null, e.actorKind ?? null, p.channel, p.credentialId ?? null, p.clientId ?? null,
      e.action, e.targetType ?? null, e.targetId ?? null, e.revisionFrom ?? null, e.revisionTo ?? null,
      e.outcome, e.reasonCode ?? null, p.requestId ?? null, p.ip ?? null, p.userAgent?.slice(0, 300) ?? null,
      JSON.stringify(sanitizeMetadata(e.metadata)),
    ],
  );
}

/**
 * Failure handling policy:
 *  - successful mutations: insertAudit() inside the same transaction (atomic; if audit fails, the change rolls back)
 *  - content reads and exports: strict — audit must be written BEFORE content is returned, else the request fails (fail closed)
 *  - list/search, denials, auth failures: best effort — a failed write goes to structured logs with the request id
 */
export async function auditBestEffort(p: Partial<Principal> & { channel: Principal["channel"] }, e: AuditInput & { actorId?: string | null }, db: Db = getPool()) {
  try {
    await insertAudit(db, p, e);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "audit_write_failed", action: e.action, outcome: e.outcome, requestId: p.requestId, actor: e.actorId ?? p.accountId }));
  }
}
