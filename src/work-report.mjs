// Every observation belongs to exactly one of two equal, half-open UTC windows.
const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString();
export function reportWindow(days, end) {
  return { days, previousFrom: iso(end - 2 * days * DAY), from: iso(end - days * DAY), to: iso(end) };
}

const empty = () => ({ timed: 0, untimed: 0, combinedMs: 0, slow: 0, slowMs: 0 });
const timing = () => ({ ...empty(), groupMs: 0, groups: 0, firstShellOrReadMs: null, tools: new Map() });
const validMs = ms => Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;
function measure(total, ms) {
  if (!validMs(ms)) { total.untimed++; return; }
  total.timed++;
  total.combinedMs += ms;
  if (ms > 10000) { total.slow++; total.slowMs += ms; }
}

function measureGroup(total, row) {
  let longest = null, shell = null;
  for (let i = 1; i < row.length; i += 2) {
    const tool = row[i], ms = row[i + 1];
    if (!total.tools.has(tool)) total.tools.set(tool, { tool, ...empty() });
    measure(total.tools.get(tool), ms);
    measure(total, ms);
    if (validMs(ms)) {
      longest = Math.max(longest ?? 0, ms);
      if (tool === 'bash' || tool === 'read') shell = Math.max(shell ?? 0, ms);
    }
  }
  if (longest !== null) { total.groupMs += longest; total.groups++; }
  total.firstShellOrReadMs ??= shell;
}

// Spell out both cases so the JSON Schema pattern accepts the same names as the CLI.
export const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const links = /https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9._-]+)\/pull\/([1-9]\d{0,9})(?=$|[\s),;:\]\/#?>`"']|[.!](?!\w))/gi;
export function pullReference(url) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d{0,9})$/i.exec(url);
  if (!m || !repositoryPattern.test(m[1])) return null;
  const repo = m[1].toLowerCase(), number = Number(m[2]);
  return { repo, number, url: 'https://github.com/' + repo + '/pull/' + number };
}

// Only retain the fields needed to re-bin a rolling window. Each row is a
// timestamp followed by tool/duration pairs or an array of canonical PR links.
// No message bodies, commands, arguments, output, titles or arbitrary URLs.
export function observations(rows, since) {
  const records = [];
  for (const row of rows) {
    if (row.source !== 'assistant' && row.source !== 'tool') continue;
    const at = Date.parse(row.createdAt);
    if (!Number.isFinite(at)) { records.push([null]); continue; }
    if (at < since) continue;
    if (row.source === 'tool') {
      const record = [at];
      const calls = Array.isArray(row.calls) && row.calls.length ? row.calls : [{ tool: row.tool }];
      for (const call of calls) {
        const tool = typeof call?.tool === 'string' && /^[\w.:-]{1,100}$/.test(call.tool) ? call.tool : 'unknown';
        record.push(tool, validMs(call?.durationMs) ? call.durationMs : null);
      }
      records.push(record);
    } else {
      const pulls = new Set();
      for (const [url] of row.text.matchAll(links)) {
        const ref = pullReference(url);
        if (ref) pulls.add(ref.url);
        if (pulls.size > 12) break;
      }
      if (pulls.size) records.push([at, [...pulls]]);
    }
  }
  return records;
}

export function summarizeRecords(threadId, records, window, priorPage) {
  const current = priorPage?.current ?? timing(), previous = priorPage?.previous ?? timing();
  const pulls = new Set(priorPage?.pulls);
  const start = Date.parse(window.from), end = Date.parse(window.to), prior = Date.parse(window.previousFrom);
  let unknownDate = priorPage?.unknownDate ?? 0, omittedLinks = priorPage?.omittedLinks ?? false;
  for (const row of records) {
    const at = row[0];
    if (at === null) { unknownDate++; continue; }
    if (at < prior || at >= end) continue;
    if (!Array.isArray(row[1])) measureGroup(at >= start ? current : previous, row);
    else if (at >= start) {
      for (const url of row[1]) {
        if (pulls.size === 12 && !pulls.has(url)) { omittedLinks = true; break; }
        pulls.add(url);
      }
    }
  }
  return { threadId, current, previous, pulls: [...pulls], unknownDate, omittedLinks };
}

export function sampleThread(threadId, rows, window, priorPage) {
  return summarizeRecords(threadId, observations(rows, Date.parse(window.previousFrom)), window, priorPage);
}

