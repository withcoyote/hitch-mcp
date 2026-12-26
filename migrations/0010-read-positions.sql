CREATE TABLE IF NOT EXISTS hitch_read_positions (
  key_hash TEXT PRIMARY KEY, position TEXT NOT NULL, written_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS hitch_read_positions_expiry ON hitch_read_positions(expires_at);
