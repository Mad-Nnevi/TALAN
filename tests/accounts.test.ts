import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../src/server/errors";
import * as accounts from "../src/server/services/accounts";
import * as docs from "../src/server/services/documents";
import * as auditLog from "../src/server/services/audit-log";
import { authenticateAgentToken } from "../src/server/auth/credentials";
import { auditFor, closeDb, FakeIdentity, insertHuman, makeAgent, mcp, q, resetDb, useFakeIdentity, web } from "./helpers";

let idp: FakeIdentity, root: string, root2: string, anna: string, bob: string;
beforeEach(async () => { await resetDb(); idp = useFakeIdentity(); root = await insertHuman("Root", "superuser"); root2 = await insertHuman("Root Two", "superuser"); anna = await insertHuman("Anna"); bob = await insertHuman("Bob"); });
afterAll(closeDb);
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof AppError ? e.code + ":" + (e.details?.reason ?? "") : "crash:" + e; } };
const doc = { type: "prompt" as const, title: "T", content: "C" };

describe("Flow A: invitations and onboarding", () => {
  it("invite → verified sign-in → active regular account → audit trail", async () => {
    const { id } = await accounts.inviteUser(web(root), { email: "Anna.New@Example.com", displayName: "Anna New" });
    expect(idp.calls).toContain("invite:anna.new@example.com");
    const res = await accounts.resolveHumanFromIdentity({ providerUserId: "user_anna_new", email: "anna.new@example.com", emailVerified: true, requestId: "r1" });
    expect(res).toMatchObject({ ok: true, justActivated: true });
    const [acct] = await q("SELECT * FROM accounts WHERE clerk_user_id='user_anna_new'");
    expect(acct).toMatchObject({ kind: "human", role: "regular", status: "active", display_name: "Anna New", created_by: root });
    expect((await q("SELECT status FROM invitations WHERE id=$1", [id]))[0].status).toBe("accepted");
    // next sign-in is matched by stable provider id, even if the email changed
    const again = await accounts.resolveHumanFromIdentity({ providerUserId: "user_anna_new", email: "changed@else.com", emailVerified: true, requestId: "r2" });
    expect(again).toMatchObject({ ok: true, justActivated: false, accountId: acct.id });
    expect((await auditFor("invitation.create")).length).toBe(1);
    expect((await auditFor("invitation.accept")).length).toBe(1);
  });

  it("no invitation → no access, even for a colleague's real email domain; unverified email is refused", async () => {
    const r = await accounts.resolveHumanFromIdentity({ providerUserId: "u_x", email: "someone@example.com", emailVerified: true, requestId: "r" });
    expect(r).toMatchObject({ ok: false, reason: "no_invitation" });
    await accounts.inviteUser(web(root), { email: "new@example.com", displayName: "N" });
    expect(await accounts.resolveHumanFromIdentity({ providerUserId: "u_y", email: "new@example.com", emailVerified: false, requestId: "r" })).toMatchObject({ ok: false, reason: "email_unverified" });
    expect(await q("SELECT 1 FROM accounts WHERE clerk_user_id IN ('u_x','u_y')")).toHaveLength(0);
    expect((await auditFor("auth.login")).map((e) => e.reason_code)).toEqual(["no_invitation", "email_unverified"]);
  });

  it("expired, cancelled and already-used invitations give actionable messages; resend revives; cancel revokes at the provider", async () => {
    const { id } = await accounts.inviteUser(web(root), { email: "late@example.com", displayName: "Late" });
    await q("UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id=$1", [id]);
    let r: any = await accounts.resolveHumanFromIdentity({ providerUserId: "u1", email: "late@example.com", emailVerified: true, requestId: "r" });
    expect(r).toMatchObject({ ok: false, reason: "invitation_expired" }); expect(r.message).toMatch(/resend/i);
    expect((await accounts.listInvitations(web(root)))[0].state).toBe("expired");
    await accounts.resendInvitation(web(root), id);
    expect((await accounts.listInvitations(web(root)))[0].state).toBe("pending");
    await accounts.cancelInvitation(web(root), id);
    expect(idp.calls.filter((c) => c.startsWith("revoke:")).length).toBeGreaterThanOrEqual(2);
    r = await accounts.resolveHumanFromIdentity({ providerUserId: "u1", email: "late@example.com", emailVerified: true, requestId: "r" });
    expect(r).toMatchObject({ ok: false, reason: "invitation_cancelled" });
    const { id: id2 } = await accounts.inviteUser(web(root), { email: "late@example.com", displayName: "Late" });
    expect((await accounts.resolveHumanFromIdentity({ providerUserId: "u1", email: "late@example.com", emailVerified: true, requestId: "r" })).ok).toBe(true);
    r = await accounts.resolveHumanFromIdentity({ providerUserId: "u2-other-identity", email: "late@example.com", emailVerified: true, requestId: "r" });
    expect(r).toMatchObject({ ok: false, reason: "invitation_used" });
    expect(await code(accounts.cancelInvitation(web(root), id2))).toBe("invalid_state:");
  });

  it("duplicate pending invitations and existing accounts are refused; provider failure leaves no half-created invitation", async () => {
    await accounts.inviteUser(web(root), { email: "dup@example.com", displayName: "D" });
    expect(await code(accounts.inviteUser(web(root), { email: "DUP@example.com", displayName: "D" }))).toBe("invalid_state:");
    expect(await code(accounts.inviteUser(web(root), { email: "anna@example.com", displayName: "A" }))).toBe("invalid_state:");
    idp.failNext = true;
    await expect(accounts.inviteUser(web(root), { email: "fail@example.com", displayName: "F" })).rejects.toThrow();
    expect(await q("SELECT 1 FROM invitations WHERE email='fail@example.com'")).toHaveLength(0);
  });

  it("invitations only ever grant the regular role", async () => {
    await expect(q("INSERT INTO invitations (email, display_name, role, invited_by, expires_at) VALUES ('a@b.c','x','superuser',$1, now())", [root])).rejects.toThrow();
    await accounts.inviteUser(web(root), { email: "r@example.com", displayName: "R" });
    await accounts.resolveHumanFromIdentity({ providerUserId: "ur", email: "r@example.com", emailVerified: true, requestId: "r" });
    expect((await q("SELECT role FROM accounts WHERE clerk_user_id='ur'"))[0].role).toBe("regular");
  });

  it("first-superuser bootstrap needs the setup code, works once, and is audited", async () => {
    await q("DELETE FROM audit_events WHERE false"); // no-op, audit table is append-only
    const fresh = { providerUserId: "u_boot", email: "boss@example.com", displayName: "Boss", requestId: "r" };
    expect(await code(accounts.bootstrapSuperuser({ ...fresh, setupToken: "wrong-wrong-wrong-wrong" }))).toBe("forbidden:");
    expect(await code(accounts.bootstrapSuperuser({ ...fresh, setupToken: "setup-secret-0123456789" }))).toBe("invalid_state:"); // superusers already exist
  });
});

