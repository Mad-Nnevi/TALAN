import { listAccounts, listCredentials, listOauthConnections } from "@/server/services/accounts";
import { ActionButton, CopyButton, TokenForm } from "@/web/components";
import { createTokenAction, revokeOauthAction, revokeTokenAction } from "@/web/actions";
import { requireSession } from "@/web/session";

export const metadata = { title: "Agent connections – TALAN" };
const d = (s: string | null) => (s ? new Date(s).toLocaleString("en-GB") : "never");

export default async function Connections() {
  const { principal, account } = await requireSession();
  const mcpUrl = process.env.MCP_RESOURCE_URL ?? `${process.env.APP_URL ?? ""}/mcp`;
  const agents = (await listAccounts(principal, { kind: "agent", limit: 50 })).items;
  const mine = await listOauthConnections(principal, account.id);
  const creds: Record<string, Awaited<ReturnType<typeof listCredentials>>> = Object.fromEntries(await Promise.all(agents.map(async (a) => [a.id, await listCredentials(principal, a.id)] as const)));

  return (
    <>
      <h1>Agent connections</h1>
      <div className="card">
        <strong>MCP server URL</strong>
        <div className="row"><code className="grow" style={{ wordBreak: "break-all" }}>{mcpUrl}</code><CopyButton text={mcpUrl} label="Copy URL" /></div>
        <p className="hint">Put the URL and a token into your AI client&apos;s connection settings, not into a chat.</p>
      </div>

      <h2>Connect with your own account (browser sign-in)</h2>
      <div className="card">
        <p>In your AI client, add a remote MCP server with the URL above. The client opens a TALAN sign-in page, you approve access, and it connects automatically. Actions are recorded as <strong>you</strong>, via MCP. It can read, create, edit and delete documents like you can, and nothing administrative.</p>
        <p className="hint">Status: depends on your client supporting browser sign-in for MCP servers. Not every client does. See “Supported clients” below.</p>
        {mine.length === 0 ? <p className="muted">No clients connected yet.</p> : (
          <div className="table-wrap"><table><thead><tr><th>Client</th><th>Connected</th><th>Last used</th><th>Status</th><th /></tr></thead><tbody>
            {mine.map((c) => (<tr key={c.id}><td>{c.clientName ?? c.clientId}</td><td>{d(c.createdAt)}</td><td>{d(c.lastUsedAt)}</td><td><span className={`badge ${c.status === "revoked" ? "bad" : ""}`}>{c.status}</span></td>
              <td>{c.status === "active" && <ActionButton action={revokeOauthAction} fields={{ id: c.id }} label="Revoke" danger confirm="Revoke this connection? The client will lose access immediately." />}</td></tr>))}
          </tbody></table></div>)}
      </div>

      <h2>{account.role === "superuser" ? "Agent accounts" : "Your agents"}</h2>
      {agents.length === 0 && <div className="card empty"><p><strong>No agent accounts{account.role === "superuser" ? " yet" : " are assigned to you"}.</strong></p>
        <p>{account.role === "superuser" ? "Create one under Users & agents, then assign an owner." : "Ask a superuser to create an agent account and make you its owner."}</p></div>}
      {agents.map((a) => (
        <section key={a.id} className="card">
          <div className="row"><h3 style={{ margin: 0 }} className="grow">{a.displayName} <span className="badge agent">Agent</span></h3>
            <span>Owner: <strong>{a.owner?.name}</strong></span>
            <span className={`badge ${a.effectiveStatus === "active" ? "" : "bad"}`}>{a.effectiveStatus === "active" ? "Active" : a.effectiveStatus === "blocked" ? "Blocked" : "Suspended (owner blocked)"}</span></div>
          {a.effectiveStatus !== "active" && <div className="banner warn">This agent cannot connect right now. A superuser must unblock it, reassign it, or reactivate it.</div>}
          <h4>Tokens</h4>
          {creds[a.id].length === 0 ? <p className="muted">No tokens yet.</p> : (
            <div className="table-wrap"><table><thead><tr><th>Name</th><th>Token</th><th>Created</th><th>Expires</th><th>Last used</th><th>Status</th><th /></tr></thead><tbody>
              {creds[a.id].map((c) => (<tr key={c.id}><td>{c.name}</td><td><code>{c.maskedToken}</code></td><td>{d(c.createdAt)}</td><td>{d(c.expiresAt)}</td><td>{d(c.lastUsedAt)}</td>
                <td><span className={`badge ${c.status === "active" ? "" : "bad"}`}>{c.status}</span></td>
                <td>{c.status === "active" && <ActionButton action={revokeTokenAction} fields={{ id: c.id }} label="Revoke" danger confirm={`Revoke token “${c.name}”? Anything using it stops working immediately. Other tokens are not affected.`} />}</td></tr>))}
            </tbody></table></div>)}
          <h4>Create a replacement or new token</h4>
          <TokenForm agentId={a.id} action={createTokenAction} />
        </section>
      ))}

      <h2>Setting up your AI client</h2>
      <div className="card">
        <p>Tokens go in the client&apos;s <em>connection settings</em> as an <code>Authorization: Bearer &lt;token&gt;</code> header. Replace <code>TOKEN</code> below.</p>
        <p><strong>Claude Code</strong> <span className="badge">not yet verified against this server</span></p>
        <pre>{`claude mcp add --transport http talan ${mcpUrl} --header "Authorization: Bearer TOKEN"`}</pre>
        <p><strong>Generic JSON configuration</strong> (clients that accept a URL and headers) <span className="badge">not yet verified</span></p>
        <pre>{JSON.stringify({ mcpServers: { talan: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer TOKEN" } } } }, null, 2)}</pre>
        <p><strong>Clients with browser sign-in only</strong> (for example some chat apps): use the “own account” method above; they cannot use manual tokens.</p>
        <p className="hint">Not every MCP client supports manually configured tokens. Your administrator will mark clients as verified once tested.</p>
      </div>
    </>
  );
}
