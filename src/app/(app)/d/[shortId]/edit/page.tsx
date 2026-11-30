import { AppError } from "@/server/errors";
import { getDocument } from "@/server/services/documents";
import { updateDocumentAction } from "@/web/actions";
import { DocForm } from "@/web/components";
import { requireSession } from "@/web/session";
import Link from "next/link";

export default async function EditPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const { principal } = await requireSession();
  try {
    const d = await getDocument(principal, { shortId });
    return (<><h1>Edit “{d.title}”</h1>
      <p className="muted">Saving creates revision {d.revision + 1}. If someone saves first, you will see a conflict and your text is kept.</p>
      <DocForm action={updateDocumentAction} initial={{ shortId: d.shortId, revision: d.revision, type: d.type, title: d.title, description: d.description, content: d.content, tags: d.tags }} /></>);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") return <div className="card empty"><h1>Document not found</h1><p>It may have been deleted.</p><Link className="btn" href="/">Back to the library</Link></div>;
    throw e;
  }
}