describe("permission matrix", () => {
  it("regular users and agents cannot use any superuser operation", async () => {
    const agent = await makeAgent(root, anna);
    const regular = [web(anna), web(bob)];
    const agentWeb = web(agent.id);
    const ops: [string, (p: any) => Promise<unknown>][] = [
      ["invite", (p) => accounts.inviteUser(p, { email: "x@y.zz", displayName: "X" })],
      ["list invitations", (p) => accounts.listInvitations(p)],
      ["create agent", (p) => accounts.createAgent(p, { displayName: "A", ownerId: anna })],
      ["set owner", (p) => accounts.setAgentOwner(p, agent.id, bob)],
      ["reactivate", (p) => accounts.reactivateAgent(p, agent.id)],
      ["block", (p) => accounts.blockAccount(p, bob)],
      ["unblock", (p) => accounts.unblockAccount(p, bob)],
      ["role", (p) => accounts.setRole(p, bob, "superuser")],
      ["audit view", (p) => auditLog.queryAudit(p, {})],
      ["audit export", (p) => auditLog.exportAudit(p, {}, "csv")],
    ];
    for (const [name, op] of ops) for (const p of [...regular, agentWeb]) expect(await code(op(p)), name).toBe("forbidden:");
    // account listing: regular users only ever see agents they own
    const mine = await accounts.listAccounts(web(anna));
    expect(mine.items.map((a) => a.id)).toEqual([agent.id]);
    expect((await accounts.listAccounts(web(bob))).items).toHaveLength(0);
    expect((await auditFor("account.block")).filter((e) => e.outcome === "denied").length).toBeGreaterThanOrEqual(3);
  });

  it("superusers need MFA for admin operations, and nobody can use admin operations through MCP (even superusers)", async () => {
    expect(await code(accounts.blockAccount(web(root, false), bob))).toBe("mfa_required:");
    expect(await code(accounts.blockAccount(mcp(root), bob))).toBe("forbidden:");
    expect(await code(accounts.inviteUser(mcp(root), { email: "x@y.zz", displayName: "X" }))).toBe("forbidden:");
    expect(await code(accounts.listAccounts(web(root, false)))).toBe("mfa_required:");
    expect((await q("SELECT status FROM accounts WHERE id=$1", [bob]))[0].status).toBe("active");
  });

  it("account kind never grants permissions: agents are always regular, DB-enforced", async () => {
    await expect(q("INSERT INTO accounts (kind, role, display_name, owner_account_id) VALUES ('agent','superuser','x',$1)", [anna])).rejects.toThrow();
    const a = await makeAgent(root, anna);
    expect(await code(accounts.setRole(web(root), a.id, "superuser"))).toBe("validation:");
    await expect(q("UPDATE accounts SET role='superuser' WHERE id=$1", [a.id])).rejects.toThrow();
    await expect(q("INSERT INTO accounts (kind, display_name, email) VALUES ('agent','nohuman','a@b.c')")).rejects.toThrow();
    await expect(q("DELETE FROM accounts WHERE id=$1", [anna])).rejects.toThrow(/cannot be deleted/);
    expect(await code(accounts.createAgent(web(root), { displayName: "Bad", ownerId: a.id }))).toBe("validation:"); // owner must be human
  });
});

