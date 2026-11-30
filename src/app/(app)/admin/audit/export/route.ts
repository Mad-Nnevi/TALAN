import { AppError } from "@/server/errors";
import { exportAudit } from "@/server/services/audit-log";
import { requireSession } from "@/web/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { principal } = await requireSession(); // provider session required (middleware); service re-checks superuser + MFA
  const u = new URL(req.url);
  const g = (k: string) => u.searchParams.get(k) || undefined;
  const format = g("format") === "json" ? "json" : "csv";
  try {
    const to = g("to") ? new Date(new Date(g("to")!).getTime() + 86_400_000) : undefined;
    const r = await exportAudit(principal, { accountId: g("accountId"), action: g("action"), channel: g("channel") as any, outcome: g("outcome") as any, from: g("from") as any, to: to as any }, format);
    return new Response(r.body, { headers: { "content-type": r.contentType, "content-disposition": `attachment; filename="talan-audit-${new Date().toISOString().slice(0, 10)}.${format}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (e) {
    if (e instanceof AppError) return new Response(e.message, { status: e.code === "forbidden" || e.code === "mfa_required" || e.code === "blocked" ? 403 : e.code === "validation" ? 400 : 503 });
    return new Response("Export failed. Please try again.", { status: 500 });
  }
}
