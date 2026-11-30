import Link from "next/link";
import { notFound } from "next/navigation";
import { AppError } from "@/server/errors";
import { getDocument } from "@/server/services/documents";
import { CopyButton } from "@/web/components";
import { DeleteDocument } from "./delete";
import { Markdown } from "@/web/markdown";
import { requireSession } from "@/web/session";
import { headers } from "next/headers";

export default async function DocumentPage({ params, searchParams }: { params: Promise<{ shortId: string }>; searchParams: Promise<{ view?: string }> }) {
  const { shortId } = await params;
  const { view } = await searchParams;
  const { principal } = await requireSession();
  let d: Awaited<ReturnType<typeof getDocument>>;
  try { d = await getDocument(principal, { shortId }); }
  catch (e) { if (e instanceof AppError && e.code === "not_found") return <NotFoundCard />; throw e; }
  const h = await headers();
  const origin = process.env.APP_URL ?? `https://${h.get("host")}`;
  const link = `${origin}/d/${d.shortId}`;
  const raw = view === "raw";
  return (
    <>
      <div className="row"><span className="badge">{d.type === "skill" ? "Skill" : "Prompt"}</span><h1 className="grow" style={{ margin: 0 }}>{d.title}</h1></div>
      {d.description && <p>{d.description}</p>}
      <div className="row muted" style={{ fontSize: ".9rem" }}>
        {d.tags.map((t) => <Link key={t} className="badge" href={`/?tag=${encodeURIComponent(t)}`}>{t}</Link>)}
      </div>
      <div className="card">
        <div className="row" style={{ fontSize: ".9rem" }}>
          <span>Created by <strong>{d.createdBy.name}</strong>{d.createdBy.kind === "agent" && <span className="badge agent" style={{ marginLeft: 6 }}>Agent</span>}</span>
          <span>· Last edited by <strong>{d.updatedBy.name}</strong>{d.updatedBy.kind === "agent" && <span className="badge agent" style={{ marginLeft: 6 }}>Agent</span>} on {new Date(d.updatedAt).toLocaleString("en-GB")}</span>
          <span>· Revision {d.revision}</span>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <span>Sharing ID <code>{d.shortId}</code></span><CopyButton text={d.shortId} label="Copy ID" /><CopyButton text={link} label="Copy link" />
          <span className="hint">Colleagues need to sign in to open the link.</span>
        </div>
      </div>
      <div className="row">
        <Link className={raw ? "btn secondary" : "btn"} href={`/d/${d.shortId}`}>Rendered</Link>
        <Link className={raw ? "btn" : "btn secondary"} href={`/d/${d.shortId}?view=raw`}>Raw Markdown</Link>
        <CopyButton text={d.content} label="Copy content" />
        <span className="grow" />
        <Link className="btn secondary" href={`/d/${d.shortId}/edit`}>Edit</Link>
        <Link className="btn secondary" href={`/d/${d.shortId}/history`}>History</Link>
      </div>
      <div className="card">{raw ? <pre>{d.content}</pre> : <Markdown source={d.content} />}</div>
      <h2>Delete</h2>
      <DeleteDocument shortId={d.shortId} revision={d.revision} title={d.title} />
    </>
  );
}

function NotFoundCard() {
  return <div className="card empty"><h1>Document not found</h1><p>It may have been deleted, or the link is incorrect. Ask the person who shared it, or search the library.</p><Link className="btn" href="/">Back to the library</Link></div>;
}
void notFound;
