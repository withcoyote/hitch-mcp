// The owner's log of what the gateway did: wakes sent or held, scheduled scans, Capy refusals and pauses, sign-ins and
// revokes, owner decisions on uncertain writes and health changes. /owner/logs reads it. Every value is a fixed label,
// a profile id, a number or a short phrase this Worker composes; never a token, key, code, address, email, message text
// or anything a caller wrote. A failed write is ignored, and a database without migrations/0007 simply keeps no log.
// Records are kept for fourteen days and at most LOG_MAX_ROWS of them. Every PRUNE_EVERY-th write prunes the log, so it
// stays bounded without the cron trigger; the scheduled run, when configured, prunes it too.
import { identityId } from './identities.mjs';

const LOG_RETAIN_MS = 14 * 86_400_000, LOG_MAX_ROWS = 20_000, PRUNE_EVERY = 100;
// Each kind and the outcomes it records. The page's filters offer exactly these.
export const LOG_KINDS = {
  wake: ['delivered', 'retrying', 'refused', 'failed', 'held', 'dropped'],
  scan: ['ok', 'incomplete', 'failed'],
  capy: ['error', 'paused'],
  signin: ['approved', 'refused', 'revoked'],
  write: ['resolved'],
  health: ['degraded', 'recovered'],
};
const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;
const label = value => typeof value === 'string' && LABEL.test(value) ? value : null;

// kind and status must be one of LOG_KINDS; anything else is not recorded. identity defaults to env's profile.
export async function logEvent(env, { kind, status, reason = null, detail = null, identity = identityId(env), at = Date.now() }) {
  if (!Object.hasOwn(LOG_KINDS, kind) || !LOG_KINDS[kind].includes(status)) return;
  try {
    const row = await env.DB.prepare('INSERT INTO gateway_log (at, kind, status, identity_id, reason, detail) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(at, kind, status, label(identity), label(reason), typeof detail === 'string' ? detail.slice(0, 160) : null).first();
    if (row && row.id % PRUNE_EVERY === 0) await pruneLog(env, Date.now());
  } catch { /* not migrated yet, or the database refused: the action itself already happened */ }
}

export async function pruneLog(env, now) {
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM gateway_log WHERE at <= ?').bind(now - LOG_RETAIN_MS),
      env.DB.prepare('DELETE FROM gateway_log WHERE id <= (SELECT id FROM gateway_log ORDER BY id DESC LIMIT 1 OFFSET ?)').bind(LOG_MAX_ROWS),
    ]);
  } catch { /* not migrated yet */ }
}
