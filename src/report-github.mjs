import { boundedText } from './crypto.mjs';
import { pullReference } from './work-report.mjs';

const commit = sha => typeof sha === 'string' && /^[a-f\d]{40}$/.test(sha);
const unavailable = reason => ({ state: 'unverified', reason });
const optional = async request => {
  try { return await request(); } catch { return null; }
};

// Anonymous requests are made only for repositories explicitly selected for this read.
export function publicGitHub(deadline, live) {
  return async path => {
    await live();
    const remaining = deadline - Date.now();
    if (remaining < 500) throw Error('time_budget');
    const res = await fetch('https://api.github.com/' + path, { method: 'GET', redirect: 'error',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Hitch-MCP' },
      signal: AbortSignal.timeout(Math.min(remaining, 6000)) });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error('github_unavailable');
    }
    return JSON.parse(await boundedText(res, 2_000_000));
  };
}

async function checks(get, sha) {
  const [runs, combined] = await Promise.all([
    optional(() => get('/commits/' + sha + '/check-runs?filter=latest&per_page=100')),
    optional(() => get('/commits/' + sha + '/status?per_page=100'))
  ]);
  if (!Array.isArray(runs?.check_runs) || runs.total_count !== runs.check_runs.length ||
      !runs.check_runs.every(run => run?.head_sha === sha) || combined?.sha !== sha ||
      !Array.isArray(combined.statuses) || combined.total_count !== combined.statuses.length) return 'unknown';
  const results = [...runs.check_runs.map(run => run.status === 'completed' ? run.conclusion : 'pending'),
    ...combined.statuses.map(row => row.state)];
  if (results.some(r => ['failure','error','cancelled','timed_out','action_required','startup_failure'].includes(r))) return 'failed';
  const active = results.filter(r => r !== 'skipped' && r !== 'neutral');
  if (!active.length) return 'none';
  return active.every(r => r === 'success') ? 'passed' : 'pending';
}

async function deployment(get, merge, verifyCheck) {
  const list = await get('/deployments?environment=production&per_page=1');
  if (!Array.isArray(list)) return null;
  const latest = list[0];
  if (!latest || latest.sha !== merge || latest.environment !== 'production' ||
      latest.production_environment === false || !Number.isSafeInteger(latest.id)) return { state: 'merged', production: 'no_matching_latest_deployment' };
  const statuses = await get('/deployments/' + latest.id + '/statuses?per_page=1');
  const status = statuses?.[0];
  if (!Array.isArray(statuses) || !status || status.state !== 'success' || !Number.isFinite(Date.parse(status.created_at))) {
    return { state: 'merged', production: 'success_unconfirmed', partial: true };
  }
  const result = { state: 'deployed', deploymentId: latest.id, deployedAt: status.created_at };
  if (!verifyCheck) return result;
  const runs = await optional(() => get('/commits/' + merge + '/check-runs?filter=latest&per_page=100'));
  if (!Array.isArray(runs?.check_runs) || runs.total_count !== runs.check_runs.length) return { ...result, partial: true };
  const matches = runs.check_runs.filter(run => run.head_sha === merge && run.app?.slug + '/' + run.name === verifyCheck);
  const check = matches[0];
  if (matches.length !== 1 || check.status !== 'completed' || check.conclusion !== 'success' ||
      !(Date.parse(check.started_at) >= Date.parse(status.created_at)) ||
      !(Date.parse(check.completed_at) >= Date.parse(check.started_at))) return { ...result, verification: 'not_confirmed' };
  return { ...result, state: 'verified', verifiedAt: check.completed_at, check: verifyCheck };
}

function matches(pr, ref) {
  return pr?.number === ref.number && pr.base?.repo?.full_name?.toLowerCase() === ref.repo &&
    pr.html_url?.toLowerCase() === ref.url && commit(pr.head?.sha) && ['open','closed'].includes(pr.state) &&
    typeof pr.merged === 'boolean' && typeof pr.draft === 'boolean';
}

async function inspect(ref, read, verifyCheck) {
  const get = suffix => read('repos/' + ref.repo + suffix);
  const path = '/pulls/' + ref.number;
  const pr = await get(path);
  if (!matches(pr, ref)) return unavailable('pull_mismatch');
  const head = pr.head.sha;
  if (pr.merged) {
    if (!commit(pr.merge_commit_sha) || pr.state !== 'closed') return unavailable('merge_unconfirmed');
    const merge = pr.merge_commit_sha;
    const prod = await optional(() => deployment(get, merge, verifyCheck));
    return { head, merge, mergedAt: pr.merged_at, ...(prod ?? { state: 'merged', partial: true, production: 'unknown' }) };
  }
  if (pr.state === 'closed') return { state: 'closed', head };
  const [ci, files] = await Promise.all([checks(get, head), optional(() => get(path + '/files?per_page=100'))]);
  const latest = await get(path);
  if (!matches(latest, ref) || latest.head.sha !== head || latest.state !== pr.state || latest.draft !== pr.draft ||
      latest.base?.sha !== pr.base?.sha || latest.base?.ref !== pr.base?.ref || latest.head?.ref !== pr.head?.ref ||
      latest.head?.repo?.full_name !== pr.head?.repo?.full_name || latest.merged) return unavailable('pull_changed');
  const names = Array.isArray(files) ? files.map(f => f?.filename).filter(name =>
    typeof name === 'string' && name.length <= 512 && !/[\x00-\x1f]/.test(name)) : [];
  const filesComplete = Array.isArray(files) && names.length === pr.changed_files;
  const branch = side => typeof side.ref === 'string' && side.ref.length > 0 && side.ref.length <= 255 &&
    side.repo?.full_name?.toLowerCase() === ref.repo && commit(side.sha) ? JSON.stringify([ref.repo,side.ref,side.sha]) : null;
  return { state: pr.draft ? 'draft' : 'open', head, checks: ci, files: names, filesComplete,
    baseBranch:branch(pr.base), headBranch:branch(pr.head), ...(latest.mergeable === false && { conflict:true }),
    partial: !filesComplete || ci === 'unknown' };
}

export async function githubReceipts(urls, { read, repos = [], requested = [], verifyCheck, limit = 3 }) {
  const receipts = new Map(), allowed = new Set(repos.map(repo => repo.toLowerCase()));
  const explicit = new Set(requested);
  let checked = 0;
  for (const url of new Set(urls)) {
    const ref = pullReference(url);
    if (!ref || (!allowed.has(ref.repo) && !explicit.has(ref.url))) continue;
    if (checked++ >= limit) { receipts.set(url, unavailable('pull_limit')); continue; }
    const result = await optional(() => inspect(ref, read, verifyCheck));
    receipts.set(url, result ?? unavailable('github_unavailable'));
  }
  // A stack requires a unique matching repository, branch and exact commit.
  // A fork with the same branch name cannot supply another repository's base.
  const heads = new Map();
  for (const [url, {headBranch}] of receipts) {
    if (headBranch) heads.set(headBranch, heads.has(headBranch) ? null : url);
  }
  for (const [url, result] of receipts) {
    const parent = heads.get(result.baseBranch);
    if (parent && parent !== url) result.dependsOn = parent;
    delete result.baseBranch;
    delete result.headBranch;
  }
  return receipts;
}
