import { auditBestEffort } from "../audit";
import { loadAccount, inactiveReason } from "../authz";
import { getPool } from "../db";
import { AppError } from "../errors";
import { parseToken, safeEqualHex, sha256 } from "../ids";
import { getIdentity } from "../identity/provider";
import type { Principal } from "../types";

export interface RequestCtx { requestId: string; ip?: string; userAgent?: string }
const fail = (m = "Authentication required.") => new AppError("unauthenticated", m);

/**
 * MCP authentication. Tries, in order: agent bearer token (tlk_…), then browser-OAuth access token.
 * The acting account is derived ONLY from the verified credential — nothing in tool arguments is consulted.
 * Account status is re-checked here and again in the service layer on every operation.
 */
export async function authenticateMcp(req: Request, ctx: RequestCtx): Promise<Principal> {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  if (!m) throw fail();
  if (m[1].startsWith("tlk_")) return authenticateAgentToken(m[1], ctx);
  return authenticateOauth(req, ctx);
}

export async function authenticateAgentToken(raw: string, ctx: RequestCtx): Promise<Principal> {
  const t = parseToken(raw);
  if (!t) throw fail("Invalid token.");
  const r = await getPool().query(`SELECT * FROM agent_credentials WHERE public_id=$1`, [t.publicId]);
  const row = r.rows[0];
  // Unknown ids are not written to the audit log (an unauthenticated caller could otherwise fill it); they only reach platform logs.
  if (!row || !safeEqualHex(row.secret_hash, sha256(t.secret))) {
    console.warn(JSON.stringify({ level: "warn", msg: "mcp_token_rejected", requestId: ctx.requestId, ip: ctx.ip }));
    if (row) await auditBestEffort({ channel: "mcp", requestId: ctx.requestId, ip: ctx.ip, userAgent: ctx.userAgent, credentialId: row.id }, { action: "auth.token", outcome: "denied", reasonCode: "bad_secret", actorId: row.account_id });
    throw fail("Invalid token.");
  }
  const base = { channel: "mcp" as const, requestId: ctx.requestId, ip: ctx.ip, userAgent: ctx.userAgent, credentialId: row.id };
  const deny = async (reason: string, msg: string) => {
    await auditBestEffort(base, { action: "auth.token", outcome: "denied", reasonCode: reason, actorId: row.account_id, targetType: "credential", targetId: row.id });
    throw fail(msg);
  };
  if (row.revoked_at) return deny("revoked", "This token has been revoked.");
  if (row.expires_at < new Date()) return deny("expired", "This token has expired.");
  const acct = await loadAccount(getPool(), row.account_id);
  if (!acct || acct.kind !== "agent") return deny("not_agent", "Invalid token.");
  const why = inactiveReason(acct);
  if (why) return deny(why, why === "owner_blocked" ? "This agent is suspended because its owner is blocked." : "This account is blocked.");
  // Throttled: at most one write per credential per minute.
  await getPool().query(`UPDATE agent_credentials SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [row.id]).catch(() => {});
  return { accountId: row.account_id, ...base };
}

export async function authenticateOauth(req: Request, ctx: RequestCtx): Promise<Principal> {
  const idp = await getIdentity();
  const claims = await idp.verifyMcpAccessToken(req).catch(() => null);
  if (!claims) throw fail("Invalid or expired access token.");
  const a = await getPool().query(`SELECT id FROM accounts WHERE clerk_user_id=$1 AND kind='human'`, [claims.userId]);
  const base = { channel: "mcp" as const, requestId: ctx.requestId, ip: ctx.ip, userAgent: ctx.userAgent, clientId: claims.clientId };
  if (!a.rows[0]) {
    await auditBestEffort(base, { action: "auth.oauth", outcome: "denied", reasonCode: "no_account", metadata: { clientName: claims.clientName } });
    throw fail("No active TALAN account for this sign-in.");
  }
  const accountId: string = a.rows[0].id;
  const conn = await getPool().query(
    `INSERT INTO oauth_connections (account_id, client_id, client_name, last_used_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (account_id, client_id) DO UPDATE SET last_used_at=now(), client_name=COALESCE(EXCLUDED.client_name, oauth_connections.client_name)
     RETURNING revoked_at`, [accountId, claims.clientId, claims.clientName ?? null]);
  const revokedAt: Date | null = conn.rows[0].revoked_at;
  if (revokedAt && claims.issuedAt && claims.issuedAt > revokedAt) {
    // The user deliberately re-authorised this client after revoking it: a token issued later is a fresh grant.
    await getPool().query(`UPDATE oauth_connections SET revoked_at=NULL, revoked_by=NULL WHERE account_id=$1 AND client_id=$2`, [accountId, claims.clientId]);
  } else if (revokedAt) {
    await auditBestEffort({ ...base, accountId }, { action: "auth.oauth", outcome: "denied", reasonCode: "connection_revoked", actorId: accountId, actorKind: "human" });
    throw fail("This connection was revoked. Remove it in your AI client and connect again to allow it.");
  }
  return { accountId, ...base };
}
