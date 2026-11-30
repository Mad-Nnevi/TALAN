/**
 * Identity-provider adapter. Everything provider-specific lives behind this interface so the
 * company can swap Clerk for another managed provider without touching the service layer.
 */
export interface ProviderUser { id: string; primaryEmail: string | null; emailVerified: boolean; mfaEnabled: boolean }
export interface McpTokenClaims { userId: string; clientId: string; clientName?: string; issuedAt?: Date }

export interface IdentityProvider {
  createInvitation(a: { email: string; redirectUrl: string }): Promise<{ externalId: string }>;
  revokeInvitation(externalId: string): Promise<void>;
  getUser(userId: string): Promise<ProviderUser | null>;
  banUser(userId: string): Promise<void>;
  unbanUser(userId: string): Promise<void>;
  revokeUserSessions(userId: string): Promise<void>;
  /** Verify a browser-OAuth access token presented to the MCP endpoint. Null if invalid. */
  verifyMcpAccessToken(req: Request): Promise<McpTokenClaims | null>;
}

let override: IdentityProvider | undefined;
export function setIdentityProvider(p: IdentityProvider | undefined) { override = p; }
export async function getIdentity(): Promise<IdentityProvider> {
  if (override) return override;
  const { clerkIdentity } = await import("./clerk");
  return clerkIdentity;
}
