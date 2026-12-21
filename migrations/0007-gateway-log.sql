-- The owner's activity log that /owner/logs shows: wakes, scans, Capy refusals and pauses, sign-ins and revokes, owner
-- decisions on uncertain writes and health changes. Fixed labels and numbers only. Kept fourteen days, at most 20,000 rows.
-- Apply once to a database created before this version, before or after deploying: until it is applied the Worker keeps
-- no log and /owner/logs says so. Safe to run again.
CREATE TABLE IF NOT EXISTS gateway_log (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
  identity_id TEXT, reason TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS gateway_log_at ON gateway_log(at);