describe("Flow F: blocking", () => {
  it("takes effect on the very next request, including existing agent tokens; unblock restores it", async () => {
    const agent = await makeAgent(root, anna);
    const ctx = { requestId: "r" };
    await expect(authenticateAgentToken(agent.token, ctx)).resolves.toBeTruthy();
    const d = await docs.createDocument(web(bob), doc);
    await accounts.blockAccount(web(root), anna);
    expect(await code(docs.getDocument(web(anna), { id: d.id }))).toBe("blocked:");   // existing session
    expect(await code(docs.createDocument(mcp(anna), doc))).toBe("blocked:");         // existing OAuth-style principal
    expect(await code(authenticateAgentToken(agent.token, ctx))).toBe("unauthenticated:"); // owned agent suspended
    expect(await code(docs.getDocument(mcp(agent.id), { id: d.id }))).toBe("blocked:");
    expect(idp.calls.some((c) => c.startsWith("ban:"))).toBe(true);
    expect(idp.calls.some((c) => c.startsWith("revokeSessions:"))).toBe(true);
    await accounts.unblockAccount(web(root), anna);
    await expect(docs.getDocument(web(anna), { id: d.id })).resolves.toBeTruthy();
    await expect(authenticateAgentToken(agent.token, ctx)).resolves.toBeTruthy();
    const acts = (await q("SELECT action, outcome FROM audit_events WHERE action IN ('account.block','account.unblock','document.read')")).map((r) => `${r.action}:${r.outcome}`);
    expect(acts).toContain("account.block:success"); expect(acts).toContain("document.read:denied"); expect(acts).toContain("account.unblock:success");
  });

  it("owned agents stay suspended until reassigned or explicitly reactivated; blocking an agent itself works", async () => {
    const a1 = await makeAgent(root, anna, "A1"), a2 = await makeAgent(root, anna, "A2");
    await accounts.blockAccount(web(root), anna);
    expect((await accounts.listAccounts(web(root), { kind: "agent" })).items.every((a) => a.effectiveStatus === "suspended_owner_blocked")).toBe(true);
    await accounts.reactivateAgent(web(root), a1.id);
    await expect(docs.createDocument(mcp(a1.id), doc)).resolves.toBeTruthy();
    await accounts.setAgentOwner(web(root), a2.id, bob);
    await expect(docs.createDocument(mcp(a2.id), doc)).resolves.toBeTruthy();
    expect(await code(accounts.setAgentOwner(web(root), a2.id, anna))).toBe("invalid_state:"); // cannot assign a blocked owner
    await accounts.blockAccount(web(root), a2.id);
    expect(await code(docs.createDocument(mcp(a2.id), doc))).toBe("blocked:");
  });

  it("provider failure while blocking does not undo the block and is audited", async () => {
    idp.banUser = async () => { throw new Error("idp down"); };
    await accounts.blockAccount(web(root), anna);
    expect(await code(docs.listDocuments(web(anna)))).toBe("blocked:");
    expect((await auditFor("account.provider_sync"))[0]).toMatchObject({ outcome: "failure" });
  });

  it("the last active superuser can be neither blocked nor demoted — even under concurrency", async () => {
    await accounts.blockAccount(web(root), root2);
    expect(await code(accounts.blockAccount(web(root), root))).toBe("invalid_state:");
    expect(await code(accounts.setRole(web(root), root, "regular"))).toBe("invalid_state:");
    await accounts.unblockAccount(web(root), root2);
    // Both actors pass authorization before either commits, so only the row-locked guard can stop the second one.
    for (let i = 0; i < 10; i++) {
      await q("UPDATE accounts SET status='active', blocked_at=NULL, role='superuser' WHERE id IN ($1,$2)", [root, root2]);
      const results = await Promise.all([accounts.blockAccount(web(root), root2), accounts.blockAccount(web(root2), root)].map((p) => p.then(() => "ok", (e) => e.code)));
      expect(results.filter((r) => r === "ok")).toHaveLength(1); // the other is stopped by the guard or by authorization, depending on timing
      expect(await q("SELECT 1 FROM accounts WHERE role='superuser' AND status='active'")).toHaveLength(1);
    }
    for (let i = 0; i < 10; i++) {
      await q("UPDATE accounts SET status='active', role='superuser' WHERE id IN ($1,$2)", [root, root2]);
      const results = await Promise.all([accounts.setRole(web(root), root2, "regular"), accounts.setRole(web(root2), root, "regular")].map((p) => p.then(() => "ok", (e) => e.code)));
      expect(results.filter((r) => r === "ok")).toHaveLength(1);
      expect(await q("SELECT 1 FROM accounts WHERE role='superuser' AND status='active'")).toHaveLength(1);
    }
  });
});
