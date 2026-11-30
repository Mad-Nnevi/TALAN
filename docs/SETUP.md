# TALAN: technical setup guide

For whoever owns the Vercel account. About 1–2 hours the first time. After this, **routine administration (inviting, blocking, agents, tokens, audit) happens inside TALAN**; nobody needs a terminal or database access.

## What you are setting up

| Piece | Service | Notes |
|---|---|---|
| App + MCP endpoint | Vercel | One Next.js project. MCP lives at `/mcp`. Region `arn1` (Stockholm) in `vercel.json`; keep the database in the same region. |
| Database | Neon Postgres (Vercel Marketplace) | Use the **pooled** connection string at runtime. |
| Human sign-in | Clerk (needs company approval) | Invite-only, email code. Behind an adapter (`src/server/identity/`) so it can be replaced. |
| Agent tokens | Built into TALAN | Stored hashed in the database. |

## 1. Create the Vercel project

1. Import the repository. Framework: Next.js. `vercel.json` sets the build to `npm run build`, which **applies database migrations first, then builds**.
2. Production = the `main` branch. Every other branch is a Preview.

## 2. Databases: one per environment

1. Vercel → Storage → add **Neon**. Create **two** databases/branches: *production* and *preview*. They must never share data.
2. For each, note the **pooled** URL (host contains `-pooler`) and the **direct** URL.
3. Run `scripts/runtime-role.sql` once per database (Neon SQL editor, as owner). Set a real password. This creates `talan_app`, which can **insert and read but not change or delete audit events**.
4. Environment variables (Vercel → Settings → Environment Variables), scoped separately for Production and Preview:
   - `DATABASE_URL` = pooled URL **for `talan_app`**
   - `DATABASE_URL_MIGRATE` = direct URL **for the owner role** (used only during the build)
5. Safety rule: the Preview scope must never contain the production database URL. Check this twice.

## 3. Clerk (production instance for Production, development instance for Preview)

1. Create the application. Sign-in: **Email → verification code (email code)** only. Disable passwords, social providers, and (for now) sign-up.
2. **Restrictions → Sign-up mode → Invite-only.**
3. **Multi-factor:** enable an authenticator app (TOTP) and backup codes. TALAN refuses superuser actions for any superuser who has no second factor enrolled, and sends them to their profile to set one up. *Verify in the dashboard that your plan supports MFA.*
4. **Webhooks:** add endpoint `https://<your-domain>/api/webhooks/clerk`, subscribe to `session.created`, `session.ended`, `session.removed`, `session.revoked`, `user.created`, `user.updated`. Copy the signing secret → `CLERK_WEBHOOK_SIGNING_SECRET`.
5. **OAuth for MCP (browser sign-in for AI clients):** in Clerk's MCP/OAuth settings, register the MCP server with the exact URL `https://<your-domain>/mcp`, enable audience claims, and allow public clients (Client ID Metadata Documents). Set `MCP_RESOURCE_URL` to that same URL and `CLERK_OAUTH_ISSUER` to your Clerk frontend API URL.
6. Copy keys → `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`.
7. Add your domain and the DNS records Clerk asks for (so sign-in emails come from your domain and don't land in spam).

## 4. Remaining variables

`APP_URL` (public base URL), `MCP_RESOURCE_URL`, `SETUP_TOKEN` (random, ≥16 characters), optionally `INVITATION_EXPIRY_DAYS`. See `.env.example`.

## 5. Create the first superuser (no terminal)

1. In the **Clerk dashboard → Users → Invite**, invite the first administrator's email (invite-only mode means there is no other way in).
2. They accept and sign in; TALAN shows "No invitation" (expected).
3. They open `https://<your-domain>/setup`, enter their name and the `SETUP_TOKEN`. They become superuser. This works exactly once, only while no superuser exists, and is audited.
4. They set up two-step verification when prompted. Remove `SETUP_TOKEN` from Vercel afterwards.
5. A second superuser is strongly recommended (the app refuses to block or demote the last active one).

## 6. Verify after first deploy

- `https://<domain>/api/health` → `{"ok":true}`
- Invite a test colleague from **Users & agents**; check the email arrives and sign-in works.
- Create an agent, make a token (**Agent connections**), then:
  ```bash
  curl -s -X POST https://<domain>/mcp -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
  ```
  Without the header you must get HTTP 401.
- Block the test user and confirm their next click is refused.
- Audit log shows all of the above; export a CSV.

## 7. Verification status: read this

| Area | Status |
|---|---|
| Services, permissions, concurrency, audit, tokens, MCP protocol, DB role | Automated tests against real PostgreSQL (54 tests: `npm test`) |
| Clerk integration (invitations, ban, sessions, webhooks, MFA flag, MCP OAuth token verification) | **Written but not run against a live Clerk instance.** Tested only through a fake adapter. Use the checklist above; expect small API-shape fixes. |
| Browser UI | Compiles and builds. **Not yet exercised in a browser** with real sign-in. |
| MCP clients | **Not tested against Claude, Claude Code, Cursor, etc.** Setup snippets on the Agent connections page are marked unverified. Do not assume every client supports manual tokens. |

## Provider events and their limits

Clerk webhooks are written to the audit log (channel `system`) and linked to accounts by provider user id; redelivery is de-duplicated. Limits: failed sign-in attempts for unknown emails are not delivered to us; webhooks can arrive late or out of order; logout is visible only when Clerk ends the session. TALAN's own denials (blocked, not invited, expired invitation) are logged by TALAN directly.

## Known limitations

- **No rate limiting** in the app. Enable Vercel Firewall rate limits on `/mcp` and `/sign-in`. Failed token attempts for unknown ids are logged to Vercel logs, not the audit table (so anonymous callers cannot fill it).
- Audit immutability stops the application and its runtime database role from changing records. Someone holding the **owner** database credential could still alter them; keep that credential out of Vercel runtime and export the audit log regularly.
- OAuth revocation in TALAN is enforced on every request, but TALAN does not (yet) revoke the grant inside Clerk. Token expiry there still applies.
- Search is PostgreSQL full-text plus substring match; no semantic search. Search paging is capped at 1000 results.
- Content limit 100 KB per document; MCP responses are cut at ~60 KB with an explicit `contentTruncated` flag.
- Not built because the brief didn't specify it: a review/approve workflow for changes. Today every regular user edits directly.

## Costs (check current price pages; not verified here)

Vercel (Pro seat, likely existing), Neon (small tier is plenty for ~20 users and 100+ agents; paid tiers extend restore history), Clerk (paid plan likely needed for production MFA; priced by monthly active users, and **agents are not Clerk users, so 100+ agents don't count**).

## Local development

```bash
npm install
cp .env.example .env.local        # fill in Clerk dev keys and a local DATABASE_URL
npm run migrate
npm run dev
# tests need a Postgres: DATABASE_URL_TEST=postgres://user@localhost:5432/talan_test npm test
```
