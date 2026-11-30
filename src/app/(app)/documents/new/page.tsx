import { DocForm } from "@/web/components";
import { createDocumentAction } from "@/web/actions";
export const metadata = { title: "Create document – TALAN" };

export default function NewDoc() {
  return (<><h1>Create document</h1>
    <p className="muted">Skills and prompts are Markdown. They are only stored and shown, never run.</p>
    <DocForm action={createDocumentAction} initial={{ type: "prompt", title: "", description: "", content: "", tags: [] }} /></>);
}
