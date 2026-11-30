"use client";
import { useActionState, useState, type ReactNode } from "react";
import type { ActionResult } from "./actions";
import { Markdown } from "./markdown";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="secondary" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1800); } catch { window.prompt("Copy this:", text); }
    }}>{done ? "Copied ✓" : label}</button>
  );
}

export function ErrorBanner({ result }: { result: ActionResult<any> | null | undefined }) {
  if (!result || result.ok) return null;
  return <div className="banner err" role="alert">{result.error.message}</div>;
}

/** Small action button with inline error, used for admin row actions. */
export function ActionButton({ action, fields, label, danger, confirm }: {
  action: (s: unknown, f: FormData) => Promise<ActionResult<any>>; fields: Record<string, string>; label: string; danger?: boolean; confirm?: string;
}) {
  const [res, act, pending] = useActionState(action, null);
  return (
    <form action={act} onSubmit={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }} style={{ display: "inline-block" }}>
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button className={danger ? "danger" : "secondary"} disabled={pending}>{pending ? "…" : label}</button>
      {res && !res.ok && <div className="banner err" role="alert">{res.error.message}</div>}
    </form>
  );
}

export function SimpleForm({ action, children, submit }: { action: (s: unknown, f: FormData) => Promise<ActionResult<any>>; children: ReactNode; submit: string }) {
  const [res, act, pending] = useActionState(action, null);
  return (
    <form action={act}>
      {children}
      <div style={{ marginTop: 12 }}><button disabled={pending}>{pending ? "Working…" : submit}</button></div>
      <ErrorBanner result={res} />
      {res?.ok && <div className="banner ok" role="status">Done.</div>}
    </form>
  );
}

type DocInit = { shortId?: string; revision?: number; type: string; title: string; description: string; content: string; tags: string[] };

/**
 * Create/edit form with preview. On a conflict the typed text stays in the form (nothing is cleared); the user can
 * open the latest version in a new tab, then choose "Save on top of latest" — which is an explicit decision and still
 * keeps the other person's version in history.
 */
export function DocForm({ action, initial }: { action: (s: unknown, f: FormData) => Promise<ActionResult>; initial: DocInit }) {
  const [res, act, pending] = useActionState(action, null);
  const [content, setContent] = useState(initial.content);
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [rev, setRev] = useState(initial.revision ?? 0);
  const conflict = res && !res.ok && res.error.code === "conflict" ? res.error : null;
  const fieldErr = (k: string) => (res && !res.ok ? res.error.fields?.[k] : undefined);
  return (
    <form action={act}>
      {initial.shortId && <input type="hidden" name="shortId" value={initial.shortId} />}
      {initial.shortId && <input type="hidden" name="expectedRevision" value={rev} />}
      {conflict && (
        <div className="banner warn" role="alert">
          <strong>Someone else saved changes first.</strong> {conflict.currentUpdatedBy ? `${conflict.currentUpdatedBy} saved revision ${conflict.currentRevision}. ` : ""}
          Your text below is still here and nothing was overwritten.
          <div className="row" style={{ marginTop: 8 }}>
            <a className="btn secondary" href={`/d/${initial.shortId}`} target="_blank" rel="noreferrer">Review latest version (new tab)</a>
            <button type="button" onClick={() => setRev(conflict.currentRevision!)}>Keep my version on top of revision {conflict.currentRevision}</button>
            <span className="hint">The other version stays in the history.</span>
          </div>
        </div>
      )}
      {res && !res.ok && !conflict && <div className="banner err" role="alert">{res.error.message}</div>}
      <div className="row">
        <div><label htmlFor="type">Type</label>
          <select id="type" name="type" defaultValue={initial.type}><option value="skill">Skill</option><option value="prompt">Prompt</option></select></div>
        <div className="grow"><label htmlFor="title">Title</label><input id="title" name="title" defaultValue={initial.title} required maxLength={140} style={{ width: "100%" }} />
          {fieldErr("title") && <div className="hint" style={{ color: "var(--danger)" }}>{fieldErr("title")}</div>}</div>
      </div>
      <label htmlFor="description">Short description <span className="hint">What it does and when to use it</span></label>
      <input id="description" name="description" defaultValue={initial.description} maxLength={500} style={{ width: "100%" }} />
      <label htmlFor="tags">Tags <span className="hint">Comma-separated, up to 10 (letters, numbers, - and _)</span></label>
      <input id="tags" name="tags" defaultValue={initial.tags.join(", ")} style={{ width: "100%" }} />
      <label htmlFor="content">Content (Markdown)</label>
      <div className="row" role="tablist">
        <button type="button" className={view === "edit" ? "" : "secondary"} onClick={() => setView("edit")}>Write</button>
        <button type="button" className={view === "preview" ? "" : "secondary"} onClick={() => setView("preview")}>Preview</button>
      </div>
      <textarea id="content" name="content" value={content} onChange={(e) => setContent(e.target.value)} required hidden={view === "preview"} style={{ marginTop: 8 }} />
      {view === "preview" && <div className="card md" style={{ minHeight: 260 }}><Markdown source={content} /></div>}
      {fieldErr("content") && <div className="hint" style={{ color: "var(--danger)" }}>{fieldErr("content")}</div>}
      <div className="row" style={{ marginTop: 14 }}>
        <button disabled={pending}>{pending ? "Saving…" : initial.shortId ? "Save new revision" : "Create document"}</button>
        <a className="btn secondary" href={initial.shortId ? `/d/${initial.shortId}` : "/"}>Cancel</a>
      </div>
    </form>
  );
}

export function SecretReveal({ token }: { token: string }) {
  return (
    <div className="secret" role="status">
      <strong>Copy this token now. It is shown only once.</strong>
      <p><code>{token}</code></p>
      <CopyButton text={token} label="Copy token" />
      <p className="hint">Put it in your AI client&apos;s connection settings, never in a chat. If you lose it, revoke it and create a new one.</p>
    </div>
  );
}

export function TokenForm({ agentId, action }: { agentId: string; action: (s: unknown, f: FormData) => Promise<ActionResult<{ token?: string }>> }) {
  const [res, act, pending] = useActionState(action, null);
  return (
    <form action={act} className="row" style={{ alignItems: "flex-end" }}>
      <input type="hidden" name="agentId" value={agentId} />
      <div className="grow"><label>Token name <span className="hint">e.g. “Laptop – Claude Code”</span></label><input name="name" required maxLength={80} style={{ width: "100%" }} /></div>
      <div><label>Expires after</label><select name="expiresInDays" defaultValue="90"><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option></select></div>
      <button disabled={pending}>{pending ? "Creating…" : "Generate token"}</button>
      <div style={{ flexBasis: "100%" }}>
        <ErrorBanner result={res} />
        {res?.ok && res.token && <SecretReveal token={res.token} />}
      </div>
    </form>
  );
}
