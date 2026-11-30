import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Everything requires a signed-in provider session except the pages/endpoints below.
// /mcp authenticates itself (agent token or OAuth) and returns 401 + discovery metadata; webhooks verify signatures.
const isPublic = createRouteMatcher(["/sign-in(.*)", "/sign-up(.*)", "/mcp(.*)", "/.well-known/(.*)", "/api/webhooks/(.*)", "/api/health"]);

export default clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});

export const config = { matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"] };
