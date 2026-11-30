import type pg from "pg";
import { z } from "zod";
import { auditBestEffort, insertAudit } from "../audit";
import { authorize, loadAccount } from "../authz";
import { getPool, tx } from "../db";
import { AppError } from "../errors";
import { generateToken, maskToken } from "../ids";
import { getIdentity } from "../identity/provider";
import type { Actor, Principal } from "../types";
import { parse } from "../validation";

const PAGE = 50;
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const dec = <T>(c: string): T => { try { return JSON.parse(Buffer.from(c, "base64url").toString()); } catch { throw new AppError("validation", "Invalid cursor."); } };
const INVITE_DAYS = Number(process.env.INVITATION_EXPIRY_DAYS ?? 14);

const sys = (p: Principal) => p;

// ───────────── accounts: list / read ─────────────
export const accountListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(["human", "agent"]).optional(),
  status: z.enum(["active", "blocked"]).optional(),
  ownerId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(PAGE).default(25),
  cursor: z.string().optional(),
}).strict();

const acctShape = (r: any) => ({
  id: r.id, kind: r.kind, role: r.role, status: r.status, displayName: r.display_name, email: r.email,
  owner: r.owner_account_id ? { id: r.owner_account_id, name: r.owner_name, status: r.owner_status } : null,
  ownerBlockOverride: r.owner_block_override,
  effectiveStatus: r.status !== "active" ? "blocked" : r.kind === "agent" && r.owner_status !== "active" && !r.owner_block_override ? "suspended_owner_blocked" : "active",
  createdAt: r.created_at.toISOString(),
});
export type AccountView = ReturnType<typeof acctShape>;

