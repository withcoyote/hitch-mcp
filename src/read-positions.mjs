import { canonical, sha256hex } from './crypto.mjs';
import { identityId } from './identities.mjs';

export function positionKey(env, grant, ...scope) {
  return sha256hex(canonical([grant, identityId(env), env.CAPY_API_KEY, env.ACTOR_ID,
    env.ACTOR_KIND, env.TARGET, env.CAPY_PROJECT_IDS, ...scope]));
}

// Read positions are optional hints. The caller must be able to replay a
// full window when storage fails or a grant is replaced.
export async function loadPosition(db, key, now) {
  try {
    const row = await db.prepare('SELECT position FROM hitch_read_positions WHERE key_hash = ? AND expires_at > ?')
      .bind(key, now).first();
    return { available: true, value: row?.position ?? null };
  } catch {
    return { available: false, value: null };
  }
}

export async function savePosition(db, key, value, started, ttl) {
  try {
    // A slower reader that started earlier cannot replace a newer position.
    const update = value === null
      ? db.prepare('DELETE FROM hitch_read_positions WHERE key_hash = ? AND written_at <= ?').bind(key, started)
      : db.prepare('INSERT INTO hitch_read_positions(key_hash, position, written_at, expires_at) VALUES(?, ?, ?, ?) ' +
          'ON CONFLICT(key_hash) DO UPDATE SET position = excluded.position, written_at = excluded.written_at, ' +
          'expires_at = excluded.expires_at WHERE excluded.written_at >= hitch_read_positions.written_at')
        .bind(key, value, started, started + ttl);
    await db.batch([update, db.prepare('DELETE FROM hitch_read_positions WHERE key_hash IN ' +
      '(SELECT key_hash FROM hitch_read_positions WHERE expires_at <= ? LIMIT 64)').bind(started)]);
    return true;
  } catch {
    return false;
  }
}
