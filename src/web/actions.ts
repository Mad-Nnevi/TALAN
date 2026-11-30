"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AppError } from "@/server/errors";
import * as accounts from "@/server/services/accounts";
import * as docs from "@/server/services/documents";
import { requireSession } from "./session";

export type ActionResult<T = {}> = ({ ok: true } & T) | { ok: false; error: { code: string; message: string; fields?: Record<string, string>; currentRevision?: number; currentUpdatedBy?: string } };

async function run<T>(fn: () => Promise<T>): Promise<({ ok: true } & T) | { ok: false; error: any }> {
  try { return { ok: true, ...(await fn()) } as any; }
  catch (e) {
    if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message, fields: (e.details as any).fields, currentRevision: (e.details as any).currentRevision, currentUpdatedBy: (e.details as any).currentUpdatedBy } };
    if ((e as any)?.digest?.startsWith?.("NEXT_REDIRECT")) throw e;
    console.error(JSON.stringify({ level: "error", msg: "action_failed", error: String((e as Error)?.message).slice(0, 200) }));
    return { ok: false, error: { code: "internal", message: "Something went wrong. Please try again." } };
  }
}

const tags = (s: FormDataEntryValue | null) => String(s ?? "").split(",").map((t) => t.trim()).filter(Boolean);
const str = (f: FormData, k: string) => String(f.get(k) ?? "");

// ── documents ──
export async function createDocumentAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { principal } = await requireSession();
  const r = await run(async () => {
    const d = await docs.createDocument(principal, { type: str(f, "type"), title: str(f, "title"), description: str(f, "description"), content: str(f, "content"), tags: tags(f.get("tags")) });
    return { shortId: d.shortId };
  });
  if (r.ok) redirect(`/d/${(r as any).shortId}`);
  return r as ActionResult;
}

export async function updateDocumentAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { principal } = await requireSession();
  const shortId = str(f, "shortId");
  const r = await run(async () => {
    await docs.updateDocument(principal, { shortId }, { expectedRevision: Number(f.get("expectedRevision")), type: str(f, "type"), title: str(f, "title"), description: str(f, "description"), content: str(f, "content"), tags: tags(f.get("tags")) });
    return {};
  });
  if (r.ok) { revalidatePath(`/d/${shortId}`); redirect(`/d/${shortId}`); }
  return r as ActionResult;
}

export async function deleteDocumentAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { principal } = await requireSession();
  const r = await run(async () => { await docs.deleteDocument(principal, { shortId: str(f, "shortId") }, { expectedRevision: Number(f.get("expectedRevision")) }); return {}; });
  if (r.ok) redirect("/?deleted=1");
  return r as ActionResult;
}

// ── admin: invitations & accounts (each re-checks superuser + MFA inside the service) ──
async function adminAction(fn: (p: Awaited<ReturnType<typeof requireSession>>["principal"], f: FormData) => Promise<unknown>, f: FormData, path: string): Promise<ActionResult> {
  const { principal } = await requireSession();
  const r = await run(async () => { await fn(principal, f); return {}; });
  revalidatePath(path);
  return r as ActionResult;
}
export const inviteUserAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.inviteUser(p, { email: str(f, "email"), displayName: str(f, "displayName") }), f, "/admin/users");
export const resendInvitationAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.resendInvitation(p, str(f, "id")), f, "/admin/users");
export const cancelInvitationAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.cancelInvitation(p, str(f, "id")), f, "/admin/users");
export const createAgentAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.createAgent(p, { displayName: str(f, "displayName"), ownerId: str(f, "ownerId") }), f, "/admin/users");
export const setOwnerAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.setAgentOwner(p, str(f, "id"), str(f, "ownerId")), f, "/admin/users");
export const reactivateAgentAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.reactivateAgent(p, str(f, "id")), f, "/admin/users");
export const blockAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.blockAccount(p, str(f, "id")), f, "/admin/users");
export const unblockAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.unblockAccount(p, str(f, "id")), f, "/admin/users");
export const setRoleAction = async (_: unknown, f: FormData) => adminAction((p, f) => accounts.setRole(p, str(f, "id"), str(f, "role") as any), f, "/admin/users");

// ── agent connections ──
export async function createTokenAction(_: unknown, f: FormData): Promise<ActionResult<{ token?: string; maskedToken?: string }>> {
  const { principal } = await requireSession();
  const r = await run(async () => {
    const res = await accounts.createCredential(principal, str(f, "agentId"), { name: str(f, "name"), expiresInDays: Number(f.get("expiresInDays")) });
    return { token: res.token, maskedToken: res.credential.maskedToken };
  });
  revalidatePath("/connections");
  return r as any;
}
export async function revokeTokenAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { principal } = await requireSession();
  const r = await run(async () => { await accounts.revokeCredential(principal, str(f, "id")); return {}; });
  revalidatePath("/connections");
  return r as ActionResult;
}
export async function revokeOauthAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { principal } = await requireSession();
  const r = await run(async () => { await accounts.revokeOauthConnection(principal, str(f, "id")); return {}; });
  revalidatePath("/connections");
  return r as ActionResult;
}

export async function bootstrapAction(_: unknown, f: FormData): Promise<ActionResult> {
  const { headers } = await import("next/headers");
  const { requestCtx } = await import("@/server/request");
  const { UnlinkedError } = await import("./session");
  try {
    await requireSession({ allowUnlinked: true });
    return { ok: false, error: { code: "invalid_state", message: "You already have an account. Setup is not needed." } };
  } catch (e) {
    if (!(e instanceof UnlinkedError)) throw e;
    if (!e.email) return { ok: false, error: { code: "validation", message: "Your sign-in has no verified email address." } };
    const ctx = requestCtx(new Request("http://x", { headers: await headers() }));
    const r = await run(async () => { await accounts.bootstrapSuperuser({ providerUserId: e.providerUserId, email: e.email!, displayName: str(f, "displayName") || e.email!, setupToken: str(f, "setupToken"), ...ctx }); return {}; });
    if (r.ok) redirect("/admin/users");
    return r as ActionResult;
  }
}
