-- Two read indexes that schema.sql creates for new installs. Optional for a database created before this version:
-- the Worker gives the same answers without them, only with more rows read. Safe to apply once 0002 has run (one index uses
-- deliveries.identity_id), before or
-- after deploying, and safe to run again: each statement does nothing when its index already exists.
-- Most authorization checks look a grant's live tokens up by grant, kind and expiry.
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id, kind, expires_at);
-- The hourly wake cap counts one source's recent deliveries to one subscription each time an event is queued.
CREATE INDEX IF NOT EXISTS deliveries_source_recent ON deliveries(identity_id, sub, source, created_at);
