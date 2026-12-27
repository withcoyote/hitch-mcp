import { attentionEntry, attentionInbox } from './attention.mjs';
import { batches, directory, directoryLabel } from './thread-directory.mjs';
import { filterProjectRows, projectAllowed } from './identities.mjs';
import { fixed, observe, observedTime } from './read-observation.mjs';
import { loadPosition, positionKey, savePosition } from './read-positions.mjs';
import { failure } from './results.mjs';
import { firstToolGroup, latestForReview } from './thread-reads.mjs';
import { workerReport, workReport } from './report-reader.mjs';
import { reviewSignals } from './work-report.mjs';
import { usageTools } from './usage.mjs';

const DAY = 86400000, OVERLAP = 5 * 60000, QUIET = 30 * 60000;
const iso = ms => new Date(ms).toISOString();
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

function collect({ parents, threads, summaries, unresolved }, { start, through }) {
  const items = [], review = [], silent = [];
  let changed = 0, waiting = 0, working = 0;
  const projects = new Map(summaries.map(p => [p.projectId, p]));
  for (const row of threads.sort(newest)) {
    const parent = parents.get(row.id), project = projects.get(row.projectId);
    const ref = { threadId: row.id, projectId: row.projectId, title: directoryLabel(parent?.name ?? row.title),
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
  let followUps;
  if (args.includeReport) {
    const work = await workerReport(env, { projectId, to:window.range.through, limit:3, pages:2,
      publicGitHubRepos:args.publicGitHubRepos }, read, access, data);
    const actions = reviewSignals(work.delivery, work.overlap, work.costs);
    followUps = { window:work.window, coverage:work.coverage, actions:actions.slice(0,12), omitted:Math.max(0,actions.length-12) };
    if (work.coverage.gaps.some(g => ['page_limit','time_budget','page_budget'].includes(g.reason)) ||
        work.delivery.items.some(p => p.partial || (p.state === 'unverified' && p.reason !== 'github_not_checked')) ||
        (env.CAPY_USAGE_ENABLED === 'true' && work.costs.state !== 'reported')) unresolved.push({ reason:'review_incomplete' });
  }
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
      evidence: sample, spending: costs, ...(followUps && { followUps }) } };
}

const runReport = observe(catchUp, 25000);
export const catchUpInbox = {
  ...attentionInbox,
  description: 'What needs me? Set includeAllCrews and includeEvidence true without a limit to check current requests, failures, quiet work, activity since the last complete check, a sample of committed replies and shell or file read timings, and billed usage. Set includeReport for a separate weekly sample of blocked PRs, review order, overlapping work and cost increases. Only name publicGitHubRepos the user agrees to disclose to GitHub. The first check covers seven days. Use since to replay without moving the checkpoint. Check unresolved, reviewOmitted and each project. Idle does not prove success. Without includeAllCrews, check Captain flags. No Capy changes.',
  inputSchema: { ...attentionInbox.inputSchema, properties: { ...attentionInbox.inputSchema.properties,
    since: { type: 'string', minLength: 20, maxLength: 24, description: 'Replay from a UTC timestamp ending in Z within the last 31 days.' },
    includeReport: { type:'boolean', description:'Include a separate seven-day work sample. Requires work reports.' },
    publicGitHubRepos: workReport.inputSchema.properties.publicGitHubRepos,
    includeEvidence: { type: 'boolean', description: 'Read a small transcript sample for replies and first shell group timing.' }
  } },
  run(env, args, grant, context) {
    if (args.publicGitHubRepos && !args.includeReport) return failure('invalid_arguments');
    if (args.includeReport && env.CAPY_REPORTS_ENABLED !== 'true') return failure('reports_disabled');
    if (args.includeAllCrews && !args.captainId && !args.cursor && !args.limit) return runReport(env, args, grant, context);
    if (args.since !== undefined || args.includeEvidence !== undefined || args.includeReport !== undefined) return failure('invalid_arguments');
    return attentionInbox.run(env, args, grant, context);
  }
};
