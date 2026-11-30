import { randomUUID } from "node:crypto";
import type { RequestCtx } from "./auth/credentials";

export function requestCtx(req: Request): RequestCtx {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return {
    requestId: req.headers.get("x-vercel-id") ?? randomUUID(),
    ip: fwd || req.headers.get("x-real-ip") || undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  };
}
