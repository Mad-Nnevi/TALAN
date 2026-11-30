import Link from "next/link";
import { AppError } from "@/server/errors";
import { getRevision } from "@/server/services/documents";
import { Markdown } from "@/web/markdown";
import { requireSession } from "@/web/session";

export default async function RevisionPage({ params }: { params: Promise<{ shortId: string; rev: string }> }) {
  const { shortId, rev } = await params;
  const { principal } = await requireSession();
  try {
    const v = await getRevision(principal, { shortId }, Number(rev));
    return (<><p><Link href={`/d/${shortId}/history`}>← All revisions</Link></p>
      <h1>{v.title} <span className="muted">· revision {v.revision}</span></h1>
      <p className="muted">Saved by {v.editedBy.name}{v.editedBy.kind === "agent" ? " (Agent)" : ""} on {new Date(v.createdAt).toLocaleString("en-GB")}. This is a read-only snapshot.</p>
      {v.isDeletion && <div className="banner warn">This revision records a deletion.</div>}
      <div className="card"><Markdown source={v.content} /></div>
      <details><summary>Raw Markdown</summary><pre>{v.content}</pre></details></>);
  } catch (e) {
    if (e instanceof AppError && (e.code === "not_found" || e.code === "validation")) return <div className="card empty"><h1>Revision not found</h1><Link className="btn" href={`/d/${shortId}/history`}>Back to history</Link></div>;
    throw e;
  }
}