function add(total, row) {
  for (const k of ['timed','untimed','combinedMs','slow','slowMs']) total[k] += row[k];
  if (row.groupMs !== undefined) { total.groupMs += row.groupMs; total.groups += row.groups; }
}
const byTime = (a,b) => b.combinedMs - a.combinedMs;
const ref = t => ({ threadId: t.id, title: t.title, projectId: t.projectId });
function performanceOf(samples, index) {
  const total = { ...empty(), groupMs: 0, groups: 0 };
  const projects = new Map(), tools = new Map(), threads = [];
  let unknownDate = 0;
  for (const sample of samples) {
    const entry = sample.current, thread = index.get(sample.threadId);
    unknownDate += sample.unknownDate;
    if (!entry.timed && !entry.untimed) continue;
    const { tools: group, ...stats } = entry;
    add(total, stats);
    const id = thread.projectId;
    if (!projects.has(id)) projects.set(id, { projectId: id, ...empty(), groupMs: 0, groups: 0 });
    add(projects.get(id), stats);
    threads.push({ ...ref(thread), ...stats });
    for (const row of group.values()) {
      if (!tools.has(row.tool)) tools.set(row.tool, { tool: row.tool, ...empty() });
      add(tools.get(row.tool), row);
    }
  }
  const first = threads.map(t => t.firstShellOrReadMs).filter(validMs).sort((a,b) => a-b);
  const middle = Math.floor(first.length/2);
  const firstMedianMs = !first.length ? null : first.length % 2 ? first[middle] : (first[middle-1]+first[middle])/2;
  return { ...total, unknownDate, firstMedianMs, firstTimedThreads: first.length, firstOverMinute: first.filter(ms => ms > 60000).length,
    tools: [...tools.values()].sort(byTime).slice(0,25), omittedTools: Math.max(0,tools.size-25),
    threads: threads.sort(byTime).slice(0,25), omittedThreads: Math.max(0,threads.length-25), projects: [...projects.values()].sort(byTime),
    slowShare: total.combinedMs ? total.slowMs / total.combinedMs : null };
}

const usd = n => Math.round(n * 1e9) / 1e9;
function money(data, index) {
  const missing = { billedUsd: null, unattributedUsd: null, byId: new Map() };
  if (!data?.coverage?.complete || !Array.isArray(data.groups)) return { ...missing, state: data?.coverage?.reason ?? 'unavailable' };
  const byId = new Map();
  let total = 0, other = 0;
  for (const row of data.groups) {
    const id = row.dimensions.threadId, billed = row.dollars.billedDollars;
    if (!Number.isFinite(billed)) return { ...missing, state: 'missing_amount' };
    total += billed;
    if (id === 'private' || !index.has(id)) other += billed;
    else byId.set(id, (byId.get(id) ?? 0) + billed);
  }
  return { state: 'reported', billedUsd: usd(total), unattributedUsd: usd(other), byId };
}

function spending(current, previous, index, evidence) {
  const { byId, ...summary } = money(current, index), prior = money(previous, index);
  const threads = [], projects = new Map();
  if (summary.billedUsd !== null) for (const id of new Set([...byId.keys(), ...prior.byId.keys()])) {
    const t = index.get(id), billedUsd = usd(byId.get(id) ?? 0);
    const previousUsd = prior.billedUsd === null ? null : usd(prior.byId.get(id) ?? 0);
    threads.push({ ...ref(t), billedUsd, previousUsd, deltaUsd: previousUsd === null ? null : usd(billedUsd - previousUsd),
      evidence: [...(evidence.get(id) ?? [])], status: t.status });
    projects.set(t.projectId, usd((projects.get(t.projectId) ?? 0) + billedUsd));
  }
  // Find the largest increase before limiting the list of highest totals.
  const increase = threads.reduce((best,t) => t.deltaUsd >= 1 && t.billedUsd >= 2 * t.previousUsd &&
    (!best || t.deltaUsd > best.deltaUsd) ? t : best, null);
  const byCost = (a,b) => b.billedUsd - a.billedUsd;
  return { ...summary, matchedUsd:summary.billedUsd === null ? null : usd(summary.billedUsd - summary.unattributedUsd),
    previousUnattributedUsd:prior.unattributedUsd, previousUsd: prior.billedUsd, previousState: prior.state, recentDataMayChange: true,
    increase, threads: threads.sort(byCost).slice(0,25), omittedThreads: Math.max(0, threads.length - 25),
    projects: [...projects].map(([projectId, billedUsd]) => ({ projectId, billedUsd })).sort(byCost) };
}

