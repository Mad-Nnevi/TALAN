import pg from "pg";
import { randomUUID } from "node:crypto";
import { migrate } from "../scripts/migrate";
import { getPool, setPool } from "../src/server/db";
import { setIdentityProvider, type IdentityProvider } from "../src/server/identity/provider";
import type { Principal } from "../src/server/types";
import * as accounts from "../src/server/services/accounts";

export const URL_ = process.env.DATABASE_URL!;

export async function resetDb() {
  const admin = new pg.Pool({ connectionString: URL_, max: 1 });
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await admin.end();
  await migrate(URL_);
  setPool(new pg.Pool({ connectionString: URL_, max: 8 }));
}
export async function closeDb() { await getPool().end(); setPool(undefined); }

export class FakeIdentity implements IdentityProvider {
  calls: string[] = [];
  users = new Map<string, { email: string; verified: boolean; mfa: boolean }>();
  failNext = false;
  oauth: { userId: string; clientId: string; clientName?: string; issuedAt?: Date } | null = null;
  private n = 0;
  async createInvitation(a: { email: string }) { if (this.failNext) { this.failNext = false; throw new Error("idp down"); } this.calls.push(`invite:${a.email}`); return { externalId: `inv_${++this.n}` }; }
  async revokeInvitation(id: string) { this.calls.push(`revoke:${id}`); }
  async getUser(id: string) { const u = this.users.get(id); return u ? { id, primaryEmail: u.email, emailVerified: u.verified, mfaEnabled: u.mfa } : null; }
  async banUser(id: string) { this.calls.push(`ban:${id}`); }
  async unbanUser(id: string) { this.calls.push(`unban:${id}`); }
  async revokeUserSessions(id: string) { this.calls.push(`revokeSessions:${id}`); }
  async verifyMcpAccessToken() { return this.oauth; }
}
export function useFakeIdentity() { const f = new FakeIdentity(); setIdentityProvider(f); return f; }

let seq = 0;
export const rid = () => `req-${++seq}-${randomUUID().slice(0, 8)}`;
export const web = (accountId: string, mfa = true): Principal => ({ accountId, channel: "web", mfa, requestId: rid(), ip: "203.0.113.5", userAgent: "vitest" });
export const mcp = (accountId: string, extra: Partial<Principal> = {}): Principal => ({ accountId, channel: "mcp", requestId: rid(), ...extra });

export async function insertHuman(name: string, role: "regular" | "superuser" = "regular") {
  const r = await getPool().query(
    `INSERT INTO accounts (kind, role, display_name, email, clerk_user_id) VALUES ('human',$1,$2,$3,$4) RETURNING id`,
    [role, name, `${name.toLowerCase().replace(/\W+/g, ".")}@example.com`, `user_${randomUUID()}`]);
  return r.rows[0].id as string;
}
/** Creates an agent through the real service (as a superuser) plus a token. */
export async function makeAgent(superId: string, ownerId: string, name = "Test agent") {
  const { id } = await accounts.createAgent(web(superId), { displayName: name, ownerId });
  const { token, credential } = await accounts.createCredential(web(superId), id, { name: "default", expiresInDays: 30 });
  return { id, token, credentialId: credential.id };
}
export const q = async (sql: string, params: unknown[] = []) => (await getPool().query(sql, params)).rows;
export const auditFor = (action: string) => q(`SELECT * FROM audit_events WHERE action=$1 ORDER BY occurred_at, id`, [action]);
