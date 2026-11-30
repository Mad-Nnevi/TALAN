# TALAN — Proposal for review (before implementation)

Status: **implemented (MVP)**, with decisions confirmed by the product owner: own hashed agent tokens (§4), MFA enforced for superusers in-app, strict audit on content reads/exports and best-effort on list/search, first superuser via protected setup page. Clerk approval is still open; the identity layer is behind an adapter. Scale: ~20 users, 2 superusers, 100+ agents. See docs/SETUP.md §7 for what is and is not yet verified live.
Date: 2026-11-30.

Legend: **[V]** verified against vendor docs in this session · **[U]** unverified, must be checked before build · **[D]** design decision for you.

---

## 1. Architecture and managed services

| Concern | Choice | Notes |
|---|---|---|
| Hosting | Vercel (company account) | One Next.js app serves web UI, MCP endpoint and webhooks. No background processes. |
| App | Next.js (App Router) + TypeScript | Route handlers for `/mcp`, `/api/webhooks/clerk`. |
| Database | Managed Postgres via Vercel Marketplace (**Neon** recommended) | Pooled connection string for serverless; branch-per-preview gives separate preview data; point-in-time restore for recovery. |
| Human auth + sessions | **Clerk** (subject to company approval) | Invite-only mode, email-code sign-in, hosted UI components. |
| Browser OAuth for MCP | Clerk as the authorization server | We do not build or host an OAuth server. |
| Agent tokens | Own bearer tokens, stored hashed in our DB (see §3) | Deviation from "prefer provider API keys". Reasoning below. |
| Email | Clerk sends sign-in codes and invitations | No separate mail service for the MVP. |
| ORM / migrations | Drizzle + SQL migrations in repo | Migrations run by a Vercel build step against the right environment. |
| Validation | Zod, shared by web and MCP | |
| MCP | Streamable HTTP, stateless, `@modelcontextprotocol` SDK / `mcp-handler` | Compatible with Vercel functions. |

**One service layer.** `src/server/services/*` is the only code that touches the database. Every function takes a verified `Principal` (`accountId`, `kind`, `role`, `channel`, `credentialId`, `requestId`, `ip`, `userAgent`) and performs: status check → permission check → validation → operation → audit, inside one transaction for mutations. Server Actions and MCP tools are thin adapters that only build the `Principal` from verified auth. An import-boundary lint rule forbids DB access outside the service layer, and a test enumerates every service function and asserts it rejects a missing/blocked principal.

