import { z } from "zod";
import { AppError } from "./errors";

export const MAX_CONTENT_BYTES = 100_000;

const tag = z.string().trim().toLowerCase().min(1).max(32).regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u, "Tags may contain letters, numbers, - and _");
export const tagsSchema = z.array(tag).max(10).transform((t) => [...new Set(t)]);

const description = z.string().trim().max(500);
export const docFields = {
  type: z.enum(["skill", "prompt"]),
  title: z.string().trim().min(1, "Title is required").max(140),
  description: description.default(""),
  content: z.string().min(1, "Content is required").refine((s) => Buffer.byteLength(s) <= MAX_CONTENT_BYTES, `Content is limited to ${MAX_CONTENT_BYTES / 1000} KB`),
  tags: tagsSchema.default([]),
};
export const createDocSchema = z.object(docFields).strict();
export const updateDocSchema = z.object({
  expectedRevision: z.number().int().min(1),
  type: docFields.type.optional(),
  title: docFields.title.optional(),
  description: description.optional(), // no default here: a partial update must not reset omitted fields
  content: docFields.content.optional(),
  tags: tagsSchema.optional(),
}).strict();

export const docRefSchema = z.object({ id: z.string().optional(), shortId: z.string().optional() })
  .refine((v) => !!v.id !== !!v.shortId, "Provide exactly one of id or shortId");

export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new AppError("validation", r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "), {
      fields: Object.fromEntries(r.error.issues.map((i) => [i.path.join(".") || "input", i.message])),
    });
  }
  return r.data;
}
