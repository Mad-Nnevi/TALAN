import type { Db } from "./db";
import { getPool } from "./db";
import { AppError } from "./errors";
import { auditBestEffort } from "./audit";
import type { Actor, Principal } from "./types";

export type Capability = "documents" | "admin" | "own_agents";

interface AccountRow {
  id: string; kind: "human" | "agent"; role: "regular" | "superuser"; status: string; display_name: string;
  owner_account_id: string | null; owner_block_override: boolean; owner_status: string | null;
}

/** Why an account cannot act, or null if it can. Used by every protected request. */
export function inactiveReason(a: Pick<AccountRow, "status" | "kind" | "owner_status" | "owner_block_override">): string | null {
  if (a.status !== "active") return "account_blocked";
  if (a.kind === "agent" && a.owner_status !== "active" && !a.owner_block_override) return "owner_blocked";
  return null;
}

export async function loadAccount(db: Db, id: string, lock = false): Promise<AccountRow | null> {
  const r = await db.query(
    `SELECT a.id, a.kind, a.role, a.status, a.display_name, a.owner_account_id, a.owner_block_override, o.status AS owner_status
     FROM accounts a LEFT JOIN accounts o ON o.id = a.owner_account_id WHERE a.id = $1 ${lock ? "FOR UPDATE OF a" : ""}`,
    [id],
  );
  return r.rows[0] ?? null;
}

/**
 * Called at the start of EVERY service operation. Re-reads the account from the database, so blocking takes
 * effect on the very next request regardless of session or token age. Denials are audited.
 *
 * Rules:
 *  - capability "documents": any active account (regular capabilities).
 *  - capability "admin": active human superuser, via web only, with MFA — never MCP, never agents.
 *  - capability "own_agents": active human on web (ownership is checked by the caller).
 */
export async function authorize(p: Principal, cap: Capability, action: string, db: Db = getPool()): Promise<Actor> {
  const deny = async (code: "forbidden" | "blocked" | "unauthenticated" | "mfa_required", reason: string, acct?: AccountRow | null) => {
    await auditBestEffort(p, { action, outcome: "denied", reasonCode: reason, actorKind: acct?.kind, actorId: acct?.id ?? null });
    throw new AppError(code, messageFor(reason));
  };
  const acct = await loadAccount(db, p.accountId);
  if (!acct) return deny("unauthenticated", "unknown_account");
  const inactive = inactiveReason(acct);
  if (inactive) return deny("blocked", inactive, acct);

  if (cap === "documents") {
    // fall through
  } else {
    if (p.channel !== "web") return deny("forbidden", "channel_not_allowed", acct);
    if (acct.kind !== "human") return deny("forbidden", "agents_cannot_manage", acct);
    if (cap === "admin") {
      if (acct.role !== "superuser") return deny("forbidden", "superuser_required", acct);
      if (!p.mfa) return deny("mfa_required", "mfa_required", acct);
    }
  }
  return { id: acct.id, kind: acct.kind, role: acct.role, displayName: acct.display_name };
}

function messageFor(reason: string) {
  switch (reason) {
    case "account_blocked": return "This account is blocked. Ask a superuser to unblock it.";
    case "owner_blocked": return "This agent is suspended because its owner is blocked. A superuser must reassign or reactivate it.";
    case "superuser_required": return "This action needs a superuser.";
    case "mfa_required": return "Superusers must set up two-step verification before using admin features.";
    case "channel_not_allowed": return "This action is not available through MCP.";
    case "agents_cannot_manage": return "Agent accounts cannot perform this action.";
    default: return "Not allowed.";
  }
}
