// Files uploaded through a project-limited connection are bound to the project they were declared for.
// Capy's file ids carry no project, so this record is the gateway's proof that a file belongs to a project
// and to the profile that uploaded it. Kept thirty days so an uploaded file can be attached soon after.
import { identityId } from './identities.mjs';

export const FILE_SCOPE_RETAIN_MS = 30 * 86_400_000;
const FILE_IDS = 'SELECT file_id, identity_id, project_id FROM bridge_file_scopes WHERE file_id IN (SELECT value FROM json_each(?))';
const validIds = values => Array.isArray(values) && values.length && values.every(value => typeof value === 'string' && value.length >= 1 && value.length <= 191);

export async function recordFileScopes(env, fileIds, projectId, now = Date.now()) {
  if (!validIds(fileIds) || typeof projectId !== 'string') return false;
  try {
    const identity = identityId(env);
    if (typeof identity !== 'string') return false;
    await env.DB.batch(fileIds.map(fileId => env.DB.prepare(
      'INSERT OR IGNORE INTO bridge_file_scopes (file_id, identity_id, project_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(fileId, identity, projectId, now)));
    const { results } = await env.DB.prepare(FILE_IDS).bind(JSON.stringify(fileIds)).all();
    const found = new Map(results.map(row => [row.file_id, row]));
    return fileIds.every(fileId => { const row = found.get(fileId); return row?.identity_id === identity && row?.project_id === projectId; });
  } catch { return false; }
}

export async function verifyFileScopes(env, fileIds, projectId) {
  if (!validIds(fileIds) || typeof projectId !== 'string') return false;
  try {
    const identity = identityId(env);
    if (typeof identity !== 'string') return false;
    const { results } = await env.DB.prepare(FILE_IDS).bind(JSON.stringify(fileIds)).all();
    const found = new Map(results.map(row => [row.file_id, row]));
    return fileIds.every(fileId => { const row = found.get(fileId); return row?.identity_id === identity && row?.project_id === projectId; });
  } catch { return false; }
}

export async function pruneFileScopes(env, now) {
  try { await env.DB.prepare('DELETE FROM bridge_file_scopes WHERE created_at <= ?').bind(now - FILE_SCOPE_RETAIN_MS).run(); } catch { /* not migrated yet */ }
}
