import "server-only";
import { auth } from "@clerk/nextjs/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getPool } from "@/server/db";
import { getIdentity } from "@/server/identity/provider";
import { resolveHumanFromIdentity } from "@/server/services/accounts";
import { requestCtx } from "@/server/request";
import type { Principal } from "@/server/types";

export interface WebSession { principal: Principal; account: { id: string; name: string; role: "regular" | "superuser" } }

/**
 * Builds the web Principal from the verified provider session. The acting account is looked up by the stable
 * provider user id. On a first sign-in we consume the pending invitation. Blocked or uninvited people are sent
 * to /no-access with an actionable message. Service calls re-check status again on every operation.
 */
export async function requireSession(opts: { allowUnlinked?: boolean } = {}): Promise<WebSession> {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const h = await headers();
  const ctx = requestCtx(new Request("http://x", { headers: h }));
  const idp = await getIdentity();

  let row = (await getPool().query(`SELECT id, display_name, role FROM accounts WHERE clerk_user_id=$1 AND kind='human'`, [userId])).rows[0];
  let user: Awaited<ReturnType<typeof idp.getUser>> = null;
  if (!row) {
    user = await idp.getUser(userId);
    const res = await resolveHumanFromIdentity({ providerUserId: userId, email: user?.primaryEmail ?? null, emailVerified: !!user?.emailVerified, ...ctx });
    if (!res.ok) {
      if (opts.allowUnlinked) throw new UnlinkedError(userId, user?.primaryEmail ?? null);
      redirect(`/no-access?reason=${res.reason}`);
    }
    row = (await getPool().query(`SELECT id, display_name, role FROM accounts WHERE id=$1`, [res.accountId])).rows[0];
    if (res.justActivated) redirect("/?welcome=1");
  }
  let mfa = false;
  if (row.role === "superuser") {
    user ??= await idp.getUser(userId);
    mfa = !!user?.mfaEnabled;
  }
  const principal: Principal = { accountId: row.id, channel: "web", mfa, ...ctx };
  return { principal, account: { id: row.id, name: row.display_name, role: row.role } };
}

export class UnlinkedError extends Error {
  constructor(public providerUserId: string, public email: string | null) { super("unlinked"); }
}

/** Superuser pages: regular users are redirected; superusers without MFA are asked to set it up. */
export async function requireSuperuser(): Promise<WebSession> {
  const s = await requireSession();
  if (s.account.role !== "superuser") redirect("/");
  if (!s.principal.mfa) redirect("/no-access?reason=mfa_required");
  return s;
}
