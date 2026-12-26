import { CapyError } from './capy.mjs';
import { filterProjectRows, projectAllowed } from './identities.mjs';
import { fixed, observationHints, observe, resourceId as ID, threadStates } from './read-observation.mjs';

const CURSOR = /^\d{1,15}:[^\r\n]+$/;
const QUESTIONS = new Set(['conversation', 'environment', 'mcp', 'credits', 'desktop', 'feedback', 'terminal']);
const count = v => Number.isSafeInteger(v) && v >= 0;
export const validResourceId = v => typeof v === 'string' && ID.test(v);
const CREWS = 8, ITEMS = 100;
export const missingSignals = row => typeof row.needsYou !== 'boolean' || typeof row.owed !== 'boolean' ||
  !threadStates.has(row.status) || (row.ask != null && !QUESTIONS.has(row.ask?.kind));

export function attentionEntry(row, parent) {
  const { id, projectId, status, needsYou, owed, ask } = row;
  if (!needsYou && !owed && !ask && status !== 'failed') return null;
  const title = parent ? row.title : row.name;
  // Do not echo device paths, environment prompts or arbitrary nested request fields.
  const question = ask?.kind === 'conversation' && (!ask.requestKind || ask.requestKind === 'conversation') && typeof ask.text === 'string' ? ask.text.slice(0, 320) : null;
  return { id, projectId, captainId: parent ?? id, kind: parent ? 'crew' : 'captain',
    title: typeof title === 'string' ? title.slice(0, 160) : null, status: threadStates.has(status) ? status : null,
    needsYou: typeof needsYou === 'boolean' ? needsYou : null, owed: typeof owed === 'boolean' ? owed : null,
    ask: ask ? { kind: QUESTIONS.has(ask.kind) ? ask.kind : 'unknown', text: question } : null };
}

async function roster(captain, read) {
  let items;
  try { items = (await read('/captains/' + captain.id + '/crew'))?.items; }
  catch (error) {
    if (error instanceof CapyError && [403, 404].includes(error.status)) return { rows: [], issue: 'roster_unavailable' };
    throw error;
  }
  if (!Array.isArray(items) || items.some(row => !validResourceId(row?.id) || row.projectId !== captain.projectId ||
      (row.captain && row.captain.jamId !== captain.id)) || new Set(items.map(row => row.id)).size !== items.length)
    return { rows: [], issue: 'unverified_roster' };
  const rows = items.filter(row => !row.archived && row.status !== 'archived');
  const mismatch = rows.some(missingSignals) || (count(captain.crewCount) && captain.crewCount !== rows.length) ||
    (count(captain.crewNeedsYou) && captain.crewNeedsYou !== rows.filter(row => row.needsYou).length);
  return { rows, issue: mismatch ? 'roster_changed_or_incomplete' : null };
}

async function inbox(env, { projectId, captainId, cursor, limit = 50, includeAllCrews }, read) {
  if (projectId && !projectAllowed(env, projectId)) fixed('project_not_permitted');
  if (captainId && cursor) fixed('invalid_arguments');
  const page = captainId ? { items: [await read('/captains/' + captainId)], cursor: null }
    : await read('/captains', { limit, cursor });
  if (!Array.isArray(page?.items) || page.items.length > limit ||
      page.items.some(row => !validResourceId(row?.id) || (row.projectId !== null && !validResourceId(row.projectId))) ||
      !(page.cursor === null || (typeof page.cursor === 'string' && page.cursor.length <= 2048 &&
        CURSOR.test(page.cursor) && page.cursor !== cursor))) fixed('unverifiable_answer');
  const captains = filterProjectRows(env, page.items, row => row?.projectId)
    .filter(row => !projectId || projectId === row.projectId);
  if (new Set(captains.map(row => row.id)).size !== captains.length ||
      (captainId && captains[0]?.id !== captainId)) fixed('unverifiable_answer');
  const all = Boolean(captainId || includeAllCrews), items = [], unresolved = [], selected = [];
  const flag = (captain, reason) => unresolved.push({ captainId: captain.id, reason });
  for (const captain of captains) {
    const item = attentionEntry(captain);
    if (item) items.push(item);
    if (missingSignals(captain) || !count(captain.crewNeedsYou)) flag(captain, 'missing_flags');
    if (all || captain.crewNeedsYou !== 0) selected.push(captain);
  }
  // Check flagged crews first. Limit both concurrent reads and total calls.
  if (all) selected.sort((a,b) => Number(b.crewNeedsYou > 0) - Number(a.crewNeedsYou > 0));
  for (const row of selected.slice(CREWS)) flag(row, 'crew_budget');
  const batch = selected.slice(0, CREWS);
  for (let start = 0; start < batch.length; start += 3) {
    const group = batch.slice(start, start + 3);
    const results = await Promise.all(group.map(row => roster(row, read)));
    results.forEach(({ rows, issue }, i) => {
      const captain = group[i];
      if (issue) flag(captain, issue);
      for (const row of rows) {
        const item = attentionEntry(row, captain.id);
        if (!item) continue;
        if (items.length === ITEMS) { flag(captain, 'item_budget'); break; }
        items.push(item);
      }
    });
  }
  return { coverage: all ? 'crew_rosters' : 'captain_flags', captainsChecked: captains.length, crewListsRead: batch.length,
    items, unresolved, nextCursor: page.cursor, complete: page.cursor === null && !unresolved.length };
}

export const attentionInbox = {
  name: 'bridge_attention_inbox', annotations: observationHints,
  description: 'Find Captain and crew questions, replies owed and failures. One Captain page, plus flagged or unknown crews by default. Use includeAllCrews to find unflagged failures, or captainId to inspect one roster. Check nextCursor and unresolved. No transcript reads or changes.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    projectId: { type: 'string', pattern: ID.source }, captainId: { type: 'string', pattern: ID.source },
    cursor: { type: 'string', maxLength: 2048, pattern: CURSOR.source }, limit: { type: 'integer', minimum: 1, maximum: 50 },
    includeAllCrews: { type: 'boolean' },
  } },
  run: observe(inbox),
};