/** Superusers see everyone; regular humans see only agents they own. */
export async function listAccounts(p: Principal, input: z.input<typeof accountListSchema> = {}) {
  const f = parse(accountListSchema, input);
  const actor = await authorize(p, "own_agents", "account.list");
  if (actor.role === "superuser") await authorize(p, "admin", "account.list");
  const params: unknown[] = [];
  const add = (v: unknown) => (params.push(v), `$${params.length}`);
  const conds: string[] = [];
  if (actor.role !== "superuser") { conds.push(`a.kind='agent'`, `a.owner_account_id=${add(actor.id)}`); }
  if (f.kind) conds.push(`a.kind=${add(f.kind)}`);
  if (f.status) conds.push(`a.status=${add(f.status)}`);
  if (f.ownerId) conds.push(`a.owner_account_id=${add(f.ownerId)}`);
  if (f.q) conds.push(`(a.display_name ILIKE ${add(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`)} OR a.email ILIKE ${params.length ? `$${params.length}` : ""})`);
  if (f.cursor) { const c = dec<{ n: string; id: string }>(f.cursor); conds.push(`(lower(a.display_name), a.id) > (${add(c.n)}, ${add(c.id)}::uuid)`); }
  const r = await getPool().query(
    `SELECT a.*, o.display_name AS owner_name, o.status AS owner_status FROM accounts a LEFT JOIN accounts o ON o.id=a.owner_account_id
     ${conds.length ? "WHERE " + conds.join(" AND ") : ""} ORDER BY lower(a.display_name), a.id LIMIT ${f.limit + 1}`, params);
  const page = r.rows.slice(0, f.limit);
  const last = page[page.length - 1];
  return { items: page.map(acctShape), nextCursor: r.rows.length > f.limit ? enc({ n: last.display_name.toLowerCase(), id: last.id }) : null };
}

async function getAccountView(db: pg.Pool | pg.PoolClient, id: string) {
  const r = await db.query(`SELECT a.*, o.display_name AS owner_name, o.status AS owner_status FROM accounts a LEFT JOIN accounts o ON o.id=a.owner_account_id WHERE a.id=$1`, [id]);
  if (!r.rows[0]) throw new AppError("not_found", "Account not found.");
  return acctShape(r.rows[0]);
}
export async function getAccount(p: Principal, id: string) {
  const actor = await authorize(p, "own_agents", "account.read");
  if (actor.role === "superuser") await authorize(p, "admin", "account.read");
  const v = await getAccountView(getPool(), id);
  if (actor.role !== "superuser" && v.owner?.id !== actor.id) throw new AppError("forbidden", "Not allowed.");
  return v;
}

// ───────────── invitations ─────────────
const inviteSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), displayName: z.string().trim().min(1).max(120) }).strict();
const baseUrl = () => process.env.APP_URL ?? "http://localhost:3000";

export type InvitationState = "pending" | "expired" | "cancelled" | "accepted";
const invState = (r: any): InvitationState => (r.status === "pending" && r.expires_at < new Date() ? "expired" : r.status);
const invShape = (r: any) => ({ id: r.id, email: r.email, displayName: r.display_name, state: invState(r), createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(), invitedBy: r.invited_by_name });

export async function listInvitations(p: Principal) {
  await authorize(p, "admin", "invitation.list");
  const r = await getPool().query(`SELECT i.*, a.display_name AS invited_by_name FROM invitations i JOIN accounts a ON a.id=i.invited_by ORDER BY i.created_at DESC LIMIT 200`);
  return r.rows.map(invShape);
}

export async function inviteUser(p: Principal, input: unknown) {
  const actor = await authorize(p, "admin", "invitation.create");
  const v = parse(inviteSchema, input);
  return tx(async (c) => {
    if ((await c.query(`SELECT 1 FROM accounts WHERE lower(email)=$1`, [v.email])).rowCount)
      throw new AppError("invalid_state", "Someone with this email already has an account.");
    await c.query(`UPDATE invitations SET status='cancelled' WHERE lower(email)=$1 AND status='pending' AND expires_at < now()`, [v.email]);
    if ((await c.query(`SELECT 1 FROM invitations WHERE lower(email)=$1 AND status='pending'`, [v.email])).rowCount)
      throw new AppError("invalid_state", "There is already a pending invitation for this email. Resend or cancel it instead.");
    const idp = await getIdentity();
    const { externalId } = await idp.createInvitation({ email: v.email, redirectUrl: `${baseUrl()}/sign-up` });
    const r = await c.query(
      `INSERT INTO invitations (email, display_name, provider_invitation_id, invited_by, expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' days')::interval) RETURNING id`,
      [v.email, v.displayName, externalId, actor.id, String(INVITE_DAYS)]);
    await insertAudit(c, p, { action: "invitation.create", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "invitation", targetId: r.rows[0].id, metadata: { email: v.email } });
    return { id: r.rows[0].id as string };
  });
}

async function pendingInvitation(c: pg.PoolClient, id: string) {
  const r = await c.query(`SELECT * FROM invitations WHERE id=$1 FOR UPDATE`, [id]);
  const inv = r.rows[0];
  if (!inv) throw new AppError("not_found", "Invitation not found.");
  if (inv.status === "accepted") throw new AppError("invalid_state", "This invitation was already used. The person has an account.");
  return inv;
}

export async function resendInvitation(p: Principal, id: string) {
  const actor = await authorize(p, "admin", "invitation.resend");
  return tx(async (c) => {
    const inv = await pendingInvitation(c, id);
    const idp = await getIdentity();
    if (inv.provider_invitation_id) await idp.revokeInvitation(inv.provider_invitation_id).catch(() => {});
    const { externalId } = await idp.createInvitation({ email: inv.email, redirectUrl: `${baseUrl()}/sign-up` });
    await c.query(`UPDATE invitations SET status='pending', provider_invitation_id=$2, expires_at=now() + ($3 || ' days')::interval WHERE id=$1`, [id, externalId, String(INVITE_DAYS)]);
    await insertAudit(c, p, { action: "invitation.resend", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "invitation", targetId: id, metadata: { email: inv.email } });
  });
}

export async function cancelInvitation(p: Principal, id: string) {
  const actor = await authorize(p, "admin", "invitation.cancel");
  return tx(async (c) => {
    const inv = await pendingInvitation(c, id);
    if (inv.status === "cancelled") throw new AppError("invalid_state", "This invitation is already cancelled.");
    if (inv.provider_invitation_id) await (await getIdentity()).revokeInvitation(inv.provider_invitation_id).catch(() => {});
    await c.query(`UPDATE invitations SET status='cancelled' WHERE id=$1`, [id]);
    await insertAudit(c, p, { action: "invitation.cancel", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "invitation", targetId: id, metadata: { email: inv.email } });
  });
}

// ───────────── first sign-in: invitation → account ─────────────
export type HumanResolution =
  | { ok: true; accountId: string; justActivated: boolean }
  | { ok: false; reason: "no_invitation" | "invitation_expired" | "invitation_cancelled" | "invitation_used" | "blocked" | "email_unverified"; message: string };

const MSG = {
  no_invitation: "There is no invitation for this email address. Ask a superuser to invite you.",
  invitation_expired: "Your invitation has expired. Ask a superuser to resend it.",
  invitation_cancelled: "Your invitation was cancelled. Ask a superuser to invite you again.",
  invitation_used: "This invitation was already used by a different sign-in. Ask a superuser for help.",
  blocked: "This account is blocked. Ask a superuser to unblock it.",
  email_unverified: "Your email address is not verified yet. Finish the verification step and try again.",
} as const;

/**
 * Maps a *verified* identity-provider user to a TALAN account. Matches by stable provider user id first;
 * email is only used once, to consume a pending invitation. A company email domain alone never grants access.
 */
export async function resolveHumanFromIdentity(ctx: { providerUserId: string; email: string | null; emailVerified: boolean; requestId: string; ip?: string; userAgent?: string }): Promise<HumanResolution> {
  const p = { channel: "web" as const, requestId: ctx.requestId, ip: ctx.ip, userAgent: ctx.userAgent };
  const existing = await getPool().query(`SELECT id, status FROM accounts WHERE clerk_user_id=$1`, [ctx.providerUserId]);
  if (existing.rows[0]) {
    if (existing.rows[0].status !== "active") {
      await auditBestEffort({ ...p, accountId: existing.rows[0].id }, { action: "auth.login", outcome: "denied", reasonCode: "account_blocked", actorId: existing.rows[0].id });
      return { ok: false, reason: "blocked", message: MSG.blocked };
    }
    return { ok: true, accountId: existing.rows[0].id, justActivated: false };
  }
  const fail = async (reason: keyof typeof MSG): Promise<HumanResolution> => {
    await auditBestEffort(p, { action: "auth.login", outcome: "denied", reasonCode: reason, metadata: { provider: "idp" } });
    return { ok: false, reason, message: MSG[reason] };
  };
  if (!ctx.email) return fail("no_invitation");
  if (!ctx.emailVerified) return fail("email_unverified");
  const email = ctx.email.toLowerCase();
  return tx(async (c) => {
    const r = await c.query(`SELECT * FROM invitations WHERE lower(email)=$1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [email]);
    const inv = r.rows[0];
    if (!inv) throw new FailSignal("no_invitation");
    if (inv.status === "cancelled") throw new FailSignal("invitation_cancelled");
    if (inv.status === "accepted") throw new FailSignal("invitation_used");
    if (inv.expires_at < new Date()) throw new FailSignal("invitation_expired");
    const a = await c.query(
      `INSERT INTO accounts (kind, role, display_name, email, clerk_user_id, created_by) VALUES ('human','regular',$1,$2,$3,$4) RETURNING id`,
      [inv.display_name, email, ctx.providerUserId, inv.invited_by]);
    await c.query(`UPDATE invitations SET status='accepted', accepted_at=now(), accepted_account_id=$2 WHERE id=$1`, [inv.id, a.rows[0].id]);
    await insertAudit(c, { ...p, accountId: a.rows[0].id }, { action: "invitation.accept", outcome: "success", actorId: a.rows[0].id, actorKind: "human", targetType: "invitation", targetId: inv.id });
    return { ok: true as const, accountId: a.rows[0].id as string, justActivated: true };
  }).catch(async (e) => { if (e instanceof FailSignal) return fail(e.reason); throw e; });
}
class FailSignal extends Error { constructor(public reason: keyof typeof MSG) { super(reason); } }

