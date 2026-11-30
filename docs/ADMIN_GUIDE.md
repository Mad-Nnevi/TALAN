# TALAN: guide for administrators

Everything below is done in the TALAN website. You never need a terminal or the database. You need the **superuser** role (the "Users & agents" and "Audit log" links appear in the top bar). You also need two-step verification set up; TALAN will guide you.

## Invite a colleague
1. **Users & agents → Invite a colleague.** Enter their email and name → **Send invitation**.
2. They get an email, follow the link and type the code they receive. They land in the library with a short welcome.
3. Under **Invitations** you can **Resend** (new email, new 14-day clock) or **Cancel**.
- *They say "I don't have an invitation"*: the invitation was never sent to that exact email, or was cancelled. Check the list; invite again.
- *"Expired"*: press **Resend**.
- Having a company email address is **not** enough to get in. An invitation is always required.

## Create an agent (an AI assistant with its own identity)
1. **Create an agent account.** Name it clearly (e.g. "Anna's coding assistant"), choose the **responsible owner**.
2. The owner opens **Agent connections**, finds the agent, picks a name and expiry, and presses **Generate token**.
3. The token is shown **once**. Copy it into the AI tool's connection settings. Never paste it into a chat.
4. Lost it? Revoke it in the same screen and generate a new one. Revoking one token doesn't affect the agent's other tokens.
- Agents never need an email address and always have normal (regular) permissions.
- Everything an agent does is labelled with the agent's name and an **Agent** badge.

## Block or unblock someone
**Users & agents → Block** (asks you to confirm). Their next click or request is refused, including AI clients already connected.
- Blocking a **person** also pauses all their agents ("Suspended (owner blocked)"). Fix this by **Change owner** (give the agent to someone else) or **Reactivate anyway**.
- You cannot block or demote the **last active superuser**. Make a second one first (**Make superuser**).

## Revoke access
- A single token: **Agent connections → Revoke** (owner or superuser).
- Someone's browser-connected AI client: same screen, "Connect with your own account".
- Everything for one person: **Block** them.

## Read and export the audit log
**Audit log** shows who did what, when, from web or MCP, and whether it worked. Filter by account, action (type `document.` or `account.`), channel, outcome and dates. **Export CSV/JSON** downloads what you filtered (opening and exporting are themselves logged). "Denied" and "failure" rows are the ones to look at if something seems wrong. The log never contains passwords, tokens or document text.

## When something goes wrong
| You see | Do |
|---|---|
| A user "has no access" | Check **Invitations** and the account's status (blocked?). |
| An agent "suspended" | Its owner is blocked; reassign or reactivate. |
| "Someone else saved changes first" (editing) | Nothing is lost. The editor keeps the text; review the latest version, then save on top. |
| Deleted a document by mistake | Deletion is a soft delete: ask the technical owner to restore it from history (see the backup guide). |
| Anything unclear | Note the time and what you clicked, then check the Audit log. |
