// The owner's log of what the gateway did: wakes sent or held, scheduled scans, Capy refusals and pauses, sign-ins and
// revokes, owner decisions on uncertain writes, health changes, and activity (thread messages and issue comments a
// profile sends). /owner/logs reads it. Every value is a fixed label, a profile id, a number or a short phrase this
// Worker composes; never a token, key, code, address, email, message text or anything a caller wrote. A failed write is
// ignored, and a database without migrations/0007 simply keeps no log. Records are kept for fourteen days and at most
// LOG_MAX_ROWS of them. Every PRUNE_EVERY-th write prunes the log, so it stays bounded without the cron trigger; the
// scheduled run, when configured, prunes it too.
import { identityId } from './identities.mjs';

const LOG_RETAIN_MS = 14 * 86_400_000, LOG_MAX_ROWS = 20_000, PRUNE_EVERY = 100;
// Each kind and the outcomes it records. The page's filters offer exactly these.
export const LOG_KINDS = {
  wake: ['delivered', 'retrying', 'refused', 'failed', 'held', 'dropped'],
  scan: ['ok', 'catching up', 'stalled', 'incomplete', 'failed'],
  capy: ['error', 'paused'],
  signin: ['approved', 'refused', 'revoked'],
  write: ['resolved'],
  health: ['degraded', 'recovered'],
};
const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;
const label = value => typeof value === 'string' && LABEL.test(value) ? value : null;
// Activity rows use the same columns for their four fields: actor is identity_id, action is reason, destination is
// detail and outcome is status. Only the two success outcomes are optional; failures are always recorded. Destinations
// are Capy ids only, so no body, text, key or token can be stored through this path. The page reads these rows like any
// other gateway_log row; its own kind labels and filters can take the names from here without changing LOG_KINDS.
export const ACTIVITY_LOG = Object.freeze({
  kind: 'activity',
  actions: Object.freeze({ message_send: 'sent', issue_comment: 'commented' }),
  failures: Object.freeze(['failed', 'refused', 'uncertain']),
});
const ACTIVITY_SUCCESS = ACTIVITY_LOG.actions, ACTIVITY_FAILURES = new Set(ACTIVITY_LOG.failures);
const DESTINATION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
// One owner-wide setting row. Profile ids start with a lowercase letter, so _owner can never name a profile.
const OWNER_SCOPE = '_owner', ACTIVITY_SETTING = 'activity_log';

// kind and status must be one of LOG_KINDS; anything else is not recorded. identity defaults to env's profile.
// Activity is refused here so that only logActivity (with its setting, labels and failure rule) can write it.
export async function logEvent(env, { kind, status, reason = null, detail = null, identity = identityId(env), at = Date.now() }) {
  if (kind === 'activity' || !Object.hasOwn(LOG_KINDS, kind) || !LOG_KINDS[kind].includes(status)) return;
  return insert(env, [at, kind, status, label(identity), label(reason), typeof detail === 'string' ? detail.slice(0, 160) : null]);
}

async function insert(env, values, optional = false) {
  try {
    const guard = optional ? " WHERE NOT EXISTS (SELECT 1 FROM state WHERE identity_id = ? AND key = ? AND value = 'off')" : '';
    const row = await env.DB.prepare('INSERT INTO gateway_log (at, kind, status, identity_id, reason, detail) SELECT ?, ?, ?, ?, ?, ?' + guard + ' RETURNING id')
      .bind(...values, ...(optional ? [OWNER_SCOPE, ACTIVITY_SETTING] : [])).first();
    if (row && row.id % PRUNE_EVERY === 0) await pruneLog(env, Date.now());
  } catch { /* not migrated yet, or the database refused: the action itself already happened */ }
}

// Activity logging is on unless the owner switched it off; an unreadable setting keeps the default.
export async function activityLogEnabled(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM state WHERE identity_id = ? AND key = ?').bind(OWNER_SCOPE, ACTIVITY_SETTING).first();
    return row?.value !== 'off';
  } catch { return true; }
}

// Only an owner form may call this, after its Access and origin checks. A database failure is thrown so the page can say so.
export async function setActivityLogEnabled(env, enabled) {
  if (typeof enabled !== 'boolean') throw new TypeError('activity log setting must be true or false');
  await env.DB.prepare('INSERT INTO state (identity_id, key, value) VALUES (?, ?, ?) ON CONFLICT(identity_id, key) DO UPDATE SET value = excluded.value')
    .bind(OWNER_SCOPE, ACTIVITY_SETTING, enabled ? 'on' : 'off').run();
  return enabled;
}

// Records one completed thread message or issue comment: actor (identity), action, destination and outcome. Unknown
// actions or outcomes, mismatched pairs, unsafe destinations and invalid actors are dropped. Optional successes need
// the owner's setting on; failures are recorded either way. Extra properties (a body, text or token) are never read.
export async function logActivity(env, { action, destination, outcome, identity = identityId(env), at = Date.now() } = {}) {
  const success = Object.hasOwn(ACTIVITY_SUCCESS, action) ? ACTIVITY_SUCCESS[action] : null;
  if (!success || typeof destination !== 'string' || !DESTINATION.test(destination)) return;
  const optional = outcome === success, essential = ACTIVITY_FAILURES.has(outcome);
  if (!optional && !essential) return;
  const actor = label(identity);
  if (actor) return insert(env, [at, 'activity', outcome, actor, action, destination], optional);
}

export async function pruneLog(env, now) {
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM gateway_log WHERE at <= ?').bind(now - LOG_RETAIN_MS),
      // Two indexed endpoints bound the row count. Only walk the newest rows if overflow
      // is possible. Gaps from expiry still need the exact cutoff, never max(id) - limit.
      env.DB.prepare(`DELETE FROM gateway_log WHERE id <= CASE
        WHEN (SELECT max(id) FROM gateway_log) - (SELECT min(id) FROM gateway_log) >= ?
        THEN (SELECT id FROM gateway_log ORDER BY id DESC LIMIT 1 OFFSET ?) END`).bind(LOG_MAX_ROWS, LOG_MAX_ROWS),
    ]);
  } catch { /* not migrated yet */ }
}