/** One-time bootstrap: the very first superuser. Only works while no superuser exists, with the setup secret. */
export async function bootstrapSuperuser(ctx: { providerUserId: string; email: string; displayName: string; setupToken: string; requestId: string; ip?: string; userAgent?: string }) {
  const p = { channel: "web" as const, requestId: ctx.requestId, ip: ctx.ip, userAgent: ctx.userAgent };
  const expected = process.env.SETUP_TOKEN;
  const { timingSafeEqual } = await import("node:crypto");
  const ok = !!expected && expected.length >= 16 && ctx.setupToken.length === expected.length && timingSafeEqual(Buffer.from(ctx.setupToken), Buffer.from(expected));
  if (!ok) {
    await auditBestEffort(p, { action: "setup.bootstrap", outcome: "denied", reasonCode: "bad_setup_token" });
    throw new AppError("forbidden", "The setup code is not correct.");
  }
  return tx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(727002)`);
    if ((await c.query(`SELECT 1 FROM accounts WHERE role='superuser' LIMIT 1`)).rowCount)
      throw new AppError("invalid_state", "Setup is already complete. Ask an existing superuser for access.");
    const a = await c.query(
      `INSERT INTO accounts (kind, role, display_name, email, clerk_user_id) VALUES ('human','superuser',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,
      [ctx.displayName.trim().slice(0, 120) || ctx.email, ctx.email.toLowerCase(), ctx.providerUserId]);
    if (!a.rows[0]) throw new AppError("invalid_state", "An account already exists for this sign-in.");
    await insertAudit(c, { ...p, accountId: a.rows[0].id }, { action: "setup.bootstrap", outcome: "success", actorId: a.rows[0].id, actorKind: "human", targetType: "account", targetId: a.rows[0].id });
    return a.rows[0].id as string;
  });
}

