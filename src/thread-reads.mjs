import { CapyError } from './capy.mjs';
import { projectAllowed } from './identities.mjs';
import { loadPosition, positionKey, savePosition } from './read-positions.mjs';
import { eventId as EVENT, fixed, observationHints, observe, observedTime, resourceId as ID, threadStates } from './read-observation.mjs';

export const eventPosition = value => typeof value === 'string' && EVENT.test(value);
export const threadFields = {
  threadId: { type: 'string', pattern: ID.source },
  projectId: { type: 'string', pattern: ID.source },
  after: { type: 'string', pattern: EVENT.source, description: 'An actual Capy event cursor returned for this thread.' },
};

// The transcript and stream omit the project. Resolve it at both ends, including for unrestricted profiles.
export async function readCheckedThread(args, read, allowed, fn) {
  const { threadId, projectId } = args;
  if (projectId && !allowed(projectId)) fixed('project_not_permitted');
  const path = '/threads/' + threadId;
  const thread = await read(path);
  if (thread?.id !== threadId || !allowed(thread.projectId) || (projectId && projectId !== thread.projectId))
    fixed('project_not_permitted');
  const result = await fn(path, thread);
  const final = await read(path);
  if (final?.id !== threadId || final.projectId !== thread.projectId || !allowed(final.projectId)) fixed('project_not_permitted');
  if (result.source === 'transcript') result.status = threadStates.has(final.status) ? final.status : null;
  return { threadId, projectId: thread.projectId, ...result };
}

async function checkedThread(env, args, read, access, fn) {
  const { save, ...result } = await readCheckedThread(args, read, id => projectAllowed(env, id),
    (path, thread) => fn(env, args, read, { ...access, path, thread }));
  if (save) result.positionStorage = await save(access.live);
  return result;
}

export function observeThread(fn) {
  return observe((env, args, read, access) => checkedThread(env, args, read, access, fn), 25000);
}

export function latestForReview(env, args, read, access) {
  return checkedThread(env, args, read, access, recent);
}

function firstToolDuration(page) {
  for (const row of page.items) {
    if (row.source !== 'tool' || !Array.isArray(row.calls)) continue;
    let durationMs = null;
    for (const call of row.calls) {
      if ((call?.tool === 'bash' || call?.tool === 'read') && Number.isFinite(call.durationMs) && call.durationMs >= 0) {
        durationMs = Math.max(durationMs ?? 0, call.durationMs);
      }
    }
    if (durationMs !== null) return durationMs;
  }
  return null;
}

export function firstToolGroup(env, args, read, access) {
  return checkedThread(env, args, read, access, async (_env, _args, get, { path }) =>
    ({ durationMs: firstToolDuration(await readMessagePage(get, path, {})) }));
}

// Installations without persistent positions can reuse a cursor on a warm Worker.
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

export async function readMessagePage(read, path, position) {
  const page = await read(path + '/messages', { limit: 50, ...position });
  if (!Array.isArray(page?.items) || !(page.cursor === null || eventPosition(page.cursor)) ||
      !(page.beforeCursor === null || eventPosition(page.beforeCursor))) fixed('unverifiable_answer');
  for (const row of page.items) checkMessage(row);
  return page;
}

export function messageSummary(row, size) {
  return summarize(checkMessage(row), size);
}

function summarize(row, size) {
  const createdAt = observedTime(row.createdAt);
  return { id: row.id, source: row.source, createdAt, text: row.text.slice(0, size), truncated: row.text.length > size };
}

async function recent(env, args, read, { grant, thread, path, deadline, firstDurations }) {
  const { mode = 'latest_reply', maxPages = 16, refresh = false } = args;
  if ((mode === 'latest_reply' && args.limit !== undefined) || (refresh && args.after)) fixed('invalid_arguments');
  const limit = mode === 'latest_reply' ? 1 : args.limit ?? 10;
  const started = Date.now();
  const key = await positionKey(env, grant, 'messages', thread.projectId, thread.id, mode, limit);
  const durable = env.CAPY_CATCH_UP_ENABLED === 'true';
  const lookup = !refresh && !args.after;
  const saved = durable && lookup ? await loadPosition(env.DB, key, started) : null;
  const local = durable ? null : bookmarks.get(key);
  const anchor = durable ? saved?.value : local?.expires > started ? local.after : null;
  const bookmarkUsed = lookup && eventPosition(anchor);
  const start = args.after ?? (bookmarkUsed ? anchor : null);
  const record = position => async live => {
    if (!durable) {
      await live();
      remember(key, position);
      return 'memory';
    }
    if (saved?.available === false) return 'unavailable';
    if (saved?.value === position) return 'd1';
    await live();
    const ok = await savePosition(env.DB, key, position, started, 7 * 86400000);
    return ok ? 'd1' : 'unavailable';
  };
  const seen = new Set(), window = [];
  let pagesRead = 0, after = start, before = null, backward = false;
  const response = (state, nextCursor = null, items = []) => ({ state, mode, pagesRead, bookmarkUsed, items, nextCursor });
  const stale = () => ({ ...response('refresh_required'), ...(!args.after && { save: record(null) }) });

  while (pagesRead < maxPages && Date.now() < deadline - 2500) {
    const position = backward ? before : after;
    const step = (backward ? 'before:' : 'after:') + position;
    if (seen.has(step)) return response('unsettled');
    seen.add(step);
    let page;
    try {
      page = await readMessagePage(read, path, backward ? { before } : { after });
    } catch (e) {
      if (e instanceof CapyError && position && [400,422].includes(e.status)) return stale();
      throw e;
    }
    pagesRead++;
    if (pagesRead === 1 && !start) firstDurations?.set(thread.id, firstToolDuration(page));
    if (backward && page.beforeCursor && seen.has('before:' + page.beforeCursor)) return response('unsettled');
    if (pagesRead === 1 || backward) before = page.beforeCursor;
    // Groups can exceed the nominal page size. Keep only the requested tail, in Capy's order.
    const rows = [];
    for (let i = page.items.length - 1; i >= 0 && rows.length < limit; i--) {
      const item = page.items[i];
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
    const next = backward ? null : window[0]?.after ?? null;
    // A continuation can reopen the final page on a different Worker. It can
    // replay rows. It is never inferred from the id of a rendered message.
    return { ...response('complete', null, window.map(entry => entry.row)), lastPageAfter: after,
      ...((!args.after || (next && next !== args.after)) && { save: record(next) }) };
  }
  // A real forward cursor can resume a long read. Never save a partial reply,
  // move the recap time or promote an arbitrary user-supplied starting point.
  const partial = response('incomplete', backward ? null : after);
  if (durable && !args.after && pagesRead && partial.nextCursor) partial.save = record(partial.nextCursor);
  return partial;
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
