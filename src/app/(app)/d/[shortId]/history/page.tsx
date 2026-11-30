import Link from "next/link";
import { AppError } from "@/server/errors";
import { listRevisions } from "@/server/services/documents";
import { requireSession } from "@/web/session";

export default async function History({ params, searchParams }: { params: Promise<{ shortId: string }>; searchParams: Promise<{ cursor?: string }> }) {
  const { shortId } = await params; const { cursor } = await searchParams;
  const { principal } = await requireSession();
  try {
    const r = await listRevisions(principal, { shortId }, { cursor, limit: 30 });
    return (<><h1>Revision history</h1><p><Link href={`/d/${shortId}`}>← Back to document</Link></p>
      <div className="card table-wrap"><table><thead><tr><th>Revision</th><th>Saved by</th><th>When</th><th>Title</th><th /></tr></thead><tbody>
        {r.items.map((v) => (<tr key={v.revision}><td>{v.revision}</td>
          <td>{v.editedBy.name} {v.editedBy.kind === "agent" && <span className="badge agent">Agent</span>}</td>
          <td className="nowrap">{new Date(v.createdAt).toLocaleString("en-GB")}</td><td>{v.title}</td>
          <td><Link href={`/d/${shortId}/history/${v.revision}`}>View</Link></td></tr>))}
      </tbody></table></div>
      {r.nextCursor && <Link className="btn secondary" href={`/d/${shortId}/history?cursor=${r.nextCursor}`}>Older revisions →</Link>}</>);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") return <div className="card empty"><h1>Document not found</h1><Link className="btn" href="/">Back to the library</Link></div>;
    throw e;
  }
}
