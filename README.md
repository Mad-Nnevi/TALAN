# TALAN

Internal, collaborative library of AI skills and prompts for colleagues and their AI agents.

- **Web app** (Next.js): library, editor with preview, revisions, agent connections, admin users, audit log.
- **MCP server** (`/mcp`, Streamable HTTP): eight document tools for AI clients; agent bearer tokens or managed OAuth.
- **One service layer** (`src/server/services`) does authorization, validation, document operations and audit for both.
- PostgreSQL stores documents, revisions, accounts, audit events (append-only).

| Read | |
|---|---|
| [docs/PROPOSAL.md](docs/PROPOSAL.md) | design decisions and what was verified |
| [docs/SETUP.md](docs/SETUP.md) | technical setup, verification status, limitations |
| [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md) | plain-language guide for administrators |
| [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md) | backups and recovery |

`npm test` (needs PostgreSQL via `DATABASE_URL_TEST`) · `npm run typecheck` · `npm run build`