// ───────────── agents ─────────────
async function requireActiveHuman(c: pg.PoolClient, id: string) {
  const o = await loadAccount(c, id, true);
  if (!o || o.kind !== "human") throw new AppError("validation", "The owner must be a human account.");
  if (o.status !== "active") throw new AppError("invalid_state", "The owner is blocked. Choose an active person.");
  return o;
}

export async function createAgent(p: Principal, input: unknown) {
  const actor = await authorize(p, "admin", "agent.create");
  const v = parse(z.object({ displayName: z.string().trim().min(1).max(120), ownerId: z.string().uuid() }).strict(), input);
  return tx(async (c) => {
    await requireActiveHuman(c, v.ownerId);
    const r = await c.query(`INSERT INTO accounts (kind, role, display_name, owner_account_id, created_by) VALUES ('agent','regular',$1,$2,$3) RETURNING id`, [v.displayName, v.ownerId, actor.id]);
    await insertAudit(c, p, { action: "agent.create", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: r.rows[0].id, metadata: { ownerId: v.ownerId, displayName: v.displayName } });
    return { id: r.rows[0].id as string };
  });
}

export async function setAgentOwner(p: Principal, agentId: string, ownerId: string) {
  const actor = await authorize(p, "admin", "agent.owner.change");
  return tx(async (c) => {
    const a = await loadAccount(c, agentId, true);
    if (!a || a.kind !== "agent") throw new AppError("not_found", "Agent not found.");
    await requireActiveHuman(c, ownerId);
    await c.query(`UPDATE accounts SET owner_account_id=$2, owner_block_override=false WHERE id=$1`, [agentId, ownerId]);
    await insertAudit(c, p, { action: "agent.owner.change", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: agentId, metadata: { previousOwnerId: a.owner_account_id ?? undefined, ownerId } });
  });
}

/** Explicitly keep an agent running although its owner is blocked (otherwise it stays suspended). */
export async function reactivateAgent(p: Principal, agentId: string) {
  const actor = await authorize(p, "admin", "agent.reactivate");
  return tx(async (c) => {
    const a = await loadAccount(c, agentId, true);
    if (!a || a.kind !== "agent") throw new AppError("not_found", "Agent not found.");
    if (a.status !== "active") throw new AppError("invalid_state", "This agent is blocked. Unblock it first.");
    await c.query(`UPDATE accounts SET owner_block_override=true WHERE id=$1`, [agentId]);
    await insertAudit(c, p, { action: "agent.reactivate", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: agentId });
  });
}

// ───────────── block / unblock / role ─────────────
async function otherActiveSuperusers(c: pg.PoolClient, excludeId: string) {
  // lock all superuser rows so two concurrent demotions cannot both pass the guard
  const r = await c.query(`SELECT id FROM accounts WHERE role='superuser' AND status='active' AND kind='human' ORDER BY id FOR UPDATE`);
  return r.rows.filter((x) => x.id !== excludeId).length;
}

