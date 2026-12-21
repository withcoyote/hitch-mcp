-- Records the project each file a project-limited connection uploads through Hitch belongs to.
-- Capy's file ids carry no project, so a restricted profile may attach a file only inside its own bound project.
-- Apply once to a database created before this version, before or after deploying. Safe to run again.
-- Without this table, project-limited connections cannot upload or attach files; connections without a
-- project list and all other tools are unchanged. The scheduled run deletes records after thirty days.
CREATE TABLE IF NOT EXISTS bridge_file_scopes (
  file_id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, project_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS bridge_file_scopes_created ON bridge_file_scopes(created_at);
