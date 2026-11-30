"use client";
import { useActionState, useState } from "react";
import { deleteDocumentAction } from "@/web/actions";

export function DeleteDocument({ shortId, revision, title }: { shortId: string; revision: number; title: string }) {
  const [open, setOpen] = useState(false);
  const [res, act, pending] = useActionState(deleteDocumentAction, null);
  if (!open) return <button className="secondary" onClick={() => setOpen(true)}>Delete this document…</button>;
  return (
    <form action={act} className="card" role="alertdialog" aria-labelledby="del-h">
      <p id="del-h"><strong>Delete “{title}”?</strong> It disappears from the library, search and links for everyone. Its history and the audit record are kept, and an administrator can see that it happened.</p>
      <input type="hidden" name="shortId" value={shortId} /><input type="hidden" name="expectedRevision" value={revision} />
      <div className="row"><button className="danger" disabled={pending}>{pending ? "Deleting…" : "Yes, delete"}</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Keep it</button></div>
      {res && !res.ok && <div className="banner err" role="alert">{res.error.code === "conflict" ? "Someone edited this document while you were looking at it. Reload the page, check the changes, then delete if you still want to." : res.error.message}</div>}
    </form>
  );
}
