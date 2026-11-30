export type Channel = "web" | "mcp" | "system";
export type Kind = "human" | "agent";
export type Role = "regular" | "superuser";

/**
 * Who is making this request. Built ONLY from verified authentication (identity-provider session,
 * verified OAuth token, or verified agent token) by src/server/auth/*. Never from request arguments.
 * The service layer re-reads the account row on every call, so status/role here are not trusted.
 */
export interface Principal {
  accountId: string;
  channel: Channel;
  credentialId?: string; // agent token id
  clientId?: string;     // OAuth client id
  mfa?: boolean;         // web only: identity provider reports a second factor is enrolled
  requestId: string;
  ip?: string;
  userAgent?: string;
}

export interface Actor {
  id: string;
  kind: Kind;
  role: Role;
  displayName: string;
}