**No durable state in memory or files.** Rate limiting, if added, uses the database (or Vercel's firewall), not process memory.

**Environments.** Vercel Production and Preview each get their own Clerk instance (production vs development instance), own Neon branch/project, own secrets. Preview never sees production data or keys.

## 2. Data model (summary)

- `accounts`: `id` (uuid), `kind` (human|agent), `role` (regular|superuser), `status` (active|blocked|suspended_owner), `display_name`, `email` (humans, nullable for agents), `clerk_user_id` (unique, nullable for agents), `owner_account_id` (agents; must be an active human), `created_by`, timestamps. CHECK: agent ⇒ role=regular, clerk_user_id null; human ⇒ owner null. No deletes; no FK cascade.
- `invitations`: `id`, `email`, `display_name`, `role` (default regular), `status` (pending|accepted|cancelled|expired), `clerk_invitation_id`, `invited_by`, `expires_at`, `accepted_account_id`.
- `documents`: `id` (uuid, immutable), `short_id` (unique, immutable, 10 chars from CSPRNG, base32 without ambiguous chars; retry on unique violation), `type`, `title`, `description`, `content_md`, `tags text[]`, `created_by`, `updated_by`, `created_at`, `updated_at`, `current_revision`, `deleted_at`, `deleted_by`, generated `tsvector` plus trigram indexes. Immutability of `id`/`short_id` enforced by trigger.
- `document_revisions`: `(document_id, revision)` PK, snapshot of type/title/description/content/tags, `edited_by`, `created_at`, `change_note`, `content_sha256` (separate integrity field). Update/delete blocked by trigger; deletion also writes a tombstone revision.
- `agent_credentials`: `id`, `account_id`, `name`, `token_prefix` (shown masked), `token_hash` (SHA-256 of a 256-bit secret), `expires_at`, `revoked_at`, `revoked_by`, `created_by`, `created_at`, `last_used_at`.
- `oauth_grants` (mirror, for display and revoke): `account_id`, `clerk_client_id`/client name, `created_at`, `last_used_at`, `revoked_at`. Source of truth for validity remains Clerk plus the per-request account check.
- `audit_events`: `id`, `occurred_at` (UTC), `actor_account_id`, `actor_kind`, `channel` (web|mcp|system), `credential_id`/`client_id`, `action`, `target_type`, `target_id`, `revision_from`/`revision_to`, `outcome`, `reason_code`, `request_id`, `ip`, `user_agent`, `metadata jsonb` (allow-listed keys only).

**Append-only audit.** The app connects as role `app_rw` which has `INSERT, SELECT` on `audit_events` only; `UPDATE/DELETE/TRUNCATE` revoked, plus a trigger that raises on update/delete as a second layer. Migrations run as a separate owner role not used at runtime. (A database owner can still alter anything; that limit is documented.)

## 3. Roles, kinds and permission matrix

Role and kind are separate columns. Agents are always `regular` (DB CHECK + service check).

| Capability | Regular human | Agent | Superuser (web) | Any account via MCP |
|---|---|---|---|---|
| List/search/read/create/edit/delete documents, revisions | ✔ | ✔ | ✔ | ✔ (regular capabilities only) |
| Manage connections of agents they own | ✔ (owned only) | ✘ | ✔ (all) | ✘ |
| Invite/resend/cancel invitations | ✘ | ✘ | ✔ | ✘ |
| Create agents, assign/transfer owner | ✘ | ✘ | ✔ | ✘ |
| Block/unblock, change role | ✘ | ✘ | ✔ (not last active superuser) | ✘ |
| Revoke any credential/grant | ✘ | ✘ | ✔ | ✘ |
| View/export audit | ✘ | ✘ | ✔ | ✘ |

Policies:
- Blocking a human sets `status=blocked`; their agents become `suspended_owner` (derived at request time via owner status, so it cannot be missed). A superuser reassigns the owner, or explicitly reactivates the agent.
- Last-active-superuser guard enforced in a transaction with a row lock.
- MCP principals are built with `capabilities = document-only`; the service layer rejects admin operations when `channel=mcp` even for superusers.

## 4. Authentication flows

**Humans (web).** Clerk invite-only mode **[V]**. Superuser creates an invitation in TALAN, which calls Clerk's Invitations API (sends the email) and writes our `invitations` row. Anna follows the link, verifies the email code, Clerk webhook (signature verified) plus a first-request reconciliation activates the account and links `clerk_user_id`. Every request re-reads the account from our DB by `clerk_user_id` (never by email) and denies if blocked. Blocking also bans the Clerk user and revokes their sessions as defence in depth; the DB check is what guarantees "next request".

Facts to note:
- Clerk's invite-only mode requires an invitation link for sign-up **[V]**. Revoking an invitation stops the link but, per Clerk docs, "doesn't prevent the user from signing up if they follow the sign up flow" **[V]**. In invite-only mode sign-up is closed, so this is mitigated, but TALAN also refuses to activate any Clerk user that has no matching pending invitation (belt and braces).
- Invitations expire after a month in Clerk **[V]**; we will set our own shorter expiry and treat ours as authoritative.
- Clerk Invitations API is rate-limited to 100/hour **[V]**; fine for this scale.

**MFA for superusers [U — material risk].** I could not confirm that Clerk can enforce MFA for a subset of users. Likely options: (a) enable TOTP for the instance and have TALAN refuse superuser sessions lacking a verified second factor (checked server-side per request via session claims/reverification), forcing enrolment on first superuser sign-in; (b) enforce MFA for everyone. Need to confirm in Clerk docs/dashboard before build. **[D]**

**Agents (token).** Agent accounts exist only in our DB: no Clerk user, no mailbox, no interactive verification. This is the main reason I do not recommend Clerk's user-associated API keys: they attach to a Clerk user, and I could not verify that a Clerk user can exist without an email **[U]** or whether API keys are GA **[U]** (docs page does not say). Own tokens give us per-request status checks, exact audit correlation and no provider admin credentials for agents.

Token design: `tlk_<8-char public id>_<43-char base64url secret>` from 256 bits of CSPRNG; store only SHA-256 of the secret (high-entropy, so a fast hash is appropriate; this is an API key, not a password); constant-time compare; shown once; masked as `tlk_ab12cd34_••••`; expiry 30/90/365 days (no "never" in MVP); individual revoke; `last_used_at` updated at most once a minute. Sent only in `Authorization: Bearer`. Never logged: the logger and audit allow-list drop authorization headers; GitHub-style prefix lets secret scanners detect leaks. Each request: parse → lookup by public id → hash compare → check not revoked/expired → check agent status and owner status → proceed.

**Humans via MCP OAuth (Flow C).** Clerk is the authorization server **[V]** (sign-in and consent in browser, protected-resource metadata route, audience-bound tokens, CIMD supported via "Allow public clients to connect" **[V]**). Our MCP handler verifies the token (signature, expiry, audience = MCP URL, scope), maps Clerk user → TALAN account, rechecks status in the DB, and records `channel=mcp`, client id. The actor is the human; never an agent. Gaps to settle in a spike **[U]**: whether Clerk issues refresh tokens/long-lived grants suitable for clients, whether grants can be listed and revoked per client from our UI (otherwise "revoke" = block grant in our mirror table, which we enforce on every request, plus Clerk-side revoke if the API allows), and dynamic client registration availability for clients that need DCR rather than CIMD.

## 5. Supported MCP clients (honest status)

Nothing here has been tested; that needs real clients and is part of the first spike.

| Client | OAuth browser flow | Manual bearer token |
|---|---|---|
| Claude (claude.ai / Desktop custom connectors) | Expected; Anthropic docs say servers need DCR or CIMD **[V via search]** | Anthropic lists request headers as an alternative **[V via search, details U]**; one public report of claude.ai not sending the Bearer after OAuth **[U, may be outdated]** |
| Claude Code | Expected | Expected via `--header` **[U]** |
| Cursor, VS Code, others | Varies | Varies **[U]** |
| stdio-only clients | n/a | Via `mcp-remote --header` bridge **[V via search]** |

The MCP spec has moved on DCR vs Client ID Metadata Documents across revisions **[V via search, secondary sources]**; I will confirm against the current spec. The Agent connections screen will only list a client's method after we have tested it, and will say "untested" otherwise.

## 6. Audit logging design

- **Successful mutations**: audit row inserted in the same DB transaction as the change (atomic).
- **Denials and failed requests**: written in a separate statement before the response; if that write fails, the request still fails closed and the failure is emitted to Vercel structured logs with the request ID.
- **Reads (get, revision get, export)**: audit write must succeed *before* content is returned; on failure return 503 (fail closed). **List/search**: audit written asynchronously via `waitUntil`; on failure fall back to a structured log line and a counter. **[D]** — stricter alternative is fail-closed for everything; costs availability.
- Search text is not stored; we store filter shape, result count, and a SHA-256 of the query only if you want repeat-query analysis (default off).
- **Provider events**: Clerk webhooks (`session.created`, `session.ended`, `user.created`, `invitation.*`, etc., signature-verified, idempotent by Svix id) are written as `channel=system`/web audit rows, correlated by `clerk_user_id`. Limits: failed sign-in attempts and unknown-email attempts are only partly visible to us; webhook delivery is at-least-once and can be delayed; logout is observed only when the session ends through Clerk. Documented in the admin guide.
- Export JSON/CSV: CSV cells starting with `= + - @ tab CR` are prefixed with `'`; export itself is audited (filters, row count, format) before the file is streamed.
- Retention: indefinite in MVP; no purge.

## 7. Web application (screens)

Library (search, filters, pagination), document detail (rendered + raw tabs, sanitized with rehype-sanitize; no raw HTML; links forced `rel=noopener nofollow`), create/edit with live preview, conflict screen preserving the user's draft with a side-by-side view, revision history and diff, copy ID/link, delete confirm, Agent connections, and for superusers: Users, Invitations, Agents, Audit. `/d/<short-id>` goes through Clerk middleware, then resolves via service layer; deleted or missing show the same "not found".

## 8. MCP tools

`list_documents`, `search_documents`, `get_document`, `create_document`, `update_document`, `delete_document`, `list_document_revisions`, `get_document_revision`. Zod input schemas and output schemas, cursor pagination, excerpt-only lists, content cap per response (e.g. 200 KB with explicit truncation flag), structured errors (`conflict` carries current revision, `not_found`, `forbidden`, `validation`, `rate_limited`). Annotations: reads `readOnlyHint:true`; create/update `readOnlyHint:false, destructiveHint:false`; delete `destructiveHint:true`. Tool results label document content as untrusted data; content never changes permissions or triggers execution.

## 9. One-time setup, recurring cost, limitations

One-time (about half a day for a non-developer with a guide): Vercel project from the repo; Neon via Marketplace (prod + preview); Clerk production instance (invite-only, email code, MFA setting, domain DNS records for email), webhook endpoint and secret; environment variables; seed first superuser (the only step needing a one-off command or a setup page protected by a one-time secret **[D]**; I recommend a setup page so no terminal is needed).

Recurring costs **[U — not verified; check current price pages]**: Vercel Pro (per seat, company likely already has it); Neon (free/low-tier is probably enough at this scale, paid tier for longer restore windows); Clerk (paid plan likely required for production features such as MFA and removing branding, plus per-active-user pricing). Provide a cost estimate after you confirm user count.

Limitations: audit immutability protects against application bugs and runtime credentials, not against a database owner; Clerk dependency for sign-in; OAuth revocation granularity depends on Clerk; serverless cold starts; Postgres FTS is good but not semantic search; DB-based read audit adds a write per read.

## 10. Implementation plan

0. **Spike (1 day):** Clerk invite-only + email code; MFA enforcement for subset; Clerk MCP OAuth with Claude Code, Claude Desktop/claude.ai, Cursor; bearer header on each; Clerk grant revoke. Outcome updates §4–5.
1. Repo scaffolding, env separation, CI, migrations, DB roles and triggers.
2. Service layer: principal, authz, audit, documents, revisions, concurrency.
3. Accounts, invitations, blocking, ownership, last-superuser guard, Clerk webhooks.
4. Web UI: library, detail, editor, history, conflict flow.
5. Agent tokens, MCP server, OAuth path, Agent connections screen.
6. Admin screens, audit view and exports.
7. Tests (integration against real Postgres): permission matrix across web and MCP, blocking on next request, token revoke independence, concurrency, short-id stability, soft-delete, audit atomicity, CSV injection, unauthenticated rejection on every route.
8. Vercel config, backup/recovery runbook, technical setup guide, administrator guide.

## 11. Decisions needed from you

1. Is Clerk approved by the company? If not: alternatives are WorkOS AuthKit or Microsoft Entra/Google Workspace SSO; the identity layer is isolated behind an adapter so this is a contained change.
2. OK with own hashed agent tokens instead of Clerk API keys (reason in §4)?
3. MFA: enforce for superusers only if the spike proves it feasible, otherwise MFA for everyone?
4. Read-audit failure policy (§6): fail closed on reads of content, best-effort on list/search?
5. First-superuser bootstrap via protected setup page?
6. Expected user and agent count, to size cost and rate limits.

## Sources checked

- Clerk, [Restricting access](https://clerk.com/docs/guides/secure/restricting-access) and [Invitations](https://clerk.com/docs/guides/users/inviting).
- Clerk, [Build an MCP server (Next.js)](https://clerk.com/docs/nextjs/mcp/build-mcp-server).
- Clerk, [Machine authentication overview](https://clerk.com/docs/guides/development/machine-auth/overview).
- MCP, [Authorization spec 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization.md); Anthropic, [connector authentication](https://www.claude.com/docs/connectors/building/authentication). Client behaviour and pricing: not yet verified.
