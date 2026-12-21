import { actorMatches, configuredBridgeActors } from './identities.mjs';

// Automatic wake suppression is based on Capy's structured author identity and the
// server-owned bridge registry. Display names, message prefixes, client keys and
// thread senders are not proof that a user message came from this bridge.
// A configured profile's key acts as a member or a Capy service user; see actorMatches for how Capy reports each.
export const isBridgeActor = (env, actor) => configuredBridgeActors(env).some(a => actorMatches(a.kind, a.id, actor));

export function isBridgeAuthored(env, item) {
  const ids = [];
  let kind = 'user';
  if (item?.author != null) {
    if (!['user', 'service'].includes(item.author.kind) || typeof item.author.id !== 'string' || !item.author.id) return false;
    kind = item.author.kind;
    ids.push(item.author.id);
  }
  // Older message responses can expose a top-level user/author ID. Accept those
  // only on user messages; user metadata on a native assistant reply is not its author.
  if (!ids.length && item?.source !== 'user') return false;
  for (const field of ['authorId', 'userId']) {
    if (item[field] == null) continue;
    if (typeof item[field] !== 'string' || !item[field]) return false;
    ids.push(item[field]);
  }
  // Missing or contradictory provenance remains eligible feedback. In particular,
  // a forged display prefix must never hide a human or native Capy response.
  return ids.length > 0 && ids.every(id => id === ids[0])
    && isBridgeActor(env, { kind, id: ids[0] });
}
