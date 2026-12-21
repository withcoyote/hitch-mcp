-- Records which registered client apps have turned a sign-in into tokens. A client that has signed in then stays
-- registered after its connections are revoked or expire, so ChatGPT or Claude can sign in again with the client id
-- it kept; without this, any registration ten minutes later removed it and the app saw "Sign-in request not recognised".
-- Apply once to every database created before this version, BEFORE deploying the Worker that needs it: without the
-- table, /register and the token endpoint fail. The previous Worker keeps working with the table added.
-- Clients that hold tokens when it runs are recorded as used from their registration time. Safe to run again.
CREATE TABLE IF NOT EXISTS oauth_client_use (client_id TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
INSERT OR IGNORE INTO oauth_client_use (client_id, used_at)
  SELECT id, created_at FROM oauth_clients WHERE id IN (SELECT client_id FROM oauth_tokens);
