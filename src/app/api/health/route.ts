import { getPool } from "@/server/db";
export const dynamic = "force-dynamic";
// Liveness + database reachability. Returns no data about the system beyond ok/not ok.
export async function GET() {
  try { await getPool().query("SELECT 1"); return Response.json({ ok: true }); }
  catch { return Response.json({ ok: false }, { status: 503 }); }
}
