-- Identity-provider webhooks are delivered at-least-once. System-channel events carry the webhook id as request_id,
-- so a unique index makes redelivery idempotent.
CREATE UNIQUE INDEX audit_system_event_once ON audit_events (request_id, action) WHERE channel = 'system' AND request_id IS NOT NULL;
