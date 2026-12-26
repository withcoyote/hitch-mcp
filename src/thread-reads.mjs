import { CapyError } from './capy.mjs';
import { canonical, sha256hex } from './crypto.mjs';
import { identityId, projectAllowed } from './identities.mjs';
import { eventId as EVENT, fixed, observationHints, observe, observedTime, resourceId as ID } from './read-observation.mjs';

export const eventPosition = value => typeof value === 'string' && EVENT.test(value);
export const threadFields = {
  threadId: { type: 'string', pattern: ID.source },
  projectId: { type: 'string', pattern: ID.source },
  after: { type: 'string', pattern: EVENT.source, description: 'An actual Capy event cursor returned for this thread.' },
};

// The transcript and stream omit the project. Resolve it at both ends, including for unrestricted profiles.
export function observeThread(fn) {
  return observe(async (env, args, read, access) => {
    const { threadId, projectId } = args;
    if (projectId && !projectAllowed(env, projectId)) fixed('project_not_permitted');
    const path = '/threads/' + threadId;
    const thread = await read(path);
    if (thread?.id !== threadId || !projectAllowed(env, thread.projectId) || (projectId && projectId !== thread.projectId))
      fixed('project_not_permitted');
    const result = await fn(env, args, read, { ...access, path, thread });
    const final = await read(path);
    if (final?.id !== threadId || final.projectId !== thread.projectId || !projectAllowed(env, final.projectId)) fixed('project_not_permitted');
    return { threadId, projectId: thread.projectId, ...result };
  }, 25000);
}

// A warm Worker remembers only the incoming cursor of the oldest page needed for the next read.
// A cold Worker walks the history again. No transcript, grant ID or API key goes into this map.
const bookmarks = new Map(), MAX_KEYS = 256, TTL = 10 * 60_000;
function remember(key, after) {
  bookmarks.delete(key);
  if (!after) return;
  if (bookmarks.size >= MAX_KEYS) bookmarks.delete(bookmarks.keys().next().value);
  bookmarks.set(key, { after, expires: Date.now() + TTL });
}

const SOURCES = new Set(['user', 'assistant', 'tool']);
function checkMessage(row) {
  if (typeof row?.id !== 'string' || !row.id || row.id.length > 256 || !SOURCES.has(row.source) ||
      typeof row.text !== 'string') fixed('unverifiable_answer');
  return row;
}

export function messageSummary(row, size) {
  return summarize(checkMessage(row), size);
}

function summarize(row, size) {
  const createdAt = observedTime(row.createdAt);
  return { id: row.id, source: row.source, createdAt, text: row.text.slice(0, size), truncated: row.text.length > size };
}

async function recent(env, args, read, { grant, thread, path, deadline }) {
  const { mode = 'latest_reply', maxPages = 16, refresh = false } = args;
  if ((mode === 'latest_reply' && args.limit !== undefined) || (refresh && args.after)) fixed('invalid_arguments');
  const limit = mode === 'latest_reply' ? 1 : args.limit ?? 10;
  const key = await sha256hex(canonical([grant, identityId(env), env.CAPY_API_KEY, env.ACTOR_ID, env.CAPY_PROJECT_IDS,
    thread.projectId, thread.id, mode, limit]));
  const saved = bookmarks.get(key);
  if (refresh || saved?.expires <= Date.now()) bookmarks.delete(key);
  const bookmarkUsed = !refresh && !args.after && saved?.expires > Date.now();
  const start = args.after ?? (bookmarkUsed ? saved.after : null);
  const seen = new Set(), window = [];
  let pagesRead = 0, after = start, before = null, backward = false;
  const response = (state, nextCursor = null, items = []) => ({ state, mode, pagesRead, bookmarkUsed, items, nextCursor });
  const stale = () => { bookmarks.delete(key); return response('refresh_required'); };

  while (pagesRead < maxPages && Date.now() < deadline - 2500) {
    const position = backward ? before : after;
    const step = (backward ? 'before:' : 'after:') + position;
    if (seen.has(step)) return response('unsettled');
    seen.add(step);
    let page;
    try {
      page = await read(path + '/messages', { limit: 50, ...(backward ? { before } : { after }) });
    } catch (e) {
      if (e instanceof CapyError && position && [400,422].includes(e.status)) return stale();
      throw e;
    }
    pagesRead++;
    if (!Array.isArray(page?.items) || !(page.cursor === null || eventPosition(page.cursor)) ||
        !(page.beforeCursor === null || eventPosition(page.beforeCursor))) fixed('unverifiable_answer');
    if (backward && page.beforeCursor && seen.has('before:' + page.beforeCursor)) return response('unsettled');
    if (pagesRead === 1 || backward) before = page.beforeCursor;
    // Groups can exceed the nominal page size. Keep only the requested tail, in Capy's order.
    const rows = [];
    for (let i = page.items.length - 1; i >= 0; i--) {
      const item = checkMessage(page.items[i]);
      if (rows.length >= limit) continue;
      if (mode === 'latest_reply' && (item.source !== 'assistant' || !item.text.trim())) continue;
      rows.push({ row: summarize(item, mode === 'latest_reply' ? 8000 : 1600), after });
    }
    rows.reverse();
    if (backward) window.unshift(...rows);
    else window.push(...rows);
    if (window.length > limit) window.splice(0, window.length - limit);
    if (!backward && page.cursor !== null) {
      if (seen.has('after:' + page.cursor)) return response('unsettled');
      after = page.cursor;
      continue;
    }
    if (window.length < limit && start) {
      if (before) { backward = true; continue; }
      if (!backward) return stale();
    }
    // A supplied position and a backward cursor are not forward bookmarks.
    const anchor = window[0]?.after;
    remember(key, backward || anchor === args.after ? null : anchor);
    // A continuation can reopen the final page on a different Worker. It can
    // replay rows. It is never inferred from the id of a rendered message.
    return { ...response('complete', null, window.map(entry => entry.row)), lastPageAfter: after };
  }
  return response('incomplete', backward ? null : after);
}

export const recentMessages = {
  name: 'bridge_recent_messages', annotations: observationHints,
  description: 'Read the latest nonblank assistant reply or mode recent for the last 1–50 transcript records (default 10). Only complete is current. Continue incomplete with nextCursor as after when present, pause on unsettled, or use refresh to start over. lastPageAfter replays the final page for a stream. Text may be truncated. A reply does not prove completion.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['threadId'], properties: {
    ...threadFields, mode: { type: 'string', enum: ['latest_reply','recent'] },
    limit: { type: 'integer', minimum: 1, maximum: 50 }, maxPages: { type: 'integer', minimum: 1, maximum: 16 },
    refresh: { type: 'boolean' },
  } },
  run: observeThread(recent),
};
