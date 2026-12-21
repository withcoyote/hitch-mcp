-- Stores the connection a sign-in asked for on the sign-in page. It is only shown to the owner on /approve;
-- the owner's approval alone binds a profile to a grant (oauth_grant_identities).
-- Apply once to every database created before this version, BEFORE deploying the Worker that needs it.
-- Without it both /authorize and /approve fail on every install, legacy single-key installs included: no sign-in
-- can start and no pending sign-in can be approved. It is the step before 0005-indexes.sql in migrations/single-endpoint.json; a
-- database already past that plan, or that never needed it, applies this file alone.
-- The previous Worker keeps working with the added nullable column.
-- SQLite has no ADD COLUMN IF NOT EXISTS: a second run fails with "duplicate column name" and changes nothing.
ALTER TABLE oauth_requests ADD COLUMN requested_identity_id TEXT;
