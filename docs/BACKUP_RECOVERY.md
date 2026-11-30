# TALAN: backup and recovery

Everything durable (documents, revisions, accounts, audit events, token hashes) is in PostgreSQL. The app keeps nothing on disk or in memory, so **recovering the database recovers TALAN**. Sign-in identities live in Clerk and are managed there.

## Backups

1. **Provider point-in-time recovery (primary).** Neon keeps continuous history; the window depends on your plan (check the Neon console → Settings → Storage / restore window; choose a window the company is comfortable with, e.g. 7–30 days). Nothing to run.
2. **Independent logical dump (recommended weekly, and before risky changes).** From any machine with PostgreSQL client tools, using the **owner** direct URL:
   ```bash
   pg_dump "$DATABASE_URL_MIGRATE" --format=custom --file=talan-$(date +%F).dump
   ```
   Store it in company-approved encrypted storage. A scheduled GitHub Action or any cron host can do this; credentials stay out of Vercel.
3. **Audit export (monthly).** Audit log → Export JSON with no filters; store with the dump. It is a human-readable second copy of the history.
4. Keep the Clerk and Vercel owner roles with at least two people.

## Recovery scenarios

**A. Someone deleted or damaged data (recent).** Use Neon **Restore / branch from a past time** to create a recovery branch, inspect it, then copy the needed rows back. Documents are soft-deleted: a deleted document still exists, with every revision, and can be restored by running (owner role, SQL editor):
```sql
UPDATE documents SET deleted_at = NULL, deleted_by = NULL WHERE short_id = '<id>';
```
(The revision counter has already advanced by one for the deletion; the next edit continues from it.)

**B. Whole database lost or corrupted.**
1. Create a new empty Neon database. Restore: `pg_restore --no-owner --dbname "<new direct url>" talan-YYYY-MM-DD.dump` (or use Neon's restore).
2. Re-run `scripts/runtime-role.sql` on it.
3. Update `DATABASE_URL` and `DATABASE_URL_MIGRATE` in Vercel and redeploy. The build applies any missing migrations.
4. Check `/api/health`, sign in, open the audit log.

**C. A token or credential leaked.** Revoke it in **Agent connections** (instant). Rotate `CLERK_SECRET_KEY` / `CLERK_WEBHOOK_SIGNING_SECRET` in Clerk + Vercel if those leaked. Rotate the database password with `ALTER ROLE talan_app PASSWORD '...'` and update `DATABASE_URL`.

**D. Clerk unavailable.** Humans can't sign in; **agent tokens and MCP keep working** (they don't depend on Clerk). OAuth-based MCP clients stop until Clerk returns.

## Test your restore
Twice a year restore the latest dump into a scratch database and run `npm test` against it plus a manual check of the library. An untested backup is a hope, not a backup.

## What backups cannot do
Audit records can be altered by anyone with the **owner** database credential. The dump and export copies exist so tampering can be detected by comparison.