export async function blockAccount(p: Principal, accountId: string) {
  const actor = await authorize(p, "admin", "account.block");
  const providerUserId = await tx(async (c) => {
    await otherActiveSuperusers(c, "");
    const a = await c.query(`SELECT * FROM accounts WHERE id=$1 FOR UPDATE`, [accountId]);
    const row = a.rows[0];
    if (!row) throw new AppError("not_found", "Account not found.");
    if (row.status === "blocked") throw new AppError("invalid_state", "This account is already blocked.");
    if (row.role === "superuser" && (await otherActiveSuperusers(c, accountId)) === 0)
      throw new AppError("invalid_state", "You can't block the last active superuser. Promote someone else first.");
    await c.query(`UPDATE accounts SET status='blocked', blocked_at=now(), blocked_by=$2 WHERE id=$1`, [accountId, actor.id]);
    await insertAudit(c, p, { action: "account.block", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: accountId });
    return row.clerk_user_id as string | null;
  });
  // Defence in depth: the DB check already denies the very next request. Also end provider sessions.
  if (providerUserId) await syncProvider(p, accountId, async (idp) => { await idp.banUser(providerUserId); await idp.revokeUserSessions(providerUserId); }, "block");
}

export async function unblockAccount(p: Principal, accountId: string) {
  const actor = await authorize(p, "admin", "account.unblock");
  const providerUserId = await tx(async (c) => {
    const a = await c.query(`SELECT * FROM accounts WHERE id=$1 FOR UPDATE`, [accountId]);
    if (!a.rows[0]) throw new AppError("not_found", "Account not found.");
    if (a.rows[0].status !== "blocked") throw new AppError("invalid_state", "This account is not blocked.");
    await c.query(`UPDATE accounts SET status='active', blocked_at=NULL, blocked_by=NULL WHERE id=$1`, [accountId]);
    await insertAudit(c, p, { action: "account.unblock", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: accountId });
    return a.rows[0].clerk_user_id as string | null;
  });
  if (providerUserId) await syncProvider(p, accountId, (idp) => idp.unbanUser(providerUserId), "unblock");
}

async function syncProvider(p: Principal, accountId: string, fn: (i: Awaited<ReturnType<typeof getIdentity>>) => Promise<void>, step: string) {
  try { await fn(await getIdentity()); }
  catch (e) {
    await auditBestEffort(p, { action: "account.provider_sync", outcome: "failure", reasonCode: "provider_error", targetType: "account", targetId: accountId, actorId: p.accountId, metadata: { step } });
    console.error(JSON.stringify({ level: "error", msg: "provider_sync_failed", step, accountId, requestId: p.requestId }));
  }
}

export async function setRole(p: Principal, accountId: string, role: "regular" | "superuser") {
  const actor = await authorize(p, "admin", "account.role.change");
  if (role !== "regular" && role !== "superuser") throw new AppError("validation", "role: invalid");
  return tx(async (c) => {
    await otherActiveSuperusers(c, "");
    const a = await c.query(`SELECT * FROM accounts WHERE id=$1 FOR UPDATE`, [accountId]);
    const row = a.rows[0];
    if (!row) throw new AppError("not_found", "Account not found.");
    if (row.kind === "agent") throw new AppError("validation", "Agent accounts are always regular. Account kind never grants permissions.");
    if (row.role === role) throw new AppError("invalid_state", `This account is already ${role}.`);
    if (role === "regular" && row.role === "superuser" && row.status === "active" && (await otherActiveSuperusers(c, accountId)) === 0)
      throw new AppError("invalid_state", "You can't demote the last active superuser. Promote someone else first.");
    await c.query(`UPDATE accounts SET role=$2 WHERE id=$1`, [accountId, role]);
    await insertAudit(c, p, { action: "account.role.change", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: accountId, metadata: { previousRole: row.role, newRole: role } });
  });
}

// ───────────── agent tokens & OAuth connections ─────────────
const cred = (r: any) => ({
  id: r.id, accountId: r.account_id, name: r.name, maskedToken: maskToken(r.public_id), createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null, revokedAt: r.revoked_at?.toISOString() ?? null,
  status: r.revoked_at ? "revoked" : r.expires_at < new Date() ? "expired" : "active",
});
export type CredentialView = ReturnType<typeof cred>;

/** Superuser, or the human owner of that agent. Never an agent, never MCP. */
async function authorizeAgentManagement(p: Principal, agentId: string, action: string): Promise<Actor> {
  const actor = await authorize(p, "own_agents", action);
  const a = await loadAccount(getPool(), agentId);
  if (!a || a.kind !== "agent") throw new AppError("not_found", "Agent not found.");
  if (actor.role !== "superuser") {
    if (a.owner_account_id !== actor.id) {
      await auditBestEffort(p, { action, outcome: "denied", reasonCode: "not_owner", actorId: actor.id, actorKind: actor.kind, targetType: "account", targetId: agentId });
      throw new AppError("forbidden", "You can only manage connections for agents you own.");
    }
  } else if (action.startsWith("credential") && !p.mfa) {
    // superusers acting on any agent use admin powers → MFA required
    if (a.owner_account_id !== actor.id) await authorize(p, "admin", action);
  }
  return actor;
}

