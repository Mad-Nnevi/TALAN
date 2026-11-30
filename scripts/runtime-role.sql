-- Run ONCE per database (Neon SQL editor, as the owner role), then use the new role's POOLED connection string as DATABASE_URL.
-- The runtime role can read and write application tables, but on audit_events it can only INSERT and SELECT:
-- no UPDATE, DELETE or TRUNCATE (triggers in the schema add a second layer).
-- Replace the password. Re-run safely after each migration that adds tables (grants are idempotent).
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'talan_app') THEN
    CREATE ROLE talan_app LOGIN PASSWORD 'CHANGE-ME-TO-A-LONG-RANDOM-PASSWORD';
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO talan_app;
GRANT SELECT, INSERT, UPDATE ON accounts, invitations, documents, agent_credentials, oauth_connections TO talan_app;
GRANT SELECT, INSERT ON document_revisions, audit_events TO talan_app;
GRANT SELECT ON schema_migrations TO talan_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events, document_revisions FROM talan_app;
REVOKE DELETE, TRUNCATE ON accounts, invitations, documents, agent_credentials, oauth_connections FROM talan_app;