function deliveries(samples, receipts, extraPulls, index) {
  const matches = new Map(extraPulls.map(url => [url, []]));
  for (const sample of samples) for (const url of sample.pulls) {
    if (!matches.has(url)) matches.set(url, []);
    matches.get(url).push(sample.threadId);
  }
  const items = [], evidence = new Map();
  for (const [url, threadIds] of matches) {
    const { files, ...receipt } = receipts.get(url) ?? { state: 'unverified', reason: 'github_not_checked' };
    for (const id of threadIds) {
      if (!evidence.has(id)) evidence.set(id, new Set());
      evidence.get(id).add(receipt.state);
    }
    if (items.length >= 40) continue;
    items.push({ ...pullReference(url), title: index.get(threadIds[0])?.title ?? null,
      threadIds: threadIds.slice(0,20), omittedThreads: Math.max(0, threadIds.length - 20), ...receipt });
  }
  const unlinked = samples.filter(s => !s.pulls.length).map(s => ref(index.get(s.threadId)));
  return { evidence, delivery: { items, omitted: matches.size - items.length, linkedThreads: evidence.size,
    unlinked: unlinked.slice(0,25), omittedUnlinked: Math.max(0,unlinked.length-25) } };
}

function overlaps(threads, delivery, receipts, window) {
  const groups = new Map(), items = [];
  const put = (reason, key, threadId, url) => {
    const label = JSON.stringify([reason,key]);
    if (!groups.has(label)) groups.set(label, { reason, key, ids: new Set(), urls: new Set() });
    const group = groups.get(label);
    if (threadId) group.ids.add(threadId);
    if (url) group.urls.add(url);
  };
  for (const t of threads) {
    if (t.status === 'failed' || t.archived || t.status === 'archived') continue;
    if (!['working','waiting'].includes(t.status) && !(t.lastActivityAt >= window.from && t.lastActivityAt < window.to)) continue;
    const title = t.title?.toLowerCase().trim().replace(/\s+/g,' ');
    if (title?.length >= 12) put('same_title', t.projectId + ' / ' + title, t.id);
    if (t.issueKey) put('same_issue', t.projectId + ' / ' + t.issueKey, t.id);
  }
  for (const pr of delivery.items) {
    if (['closed','merged','deployed','verified'].includes(pr.state)) continue;
    for (const id of pr.threadIds) put('same_pull', pr.url, id, pr.url);
    for (const file of receipts.get(pr.url)?.files ?? []) {
      const key = pr.repo + ' / ' + file;
      put('shared_file', key, null, pr.url);
      for (const id of pr.threadIds) put('shared_file', key, id, pr.url);
    }
  }
  // Adjacent pull requests often touch many of the same files.
  const chains = new Map();
  const chain = from => {
    if (chains.has(from)) return chains.get(from);
    const seen = new Set();
    for (let url = from; url && !seen.has(url); url = receipts.get(url)?.dependsOn) seen.add(url);
    chains.set(from, seen);
    return seen;
  };
  for (const { reason, key, ids, urls } of groups.values()) {
    if ((reason === 'shared_file' ? urls.size : ids.size) < 2) continue;
    if (reason === 'shared_file') {
      const refs = [...urls];
      // A stack naturally includes the files in its earlier changes.
      if (refs.every(a => refs.every(b => chain(a).has(b) || chain(b).has(a)))) continue;
    }
    items.push({ reason, key, threadIds: [...ids].slice(0,10), pullUrls: [...urls].slice(0,10), threadCount: ids.size });
  }
  items.sort((a,b) => Number(a.reason === 'same_title') - Number(b.reason === 'same_title'));
  return { candidates: items.length, items: items.slice(0,25), omitted: Math.max(0,items.length-25) };
}

// Keep the queue factual. Passing checks alone do not establish mergeability.
export function reviewSignals(delivery, overlap, costs) {
  const open = delivery.items.filter(p => p.state === 'open' || p.state === 'draft');
  const blocked = [], review = [], waiting = [];
  const dependents = new Map();
  for (const { dependsOn } of open) {
    if (dependsOn) dependents.set(dependsOn, (dependents.get(dependsOn) ?? 0) + 1);
  }
  for (const pr of open) {
    const {url,dependsOn} = pr;
    if (pr.conflict || pr.checks === 'failed') {
      blocked.push({kind:'fix_pull',url,checks:pr.checks,conflict:!!pr.conflict,draft:pr.state === 'draft'});
    } else if (dependsOn) waiting.push({kind:'wait_for_pull',url,dependsOn});
    else if (pr.state === 'open' && pr.checks === 'passed') {
      review.push({kind:'review_pull',url,unblocks:dependents.get(url) ?? 0});
    }
  }
  review.sort((a,b) => b.unblocks - a.unblocks || a.url.localeCompare(b.url,'en',{numeric:true}));
  const alerts = [];
  if (costs.increase) alerts.push({ kind:'check_increase', ...costs.increase });
  if (overlap.candidates) alerts.push({ kind:'compare_work', ...overlap.items[0] });
  return [...blocked, ...alerts, ...review, ...waiting];
}

