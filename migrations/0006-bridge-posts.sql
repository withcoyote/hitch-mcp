-- Records the thread messages this deployment posts, so its own posts do not wake a watch or become owner feedback.
-- Capy's thread messages carry no author. Apply once to a database created before this version, before or after deploying:
-- until it is applied, sends still succeed and every thread message wakes as before. Safe to run again.
CREATE TABLE IF NOT EXISTS bridge_posts (
  message_id TEXT PRIMARY KEY, thread TEXT NOT NULL, identity_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS bridge_posts_created ON bridge_posts(created_at);
