import { attentionEntry, attentionInbox, missingSignals, validResourceId as valid } from './attention.mjs';
import { CapyError } from './capy.mjs';
import { filterProjectRows, projectAllowed } from './identities.mjs';
import { fixed, observe, observedTime } from './read-observation.mjs';
import { loadPosition, positionKey, savePosition } from './read-positions.mjs';
import { failure } from './results.mjs';
import { firstToolGroup, latestForReview } from './thread-reads.mjs';
import { usageTools } from './usage.mjs';

const DAY = 86400000, OVERLAP = 5 * 60000, QUIET = 30 * 60000;
const iso = ms => new Date(ms).toISOString();
const label = value => typeof value === 'string' ? value.slice(0, 160) : null;
const unique = rows => new Set(rows.map(row => row.id)).size === rows.length;
const newest = (a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);

async function windowFor(env, { since, projectId }, grant) {
  const through = Date.now();
  const key = await positionKey(env, grant, 'catch_up', projectId ?? '*');
  const saved = since === undefined ? await loadPosition(env.DB, key, through) : null;
  const previous = observedTime(saved?.value);
  let start = through - 7 * DAY, basis = 'first_week';
  if (since !== undefined) {
    const normalized = observedTime(since);
    if (!normalized || !since.endsWith('Z') || normalized.slice(0, 19) !== since.slice(0, 19)) fixed('invalid_arguments');
    start = Date.parse(normalized);
    if (start >= through || start < through - 31 * DAY) fixed('invalid_arguments');
    basis = 'explicit';
  } else if (previous && Date.parse(previous) <= through) {
    start = Math.max(through - 31 * DAY, Date.parse(previous) - OVERLAP);
    basis = 'last_complete_check';
  }
  return { key, available: saved?.available !== false, start, through,
    range: { basis, since: iso(start), through: iso(through), previousCheck: previous,
      overlapMinutes: basis === 'last_complete_check' ? OVERLAP / 60000 : 0 } };
}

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
      rows.push({ id, projectId, status, needsYou, owed, archived, title: label(row.title),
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
    return { projectId: id, name: label(name), active: active.length, changed: 0, toReview: 0 };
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

function collect({ parents, threads, summaries, unresolved }, { start, through }) {
  const items = [], review = [], silent = [];
  let changed = 0, waiting = 0, working = 0;
  const projects = new Map(summaries.map(p => [p.projectId, p]));
  for (const row of threads.sort(newest)) {
    const parent = parents.get(row.id), project = projects.get(row.projectId);
    const ref = { threadId: row.id, projectId: row.projectId, title: label(parent?.name ?? row.title),
      lastActivityAt: observedTime(row.lastActivityAt), status: row.status };
    const at = Date.parse(ref.lastActivityAt), active = at >= start && at <= through;
    if (active) {
      changed++;
      if (project) project.changed++;
    }
    // A question predating the check still needs an answer. Read receipts
    // and idle status alone do not establish either a request or success.
    const item = attentionEntry(parent ? { ...row, name: parent.name } : row, row.captain?.jamId);
    if (item) {
      if (!parent && !row.captain) Object.assign(item, { kind: 'thread', captainId: null, title: ref.title });
      items.push({ ...item, lastActivityAt: ref.lastActivityAt });
    } else if (row.status === 'working') {
      working++;
      if (through - at >= QUIET) silent.push(ref);
    } else if (row.status === 'waiting') waiting++;
    else if (active && row.status === 'idle') {
      review.push({ ...ref, taskOutcome: 'not_verified' });
      if (project) project.toReview++;
    }
  }
  if (items.length > 100 || silent.length > 40) unresolved.push({ reason: 'item_budget' });
  return { items: items.slice(0, 100), changed, working, waiting, silent: silent.slice(0, 40), review };
}

async function spending(env, grant, { start, through }, projectId) {
  if (projectId) return { signal: 'project_filter', billedUsd: null };
  const overview = usageTools(env).find(tool => tool.name === 'capy_usage_overview');
  if (!overview) return { signal: 'not_enabled', billedUsd: null };
  const amount = async (from, to) => {
    const r = (await overview.run(env, { from: iso(from), to: iso(to) }, grant)).structuredContent;
    return r.coverage?.complete ? r : null;
  };
  const [current, prior] = await Promise.all([amount(start, through), amount(start - (through - start), start)]);
  const billedUsd = current?.totals?.dollars.billedDollars ?? null;
  const previousBilledUsd = prior?.totals?.dollars.billedDollars ?? null;
  let signal = 'no_spike';
  if (billedUsd === null || previousBilledUsd === null) signal = 'unavailable';
  else if (billedUsd > 0 && previousBilledUsd === 0) signal = 'new_billed_usage';
  else if (billedUsd > 0 && billedUsd >= 2 * previousBilledUsd) signal = 'billed_usage_doubled';
  return { signal, billedUsd, previousBilledUsd, coverage: current?.scope.mode ?? null,
    previousFrom: iso(start - (through - start)), recentDataMayChange: true };
}

const medianOfThree = samples => [...samples].sort((a,b) => a-b)[1];

async function performanceSample(env, rows, read, access, start) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.createdAt) continue;
    if (!groups.has(row.projectId)) groups.set(row.projectId, []);
    groups.get(row.projectId).push(row);
  }
  const group = [...groups.values()].find(list => list.length >= 6 && Date.parse(list[0].createdAt) >= start);
  if (!group) return { signal: 'insufficient_data', sampled: 0 };
  const projectId = group[0].projectId;
  const candidates = group.slice(0, 12), samples = [];
  let examined = 0;
  while (samples.length < 6 && examined < candidates.length && Date.now() < access.deadline - 4000) {
    const batch = candidates.slice(examined, examined + Math.min(3, 6 - samples.length));
    const times = await Promise.all(batch.map(async row => {
      if (access.firstDurations.has(row.id)) return access.firstDurations.get(row.id);
      const result = await firstToolGroup(env, { projectId, threadId: row.id }, read, access);
      return result.durationMs;
    }));
    samples.push(...times.filter(Number.isFinite));
    examined += batch.length;
  }
  const sampled = samples.length;
  if (sampled !== 6) return { signal: 'insufficient_data', projectId, sampled, examined };
  const recentMedianMs = medianOfThree(samples.slice(0,3)), previousMedianMs = medianOfThree(samples.slice(3));
  const slower = recentMedianMs >= 2 * previousMedianMs && recentMedianMs - previousMedianMs >= 10000;
  return { signal: slower ? 'slower_sample' : 'no_slowdown_detected', projectId, sampled, examined, recentMedianMs, previousMedianMs,
    metric: 'first_timed_shell_or_file_read_group_on_first_page', scope: 'three_newest_timed_vs_three_prior_in_one_project' };
}