export async function listCredentials(p: Principal, agentId: string) {
  await authorizeAgentManagement(p, agentId, "credential.list");
  const r = await getPool().query(`SELECT * FROM agent_credentials WHERE account_id=$1 ORDER BY created_at DESC`, [agentId]);
  return r.rows.map(cred);
}

export async function createCredential(p: Principal, agentId: string, input: unknown) {
  const actor = await authorizeAgentManagement(p, agentId, "credential.create");
  const v = parse(z.object({ name: z.string().trim().min(1).max(80), expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]) }).strict(), input);
  return tx(async (c) => {
    const a = await loadAccount(c, agentId, true);
    if (!a || a.kind !== "agent") throw new AppError("not_found", "Agent not found.");
    if (a.status !== "active") throw new AppError("invalid_state", "This agent is blocked. Unblock it before creating a token.");
    const t = generateToken();
    const r = await c.query(
      `INSERT INTO agent_credentials (account_id, name, public_id, secret_hash, created_by, expires_at) VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' days')::interval) RETURNING *`,
      [agentId, v.name, t.publicId, t.hash, actor.id, String(v.expiresInDays)]);
    await insertAudit(c, p, { action: "credential.create", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "credential", targetId: r.rows[0].id, metadata: { credentialPublicId: t.publicId, name: v.name, ownerId: agentId, expiresAt: r.rows[0].expires_at.toISOString() } });
    // `token` is returned exactly once and never stored or logged.
    return { token: t.token, credential: cred(r.rows[0]) };
  });
}

export async function revokeCredential(p: Principal, credentialId: string) {
  const r0 = await getPool().query(`SELECT account_id FROM agent_credentials WHERE id=$1`, [credentialId]);
  if (!r0.rows[0]) { await authorize(p, "own_agents", "credential.revoke"); throw new AppError("not_found", "Credential not found."); }
  const actor = await authorizeAgentManagement(p, r0.rows[0].account_id, "credential.revoke");
  return tx(async (c) => {
    const r = await c.query(`UPDATE agent_credentials SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL RETURNING public_id`, [credentialId, actor.id]);
    if (!r.rows[0]) throw new AppError("invalid_state", "This token is already revoked.");
    await insertAudit(c, p, { action: "credential.revoke", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "credential", targetId: credentialId, metadata: { credentialPublicId: r.rows[0].public_id, ownerId: r0.rows[0].account_id } });
  });
}

export async function listOauthConnections(p: Principal, accountId: string) {
  const actor = await authorize(p, "own_agents", "oauth.list");
  if (actor.role !== "superuser" && actor.id !== accountId) throw new AppError("forbidden", "Not allowed.");
  const r = await getPool().query(`SELECT * FROM oauth_connections WHERE account_id=$1 ORDER BY created_at DESC`, [accountId]);
  return r.rows.map((x) => ({ id: x.id, clientId: x.client_id, clientName: x.client_name, createdAt: x.created_at.toISOString(), lastUsedAt: x.last_used_at?.toISOString() ?? null, status: x.revoked_at ? "revoked" : "active" }));
}
export async function revokeOauthConnection(p: Principal, connectionId: string) {
  const actor = await authorize(p, "own_agents", "oauth.revoke");
  return tx(async (c) => {
    const x = (await c.query(`SELECT * FROM oauth_connections WHERE id=$1 FOR UPDATE`, [connectionId])).rows[0];
    if (!x) throw new AppError("not_found", "Connection not found.");
    if (actor.role !== "superuser" && x.account_id !== actor.id) throw new AppError("forbidden", "Not allowed.");
    if (x.revoked_at) throw new AppError("invalid_state", "Already revoked.");
    await c.query(`UPDATE oauth_connections SET revoked_at=now(), revoked_by=$2 WHERE id=$1`, [connectionId, actor.id]);
    await insertAudit(c, p, { action: "oauth.revoke", outcome: "success", actorId: actor.id, actorKind: actor.kind, targetType: "oauth_connection", targetId: connectionId, metadata: { clientName: x.client_name ?? x.client_id } });
  });
}
void sys;
