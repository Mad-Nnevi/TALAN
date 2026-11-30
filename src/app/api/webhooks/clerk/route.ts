import { Webhook } from "svix";
import { recordProviderEvent } from "@/server/services/provider-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Clerk → TALAN audit log. The signature is verified with the signing secret; unsigned/forged calls get 400.
export async function POST(req: Request) {
  const secret = process.env.CLERK_WEBHOOK_SIGNING_SECRET;
  if (!secret) return new Response("Webhook not configured", { status: 503 });
  const body = await req.text();
  let evt: { type: string; data: any };
  const id = req.headers.get("svix-id") ?? "";
  try {
    evt = new Webhook(secret).verify(body, { "svix-id": id, "svix-timestamp": req.headers.get("svix-timestamp") ?? "", "svix-signature": req.headers.get("svix-signature") ?? "" }) as any;
  } catch { return new Response("Invalid signature", { status: 400 }); }
  try {
    const r = await recordProviderEvent({ id, type: evt.type, data: evt.data });
    return Response.json({ ok: true, result: r });
  } catch {
    return new Response("Could not record event", { status: 500 }); // Clerk retries on non-2xx
  }
}
