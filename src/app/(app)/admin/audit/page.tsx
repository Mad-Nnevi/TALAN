import Link from "next/link";
import { AppError } from "@/server/errors";
import { queryAudit } from "@/server/services/audit-log";
import { requireSuperuser } from "@/web/session";

export const metadata = { title: "Audit log – TALAN" };
type SP = Record<string, string | undefined>;

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { principal } = await requireSuperuser();
  const filter = {
    accountId: sp.accountId || undefined, action: sp.action || undefined,
    channel: (["web", "mcp", "system"].includes(sp.channel ?? "") ? sp.channel : undefined) as any,
    outcome: (["success", "denied", "failure"].includes(sp.outcome ?? "") ? sp.outcome : undefined) as any,
    from: sp.from ? (new Date(sp.from) as any) : undefined,
    to: sp.to ? (new Date(new Date(sp.to).getTime() + 86_400_000) as any) : undefined,
  };
  let res, error: string | null = null;
  try { res = await queryAudit(principal, { ...filter, cursor: sp.cursor, limit: 50 }); }
  catch (e) { error = e instanceof AppError ? e.message : "Could not load the audit log."; }
  const exportQs = new URLSearchParams(Object.entries({ accountId: sp.accountId, action: sp.action, channel: sp.channel, outcome: sp.outcome, from: sp.from, to: sp.to }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <h1>Audit log</h1>
      <form method="get" className="card">
        <div className="row">
          <label className="grow">Account ID<input name="accountId" defaultValue={sp.accountId} style={{ width: "100%" }} /></label>
          <label>Action starts with<input name="action" defaultValue={sp.action} placeholder="document." /></label>
          <label>Channel<select name="channel" defaultValue={sp.channel ?? ""}><option value="">Any</option><option value="web">Web</option><option value="mcp">MCP</option><option value="system">System</option></select></label>
          <label>Outcome<select name="outcome" defaultValue={sp.outcome ?? ""}><option value="">Any</option><option value="success">Success</option><option value="denied">Denied</option><option value="failure">Failure</option></select></label>
          <label>From<input type="date" name="from" defaultValue={sp.from} /></label><label>To<input type="date" name="to" defaultValue={sp.to} /></label>
        </div>
        <div className="row" style={{ marginTop: 10 }}><button>Apply filters</button><Link className="btn secondary" href="/admin/audit">Clear</Link><span className="grow" />
          <a className="btn secondary" href={`/admin/audit/export?format=csv&${exportQs}`}>Export CSV</a><a className="btn secondary" href={`/admin/audit/export?format=json&${exportQs}`}>Export JSON</a></div>
        <p className="hint">Exports include everything matching the filters (up to 50,000 rows) and are themselves recorded here. Times are UTC.</p>
      </form>
      {error && <div className="banner err" role="alert">{error}</div>}
      {res && res.items.length === 0 && <div className="card empty">No events match these filters.</div>}
      {res && res.items.length > 0 && (
        <div className="card table-wrap"><table><thead><tr><th>Time (UTC)</th><th>Who</th><th>Channel</th><th>Action</th><th>Target</th><th>Rev</th><th>Outcome</th><th>Details</th></tr></thead><tbody>
          {res.items.map((e) => (<tr key={e.id}>
            <td className="nowrap">{e.occurredAt.replace("T", " ").slice(0, 19)}</td>
            <td>{e.actorName ?? "—"} {e.actorKind === "agent" && <span className="badge agent">Agent</span>}</td>
            <td>{e.channel}{e.credentialId ? <div className="muted">cred {e.credentialId.slice(0, 8)}</div> : e.clientId ? <div className="muted">client {e.clientId.slice(0, 12)}</div> : null}</td>
            <td>{e.action}</td><td className="muted">{e.targetType ? `${e.targetType} ${e.targetId?.slice(0, 8) ?? ""}` : ""}</td>
            <td>{e.revisionFrom != null || e.revisionTo != null ? `${e.revisionFrom ?? ""}→${e.revisionTo ?? ""}` : ""}</td>
            <td><span className={`badge ${e.outcome === "success" ? "" : "bad"}`}>{e.outcome}</span></td>
            <td className="muted">{e.reasonCode ?? ""}<div>{e.sourceIp ?? ""}</div></td></tr>))}
        </tbody></table></div>)}
      {res?.nextCursor && <Link className="btn secondary" href={`/admin/audit?${new URLSearchParams({ ...(Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && k !== "cursor")) as Record<string, string>), cursor: res.nextCursor })}`}>Older events →</Link>}
    </>
  );
}
