// RFC 9728 protected-resource metadata. MCP clients read it (after our 401 + WWW-Authenticate) to find the managed
// authorization server, which is Clerk. TALAN hosts no OAuth server.
export const dynamic = "force-dynamic";

const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "*" };

export async function GET() {
  const resource = process.env.MCP_RESOURCE_URL;
  const issuer = process.env.CLERK_OAUTH_ISSUER;
  if (!resource || !issuer) return Response.json({ error: "OAuth is not configured on this deployment" }, { status: 404, headers: cors });
  return Response.json(
    { resource, authorization_servers: [issuer], bearer_methods_supported: ["header"], scopes_supported: ["profile"], resource_name: "TALAN document library" },
    { headers: { ...cors, "cache-control": "public, max-age=300" } },
  );
}
export async function OPTIONS() { return new Response(null, { status: 204, headers: cors }); }
