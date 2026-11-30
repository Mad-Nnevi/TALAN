-- TALAN initial schema. Applied once by scripts/migrate.ts (tracked in schema_migrations).

CREATE TABLE accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL CHECK (kind IN ('human','agent')),
  role             text NOT NULL DEFAULT 'regular' CHECK (role IN ('regular','superuser')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  display_name     text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  email            text,
  clerk_user_id    text,
  owner_account_id uuid REFERENCES accounts(id),
  -- A superuser explicitly reactivated an agent although its owner is blocked.
  owner_block_override boolean NOT NULL DEFAULT false,
  blocked_at       timestamptz,
  blocked_by       uuid REFERENCES accounts(id),
  created_by       uuid REFERENCES accounts(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- Account kind never grants permissions: agents are always regular, never have an identity-provider user.
  CONSTRAINT agent_is_regular CHECK (kind <> 'agent' OR role = 'regular'),
  CONSTRAINT agent_has_owner  CHECK (kind <> 'agent' OR owner_account_id IS NOT NULL),
  CONSTRAINT agent_no_idp     CHECK (kind <> 'agent' OR (clerk_user_id IS NULL AND email IS NULL)),
  CONSTRAINT human_no_owner   CHECK (kind <> 'human' OR owner_account_id IS NULL)
);
CREATE UNIQUE INDEX accounts_clerk_user_id_key ON accounts (clerk_user_id) WHERE clerk_user_id IS NOT NULL;
CREATE UNIQUE INDEX accounts_email_key ON accounts (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX accounts_owner_idx ON accounts (owner_account_id);
CREATE INDEX accounts_name_idx ON accounts (lower(display_name));

CREATE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = '42501'; END $$;
CREATE TRIGGER accounts_no_delete BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION forbid_delete();

CREATE TABLE invitations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email               text NOT NULL,
  display_name        text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  role                text NOT NULL DEFAULT 'regular' CHECK (role = 'regular'),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','cancelled')),
  provider_invitation_id text,
  invited_by          uuid NOT NULL REFERENCES accounts(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  accepted_at         timestamptz,
  accepted_account_id uuid REFERENCES accounts(id)
);
CREATE UNIQUE INDEX invitations_one_pending_per_email ON invitations (lower(email)) WHERE status = 'pending';

CREATE TABLE documents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id         text NOT NULL UNIQUE CHECK (short_id ~ '^[a-z2-9]{10}$'),
  type             text NOT NULL CHECK (type IN ('skill','prompt')),
  title            text NOT NULL,
  description      text NOT NULL DEFAULT '',
  content_md       text NOT NULL,
  tags             text[] NOT NULL DEFAULT '{}',
  created_by       uuid NOT NULL REFERENCES accounts(id),
  updated_by       uuid NOT NULL REFERENCES accounts(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  current_revision integer NOT NULL DEFAULT 1,
  deleted_at       timestamptz,
  deleted_by       uuid REFERENCES accounts(id),
  search_tsv       tsvector
);
CREATE INDEX documents_listing_idx ON documents (updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX documents_type_idx ON documents (type) WHERE deleted_at IS NULL;
CREATE INDEX documents_creator_idx ON documents (created_by) WHERE deleted_at IS NULL;
CREATE INDEX documents_tags_idx ON documents USING gin (tags);
CREATE INDEX documents_search_idx ON documents USING gin (search_tsv);

CREATE FUNCTION documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents cannot be hard-deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.short_id <> OLD.short_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'document id, short_id and creation attribution are immutable' USING ERRCODE = '42501';
    END IF;
  END IF;
  NEW.search_tsv :=
    setweight(to_tsvector('simple', coalesce(NEW.title,'')), 'A') ||
    setweight(to_tsvector('simple', array_to_string(NEW.tags, ' ')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.description,'')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.content_md,'')), 'C');
  RETURN NEW;
END $$;
CREATE TRIGGER documents_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_guard();

CREATE TABLE document_revisions (
  document_id   uuid NOT NULL REFERENCES documents(id),
  revision      integer NOT NULL CHECK (revision >= 1),
  type          text NOT NULL,
  title         text NOT NULL,
  description   text NOT NULL,
  content_md    text NOT NULL,
  tags          text[] NOT NULL,
  is_deletion   boolean NOT NULL DEFAULT false,
  edited_by     uuid NOT NULL REFERENCES accounts(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  content_sha256 text NOT NULL,
  PRIMARY KEY (document_id, revision)
);
CREATE FUNCTION forbid_update_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501'; END $$;
CREATE TRIGGER revisions_append_only BEFORE UPDATE OR DELETE ON document_revisions
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
CREATE TRIGGER revisions_no_truncate BEFORE TRUNCATE ON document_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_update_delete();

CREATE TABLE agent_credentials (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  public_id     text NOT NULL UNIQUE,         -- the visible, non-secret part of the token
  secret_hash   text NOT NULL,                -- sha-256 of the secret part; the secret itself is never stored
  created_by    uuid NOT NULL REFERENCES accounts(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES accounts(id),
  last_used_at  timestamptz
);
CREATE INDEX agent_credentials_account_idx ON agent_credentials (account_id);

-- Browser-OAuth connections (Flow C). Provider is the source of token validity;
-- this table lets users see and revoke a client, and we enforce revocation on every request.
CREATE TABLE oauth_connections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id),
  client_id     text NOT NULL,
  client_name   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES accounts(id),
  UNIQUE (account_id, client_id)
);

CREATE TABLE audit_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  actor_account_id  uuid REFERENCES accounts(id),
  actor_kind        text,
  channel           text NOT NULL CHECK (channel IN ('web','mcp','system')),
  credential_id     text,
  client_id         text,
  action            text NOT NULL,
  target_type       text,
  target_id         text,
  revision_from     integer,
  revision_to       integer,
  outcome           text NOT NULL CHECK (outcome IN ('success','denied','failure')),
  reason_code       text,
  request_id        text,
  source_ip         text,
  user_agent        text,
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_time_idx ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_actor_idx ON audit_events (actor_account_id, occurred_at DESC);
CREATE INDEX audit_action_idx ON audit_events (action, occurred_at DESC);
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_update_delete();
