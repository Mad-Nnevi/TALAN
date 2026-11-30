import { listAccounts, listInvitations } from "@/server/services/accounts";
import { ActionButton, SimpleForm } from "@/web/components";
import { blockAction, cancelInvitationAction, createAgentAction, inviteUserAction, reactivateAgentAction, resendInvitationAction, setOwnerAction, setRoleAction, unblockAction } from "@/web/actions";
import { requireSuperuser } from "@/web/session";
import Link from "next/link";

export const metadata = { title: "Users & agents – TALAN" };
type SP = Record<string, string | undefined>;
const stateBadge = (s: string) => (s === "pending" ? "" : "bad");

export default async function Users({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { principal } = await requireSuperuser();
  const kind = sp.kind === "human" || sp.kind === "agent" ? sp.kind : undefined;
  const status = sp.status === "active" || sp.status === "blocked" ? sp.status : undefined;
  const [accts, invites, owners] = await Promise.all([
    listAccounts(principal, { q: sp.q, kind, status, cursor: sp.cursor, limit: 25 }),
    listInvitations(principal),
    listAccounts(principal, { kind: "human", status: "active", limit: 50 }),
  ]);
  const pending = invites.filter((i) => i.state !== "accepted");
  return (
    <>
      <h1>Users &amp; agents</h1>

      <h2>Invite a colleague</h2>
      <div className="card"><SimpleForm action={inviteUserAction} submit="Send invitation">
        <div className="row"><div className="grow"><label>Email address</label><input name="email" type="email" required style={{ width: "100%" }} /></div>
          <div className="grow"><label>Display name</label><input name="displayName" required maxLength={120} style={{ width: "100%" }} /></div></div>
        <p className="hint">They get an email with a sign-in link and a verification code. New people start as regular users.</p>
      </SimpleForm></div>

      <h2>Invitations</h2>
      {pending.length === 0 ? <div className="card empty">No pending or expired invitations.</div> : (
        <div className="card table-wrap"><table><thead><tr><th>Email</th><th>Name</th><th>Status</th><th>Expires</th><th /></tr></thead><tbody>
          {pending.map((i) => (<tr key={i.id}><td>{i.email}</td><td>{i.displayName}</td><td><span className={`badge ${stateBadge(i.state)}`}>{i.state}</span></td><td className="nowrap">{new Date(i.expiresAt).toLocaleDateString("en-GB")}</td>
            <td className="row">{i.state !== "cancelled" && <ActionButton action={resendInvitationAction} fields={{ id: i.id }} label="Resend" />}
              {i.state === "pending" && <ActionButton action={cancelInvitationAction} fields={{ id: i.id }} label="Cancel" danger confirm={`Cancel the invitation for ${i.email}?`} />}</td></tr>))}
        </tbody></table></div>)}

      <h2>Create an agent account</h2>
      <div className="card"><SimpleForm action={createAgentAction} submit="Create agent">
        <div className="row"><div className="grow"><label>Agent name <span className="hint">e.g. “Anna&apos;s coding assistant”</span></label><input name="displayName" required maxLength={120} style={{ width: "100%" }} /></div>
          <div className="grow"><label>Responsible owner</label><select name="ownerId" required style={{ width: "100%" }}>{owners.items.map((o) => <option key={o.id} value={o.id}>{o.displayName}</option>)}</select></div></div>
        <p className="hint">Agents never need an email address. The owner then creates tokens under Agent connections. Agents always have regular permissions.</p>
      </SimpleForm></div>

      <h2>Accounts</h2>
      <form method="get" className="row">
        <input name="q" defaultValue={sp.q} placeholder="Search by name or email" className="grow" aria-label="Search accounts" />
        <select name="kind" defaultValue={kind ?? ""}><option value="">Humans &amp; agents</option><option value="human">Humans</option><option value="agent">Agents</option></select>
        <select name="status" defaultValue={status ?? ""}><option value="">Any status</option><option value="active">Active</option><option value="blocked">Blocked</option></select>
        <button>Filter</button>
      </form>
      <div className="card table-wrap"><table><thead><tr><th>Name</th><th>Kind</th><th>Role</th><th>Owner</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {accts.items.map((a) => (<tr key={a.id}>
          <td><strong>{a.displayName}</strong><div className="muted">{a.email ?? ""}</div></td>
          <td><span className={`badge ${a.kind === "agent" ? "agent" : ""}`}>{a.kind === "agent" ? "Agent" : "Human"}</span></td>
          <td>{a.role}</td><td>{a.owner?.name ?? "—"}</td>
          <td><span className={`badge ${a.effectiveStatus === "active" ? "" : "bad"}`}>{a.effectiveStatus === "active" ? "Active" : a.effectiveStatus === "blocked" ? "Blocked" : "Suspended (owner blocked)"}</span></td>
          <td><div className="row">
            {a.status === "active" ? <ActionButton action={blockAction} fields={{ id: a.id }} label="Block" danger confirm={`Block ${a.displayName}? ${a.kind === "human" ? "Their agents are suspended too. " : ""}Access stops on their next request.`} />
              : <ActionButton action={unblockAction} fields={{ id: a.id }} label="Unblock" />}
            {a.kind === "human" && <ActionButton action={setRoleAction} fields={{ id: a.id, role: a.role === "superuser" ? "regular" : "superuser" }} label={a.role === "superuser" ? "Make regular" : "Make superuser"} confirm={a.role === "superuser" ? `Remove superuser rights from ${a.displayName}?` : `Make ${a.displayName} a superuser? They will need two-step verification.`} />}
            {a.effectiveStatus === "suspended_owner_blocked" && <ActionButton action={reactivateAgentAction} fields={{ id: a.id }} label="Reactivate anyway" confirm="Keep this agent running although its owner is blocked?" />}
            <Link className="btn secondary" href={`/admin/audit?accountId=${a.id}`}>Activity</Link>
          </div>
            {a.kind === "agent" && <details><summary className="muted">Change owner</summary>
              <SimpleForm action={setOwnerAction} submit="Assign"><input type="hidden" name="id" value={a.id} />
                <select name="ownerId">{owners.items.map((o) => <option key={o.id} value={o.id}>{o.displayName}</option>)}</select></SimpleForm></details>}
          </td></tr>))}
      </tbody></table>
      {accts.items.length === 0 && <div className="empty">No accounts match.</div>}</div>
      {accts.nextCursor && <Link className="btn secondary" href={`/admin/users?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(kind ? { kind } : {}), ...(status ? { status } : {}), cursor: accts.nextCursor })}`}>Next page →</Link>}
    </>
  );
}
