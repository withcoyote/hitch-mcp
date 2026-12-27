import { missingSignals, validResourceId as valid } from './attention.mjs';
import { CapyError } from './capy.mjs';
import { fixed, observedTime } from './read-observation.mjs';

export const directoryLabel = value => typeof value === 'string' ? value.slice(0, 160) : null;
const unique = rows => new Set(rows.map(row => row.id)).size === rows.length;

export async function batches(rows, fn) {
  const results = [];
  for (let i = 0; i < rows.length; i += 3) results.push(...await Promise.all(rows.slice(i, i + 3).map(fn)));
  return results;
}

async function projectThreads(project, read, deadline) {
  const rows = [], seen = new Set();
  let cursor;
  for (let page = 0; page < 4; page++) {
    if (Date.now() >= deadline - 3500) return { rows, reason: 'time_budget' };
    let result;
    try { result = await read('/threads', { projectId: project.id, limit: 50, cursor }); }
    catch (error) {
      if (!(error instanceof CapyError) || ![403,404].includes(error.status)) throw error;
      return { rows, reason: 'project_unavailable' };
    }
    if (!Array.isArray(result?.items) || result.items.length > 50 ||
        result.items.some(row => !valid(row?.id) || row.projectId !== project.id ||
          (row.captain != null && !valid(row.captain.jamId)))) return { rows: [], reason: 'unverified_project' };
    for (const row of result.items) {
      const { id, projectId, status, needsYou, owed, archived, ask, captain } = row;
      rows.push({ id, projectId, status, needsYou, owed, archived, title: directoryLabel(row.title),
        issueKey: valid(row.linearIssue?.key) ? row.linearIssue.key : null,
        createdAt: observedTime(row.createdAt), lastActivityAt: observedTime(row.lastActivityAt),
        captain: captain ? { jamId: captain.jamId } : null,
        ask: ask ? { kind: ask.kind, requestKind: ask.requestKind,
          text: typeof ask.text === 'string' ? ask.text.slice(0, 320) : null } : null });
    }
    if (!unique(rows)) return { rows: [], reason: 'duplicate_thread' };
    cursor = result.cursor;
    if (cursor === null) return { rows };
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || /[\r\n]/.test(cursor) ||
        seen.has(cursor)) return { rows, reason: 'invalid_pagination' };
    seen.add(cursor);
  }
  return { rows, reason: 'page_budget', nextCursor: cursor };
}

// Capy also has direct threads with no Captain. Read each visible project and
// use the Captain counts as an independent check on the roster.
export async function directory(projectId, read, deadline, filter) {
  const [list, page] = await Promise.all([read('/projects'), read('/captains', { limit: 50 })]);
  if (!Array.isArray(list?.items) || list.items.some(p => !valid(p?.id)) || !unique(list.items) ||
      !Array.isArray(page?.items) || page.items.some(c => !valid(c?.id) || (c.projectId !== null && !valid(c.projectId))) || !unique(page.items))
    fixed('unverifiable_answer');
  const allowed = (rows, id) => filter(rows, id).filter(row => !projectId || projectId === id(row));
  const all = allowed(list.items, p => p.id);
  if (projectId && !all.length) fixed('project_not_permitted');
  const projects = all.slice(0, 24), captains = allowed(page.items, c => c.projectId);
  const unresolved = [], threads = new Map();
  if (list.cursor != null || projects.length < all.length) unresolved.push({ reason: 'project_budget' });
  if (page.cursor !== null) unresolved.push({ reason: 'captain_page_incomplete' });
  const results = await batches(projects, p => projectThreads(p, read, deadline));
  const summaries = projects.map(({ id, name }, i) => {
    const { rows, reason, nextCursor } = results[i];
    const gap = details => unresolved.push({ projectId: id, ...details });
    if (reason) gap({ reason, nextCursor });
    const active = rows.filter(row => !row.archived && row.status !== 'archived');
    if (active.some(missingSignals)) gap({ reason: 'missing_flags' });
    if (active.some(row => !observedTime(row.lastActivityAt))) gap({ reason: 'missing_activity_time' });
    for (const row of active) {
      if (threads.has(row.id)) gap({ reason: 'thread_moved' });
      else threads.set(row.id, row);
    }
    return { projectId: id, name: directoryLabel(name), active: active.length, changed: 0, toReview: 0 };
  });
  const parents = new Map(captains.map(c => [c.id, c]));
  const rosters = new Map();
  for (const row of threads.values()) {
    if (!row.captain) continue;
    const id = row.captain.jamId;
    if (!parents.has(id) || parents.get(id).projectId !== row.projectId) {
      unresolved.push({ projectId: row.projectId, reason: 'unverified_captain' });
      threads.delete(row.id);
      continue;
    }
    if (!rosters.has(id)) rosters.set(id, []);
    rosters.get(id).push(row);
  }
  for (const captain of captains) {
    const row = threads.get(captain.id), crew = rosters.get(captain.id) ?? [];
    if (!row || row.projectId !== captain.projectId || missingSignals(captain) ||
        captain.crewCount !== crew.length || captain.crewNeedsYou !== crew.filter(x => x.needsYou).length ||
        row.needsYou !== captain.needsYou || row.owed !== captain.owed || !!row.ask !== !!captain.ask) {
      unresolved.push({ captainId: captain.id, reason: 'roster_changed_or_incomplete' });
    }
    if (!row && !captain.archived && captain.status !== 'archived') threads.set(captain.id, captain);
  }
  return { parents, threads: [...threads.values()], summaries, unresolved };
}
