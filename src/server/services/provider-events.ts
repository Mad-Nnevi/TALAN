import { getPool } from "../db";
import { insertAudit } from "../audit";

/**
 * Identity-provider events (Clerk webhooks) → audit log, channel "system".
 * Correlation: provider user id → TALAN account. Idempotent by webhook id (unique index).
 * Visibility limits are documented in docs/SETUP.md (e.g. failed attempts for unknown emails are not delivered).
 */
const MAP: Record<string, { action: string; outcome: "success" | "failure" | "denied" }> = {
  "session.created": { action: "auth.login", outcome: "success" },
  "session.ended": { action: "auth.logout", outcome: "success" },
  "session.removed": { action: "auth.session_removed", outcome: "success" },
  "session.revoked": { action: "auth.session_revoked", outcome: "success" },
  "user.created": { action: "auth.user_created", outcome: "success" },
  "user.updated": { action: "auth.user_updated", outcome: "success" },
  "email.created": { action: "auth.email_sent", outcome: "success" },
};

export async function recordProviderEvent(evt: { id: string; type: string; data: any }): Promise<"recorded" | "duplicate" | "ignored"> {
  const m = MAP[evt.type];
  if (!m) return "ignored";
  const providerUserId: string | undefined = evt.data?.user_id ?? (evt.type.startsWith("user.") ? evt.data?.id : undefined);
  const acct = providerUserId ? (await getPool().query(`SELECT id, kind FROM accounts WHERE clerk_user_id=$1`, [providerUserId])).rows[0] : undefined;
  try {
    await insertAudit(getPool(), { channel: "system", requestId: evt.id }, {
      action: m.action, outcome: m.outcome, actorId: acct?.id ?? null, actorKind: acct?.kind,
      targetType: "provider_event", targetId: evt.data?.id, metadata: { provider: evt.type, kind: acct ? "known_account" : "unlinked_identity" },
    });
    return "recorded";
  } catch (e: any) {
    if (e?.code === "23505") return "duplicate";
    throw e;
  }
}