async function evidence(env, review, rows, read, access, window) {
  // Standing Captain conversations remain in the decision and activity lists.
  // Sample the most recently started work to avoid replaying months of history.
  rows.sort((a,b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  const candidates = new Set(review.map(row => row.threadId));
  const recent = rows.filter(row => candidates.has(row.id)).slice(0, 3);
  const replies = await batches(recent, async ({ projectId, id: threadId }) => {
    const ref = { projectId, threadId, taskOutcome: 'not_verified' };
    if (Date.now() >= access.deadline - 4000) return { ...ref, state: 'incomplete' };
    const r = await latestForReview(env, { projectId, threadId }, read, access);
    if (r.state !== 'complete') return { ...ref, state: r.state, nextCursor: r.nextCursor };
    const row = r.items[0], at = Date.parse(row?.createdAt);
    if (!(at >= window.start && at <= window.through)) return { ...ref, state: 'no_reply_in_window' };
    return { ...ref, state: 'committed_reply', messageId: row.id, createdAt: row.createdAt,
      text: row.text.slice(0, 400), truncated: row.truncated || row.text.length > 400 };
  });
  const performance = await performanceSample(env, rows, read, access, window.start);
  return { replies, performance, sampled: true, replyScope: 'three_newest_started_idle_work_threads_with_activity' };
}

async function readActivity(env, args, read, access, window) {
  const data = await directory(args.projectId, read, access.deadline, (rows, id) => filterProjectRows(env, rows, id));
  const activity = collect(data, window);
  const sample = args.includeEvidence
    ? await evidence(env, activity.review, data.threads.filter(row => !data.parents.has(row.id)), read,
      { ...access, firstDurations: new Map() }, window)
    : null;
  return { data, ...activity, sample };
}

async function catchUp(env, args, read, access) {
  const { projectId } = args;
  if (projectId && !projectAllowed(env, projectId)) fixed('project_not_permitted');
  const window = await windowFor(env, args, access.grant);
  const [report, costs] = await Promise.all([readActivity(env, args, read, access, window),
    spending(env, access.grant, window, projectId)]);
  const { data, sample, items, review, ...activity } = report;
  const { summaries, parents, threads, unresolved } = data;
  if (!window.available) unresolved.push({ reason: 'checkpoint_unavailable' });
  if (costs.signal === 'unavailable') unresolved.push({ reason: 'usage_unavailable' });
  if (sample?.replies.some(r => !['committed_reply','no_reply_in_window'].includes(r.state))) {
    unresolved.push({ reason: 'reply_incomplete' });
  }
  let checkpoint = args.since ? 'manual_replay' : 'not_advanced';
  if (!args.since && !unresolved.length) {
    await access.live();
    const saved = await savePosition(env.DB, window.key, window.range.through, window.through, 31 * DAY);
    if (saved) checkpoint = 'saved';
    else unresolved.push({ reason: 'checkpoint_unavailable' });
  }
  const visibleReviews = review.slice(0, projectId ? 50 : 12);
  return { coverage: 'project_threads', projectsChecked: summaries.length, captainsChecked: parents.size,
    crewListsRead: 0, threadsChecked: threads.length, items, nextCursor: null, unresolved, complete: !unresolved.length,
    catchUp: { window: window.range, checkpoint, ...activity, quietMinutes: QUIET / 60000, projects: summaries,
      review: visibleReviews, reviewCount: review.length, reviewOmitted: review.length - visibleReviews.length,
      evidence: sample, spending: costs } };
}

const runReport = observe(catchUp, 25000);
export const catchUpInbox = {
  ...attentionInbox,
  description: 'What needs me? Set includeAllCrews and includeEvidence true without a limit to check current requests, failures, quiet work, activity since the last complete check, a sample of committed replies and shell or file read timings, and billed usage. The first check covers seven days. Use since to replay without moving the checkpoint. Check unresolved, reviewOmitted and each project. Idle does not prove success. Without includeAllCrews, check Captain flags. No Capy changes.',
  inputSchema: { ...attentionInbox.inputSchema, properties: { ...attentionInbox.inputSchema.properties,
    since: { type: 'string', minLength: 20, maxLength: 24, description: 'Replay from a UTC timestamp ending in Z within the last 31 days.' },
    includeEvidence: { type: 'boolean', description: 'Read a small transcript sample for replies and first shell group timing.' }
  } },
  run(env, args, grant, context) {
    if (args.includeAllCrews && !args.captainId && !args.cursor && !args.limit) return runReport(env, args, grant, context);
    if (args.since !== undefined || args.includeEvidence !== undefined) return failure('invalid_arguments');
    return attentionInbox.run(env, args, grant, context);
  }
};
