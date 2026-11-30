import { clerkClient } from "@clerk/nextjs/server";
import type { IdentityProvider } from "./provider";

/**
 * Clerk implementation. NOT exercised by automated tests (needs a live Clerk instance); covered by the
 * manual verification checklist in docs/SETUP.md. Methods are deliberately thin.
 */
export const clerkIdentity: IdentityProvider = {
  async createInvitation({ email, redirectUrl }) {
    const c = await clerkClient();
    const inv = await c.invitations.createInvitation({ emailAddress: email, redirectUrl, ignoreExisting: false, notify: true });
    return { externalId: inv.id };
  },
  async revokeInvitation(id) {
    const c = await clerkClient();
    await c.invitations.revokeInvitation(id);
  },
  async getUser(id) {
    const c = await clerkClient();
    try {
      const u = await c.users.getUser(id);
      const primary = u.emailAddresses.find((e) => e.id === u.primaryEmailAddressId);
      return {
        id: u.id,
        primaryEmail: primary?.emailAddress ?? null,
        emailVerified: primary?.verification?.status === "verified",
        mfaEnabled: !!(u.twoFactorEnabled || u.totpEnabled || u.backupCodeEnabled),
      };
    } catch { return null; }
  },
  async banUser(id) { const c = await clerkClient(); await c.users.banUser(id); },
  async unbanUser(id) { const c = await clerkClient(); await c.users.unbanUser(id); },
  async revokeUserSessions(id) {
    const c = await clerkClient();
    const sessions = await c.sessions.getSessionList({ userId: id, status: "active" });
    await Promise.all(sessions.data.map((s) => c.sessions.revokeSession(s.id)));
  },
  async verifyMcpAccessToken(req) {
    const c = await clerkClient();
    const state = await c.authenticateRequest(req, { acceptsToken: "oauth_token", audience: process.env.MCP_RESOURCE_URL } as any);
    if (!state.isAuthenticated) return null;
    const t: any = state.toAuth();
    if (!t?.userId) return null;
    return { userId: t.userId, clientId: t.clientId ?? "unknown-client", clientName: t.clientName, issuedAt: t.iat ? new Date(t.iat * 1000) : undefined };
  },
};
