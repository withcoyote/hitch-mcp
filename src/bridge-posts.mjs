// Capy's thread messages carry no author, so the bridge remembers the ids of the messages it posted itself and
// keeps them out of thread wakes and owner feedback. Any configured profile of this deployment counts as the bridge.
// Without this record (an install that has not applied migrations/0006) every message is treated as before: it wakes.
// A record is kept for thirty days. It only has to outlive the gap between a send and the first scan that reads the
// message, after which the scan's own seen list keeps it quiet; scans catch up in minutes, and the margin covers a
// paused or disabled profile, a stopped schedule or a long backlog. The opening message of threads.create is not
// recorded: Capy's answer to it does not give that message's id. Message ids are unique across threads, so a lookup
// needs no thread; the thread is kept for the record. A scan that reads a post between Capy accepting it and this
// record being written can still wake once; that window is one D1 write long.
import { identityId } from './identities.mjs';

export const POST_RETAIN_MS = 30 * 86_400_000;

export async function recordBridgePost(env, thread, message, now = Date.now()) {
  if (typeof thread !== 'string' || typeof message !== 'string' || !message) return;
  try {
    await env.DB.prepare('INSERT OR IGNORE INTO bridge_posts (thread, message_id, identity_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(thread, message, identityId(env), now).run();
  } catch { console.error(JSON.stringify({ event: 'bridge_post_unrecorded' })); }
}

export async function bridgePosts(env, ids) {
  if (!ids.length) return new Set();
  try {
    const { results } = await env.DB.prepare('SELECT message_id FROM bridge_posts WHERE message_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids)).all();
    return new Set(results.map(row => row.message_id));
  } catch { return new Set(); }
}

export async function pruneBridgePosts(env, now) {
  try { await env.DB.prepare('DELETE FROM bridge_posts WHERE created_at <= ?').bind(now - POST_RETAIN_MS).run(); } catch { /* not migrated yet */ }
}
