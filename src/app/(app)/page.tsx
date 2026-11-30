import Link from "next/link";
import { AppError } from "@/server/errors";
import { listDocuments, searchDocuments } from "@/server/services/documents";
import { requireSession } from "@/web/session";

type SP = Record<string, string | undefined>;
export const metadata = { title: "Library – TALAN" };

export default async function Library({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { principal } = await requireSession();
  const filters = {
    type: (sp.type === "skill" || sp.type === "prompt" ? sp.type : undefined) as "skill" | "prompt" | undefined,
    tags: sp.tag ? sp.tag.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    createdBy: sp.creator || undefined,
    modifiedAfter: sp.after ? (new Date(sp.after) as any) : undefined,
    modifiedBefore: sp.before ? (new Date(sp.before) as any) : undefined,
    cursor: sp.cursor, limit: 20,
  };
  let result: Awaited<ReturnType<typeof listDocuments>> | null = null;
  let error: string | null = null;
  try { result = sp.q?.trim() ? await searchDocuments(principal, { ...filters, q: sp.q }) : await listDocuments(principal, filters); }
  catch (e) { error = e instanceof AppError ? e.message : "Could not load the library. Please try again."; }
  const qs = (extra: SP) => new URLSearchParams(Object.entries({ ...sp, ...extra }).filter(([, v]) => v) as [string, string][]).toString();
  const filtered = !!(sp.q || sp.type || sp.tag || sp.creator || sp.after || sp.before);

  return (
    <>
      {sp.welcome && <div className="banner ok"><strong>Welcome to TALAN.</strong> This is the team&apos;s shared library of AI skills and prompts. Search below, open anything to read or copy it, and use <Link href="/documents/new">Create document</Link> to share your own. Everyone can edit; every change keeps a revision history. To connect an AI assistant, see <Link href="/connections">Agent connections</Link>.</div>}
      {sp.deleted && <div className="banner ok" role="status">Document deleted. Its history is kept.</div>}
      <h1>Library</h1>
      <form method="get" className="card">
        <div className="row">
          <input className="grow" type="search" name="q" defaultValue={sp.q} placeholder="Search titles, descriptions, tags and content" aria-label="Search" />
          <select name="type" defaultValue={sp.type ?? ""} aria-label="Type"><option value="">All types</option><option value="skill">Skills</option><option value="prompt">Prompts</option></select>
          <input name="tag" defaultValue={sp.tag} placeholder="Tag(s), comma-separated" aria-label="Tags" />
          <button>Search</button>
          {filtered && <Link className="btn secondary" href="/">Clear</Link>}
        </div>
        <details style={{ marginTop: 8 }}><summary className="muted">More filters</summary>
          <div className="row">
            <label className="grow">Created by (account ID)<input name="creator" defaultValue={sp.creator} style={{ width: "100%" }} /></label>
            <label>Modified after<input type="date" name="after" defaultValue={sp.after} /></label>
            <label>Modified before<input type="date" name="before" defaultValue={sp.before} /></label>
          </div>
        </details>
      </form>
      {error && <div className="banner err" role="alert">{error}</div>}
      {result && result.items.length === 0 && (
        <div className="card empty">
          {filtered ? <><p><strong>Nothing matches.</strong></p><p>Try fewer words or remove a filter.</p><Link className="btn secondary" href="/">Clear filters</Link></>
            : <><p><strong>The library is empty.</strong></p><p>Be the first to share a skill or prompt.</p><Link className="btn" href="/documents/new">Create the first document</Link></>}
        </div>
      )}
      {result?.items.map((d) => (
        <article key={d.id} className="card">
          <div className="row"><span className="badge">{d.type === "skill" ? "Skill" : "Prompt"}</span>
            <Link href={d.link} className="grow"><strong>{d.title}</strong></Link>
            <span className="muted nowrap">rev {d.revision}</span></div>
          {d.description && <div>{d.description}</div>}
          <div className="muted" style={{ fontSize: ".9rem" }}>{d.excerpt}</div>
          <div className="row muted" style={{ fontSize: ".85rem", marginTop: 6 }}>
            {d.tags.map((t) => <Link key={t} className="badge" href={`/?${qs({ tag: t, cursor: undefined })}`}>{t}</Link>)}
            <span>Updated {new Date(d.updatedAt).toLocaleDateString("en-GB")} by {d.updatedBy.name}{d.updatedBy.kind === "agent" && <span className="badge agent" style={{ marginLeft: 6 }}>Agent</span>}</span>
          </div>
        </article>
      ))}
      {result?.nextCursor && <Link className="btn secondary" href={`/?${qs({ cursor: result.nextCursor })}`}>Next page →</Link>}
    </>
  );
}