function activity(threads, from, to, stats, billedUsd) {
  const created = threads.filter(t => t.createdAt >= from && t.createdAt < to);
  return { created: created.length, billedUsd, timed: stats.timed, groupMs: stats.timed ? stats.groupMs : null,
    slow: stats.timed ? stats.slow : null };
}

export function summarize({ window, threads, projects = [], samples = [], current, previous, charged = [], githubOnly = false,
  receipts = new Map(), extraPulls = [], gaps = [], eligible = threads.length, directoryComplete = true, selectedThread }) {
  const index = new Map([...threads, ...charged].map(t => [t.id,t]));
  const { delivery, evidence } = deliveries(samples, receipts, extraPulls, index);
  const costs = spending(current, previous, index, evidence);
  const performance = performanceOf(samples, index);
  const prior = { ...empty(), groupMs: 0, groups: 0 };
  for (const sample of samples) add(prior, sample.previous);
  const overlap = overlaps(threads, delivery, receipts, window);
  const recent = activity(threads, window.from, window.to, performance, costs.billedUsd);
  const before = activity(threads, window.previousFrom, window.from, prior, costs.previousUsd);
  const delta = Object.fromEntries(Object.keys(recent).map(k =>
    [k, recent[k] === null || before[k] === null ? null : usd(recent[k] - before[k])]));
  const incomplete = new Set(gaps.map(g => g.threadId));
  const completed = samples.filter(s => !incomplete.has(s.threadId)).length;
  const timingComparison = !directoryComplete ? 'incomplete_directory' : selectedThread ? 'selected_thread'
    : completed !== eligible ? 'partial_transcripts' : performance.unknownDate ? 'missing_dates'
    : !before.timed || !recent.timed ? 'missing_measurements' : 'available';
  if (timingComparison !== 'available') delta.timed = delta.groupMs = delta.slow = null;
  if (!directoryComplete) delta.created = null;
  const actions = [];
  for (const t of threads) {
    if (t.needsYou || t.owed || t.ask || t.status === 'failed') {
      actions.push({ kind: t.status === 'failed' ? 'inspect_failure' : 'answer_request', ...ref(t) });
    }
  }
  actions.push(...reviewSignals(delivery, overlap, costs));
  const slowest = [...performance.tools].sort((a,b) => b.slowMs - a.slowMs).find(t => t.slow);
  if (slowest) actions.push({ kind: 'inspect_slow_calls', tool: slowest.tool, slowMs: slowest.slowMs });
  const issues = [...gaps];
  if (eligible > samples.length) issues.push({ reason: 'sample_limit' });
  if (samples.some(s => s.omittedLinks) || delivery.omitted || delivery.items.some(i => i.omittedThreads)) issues.push({ reason: 'link_limit' });
  if (performance.unknownDate) issues.push({ reason: 'missing_dates' });
  if (!githubOnly && (costs.billedUsd === null || costs.previousUsd === null)) issues.push({ reason: 'usage_incomplete' });
  if (costs.unattributedUsd || costs.previousUnattributedUsd) issues.push({ reason: 'unattributed_charges' });
  if (delivery.items.some(p => p.state === 'unverified' || p.partial)) issues.push({ reason: 'github_incomplete' });
  const weekly = { current: recent, previous: before, delta, actions: actions.slice(0,12), omittedActions: Math.max(0,actions.length-12) };
  return { window, projects, githubOnly, coverage: { complete: issues.length === 0, threads: threads.length, eligible, sampled:samples.length, completed,
    ...(selectedThread && { selectedThread }), directoryComplete, timingComparison,
    projectsSampled:new Set(samples.map(s => index.get(s.threadId).projectId)).size,
    timedThreads:samples.filter(s => s.current.timed).length, previousTimedThreads:samples.filter(s => s.previous.timed).length,
    gaps: issues.slice(0,40), omittedGaps: Math.max(0,issues.length-40) }, weekly, delivery, costs, performance, overlap };
}
