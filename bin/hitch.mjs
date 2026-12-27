#!/usr/bin/env node
import pkg from '../package.json' with { type:'json' };
import { localReportCache } from './report-cache.mjs';
import { checkProjects } from '../src/doctor.mjs';
import { projectIdPattern } from '../src/identities.mjs';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';
import { capy, CapyError } from '../src/capy.mjs';
import { demoReport } from '../src/report-demo.mjs';
import { githubReceipts, publicGitHub } from '../src/report-github.mjs';
import { readReport } from '../src/report-reader.mjs';
import { eventPosition } from '../src/thread-reads.mjs';
import { pullReference, repositoryPattern, reportWindow, summarize } from '../src/work-report.mjs';
import { reportHtml, reportText } from '../src/report-view.mjs';
import { localThreadUsage } from '../src/usage.mjs';

const help = 'Hitch work report · Node 22.13+\n\n' +
  '  hitch-mcp doctor [--check] [--json]\n' +
  '  hitch-mcp report --demo [--html report.html]\n' +
  '  hitch-mcp report (--project project_ID | --all) [--since 7d] [--thread ID] [--pages 10] [--limit 12] [--cache] [--deep]\n' +
  '  hitch-mcp report --public-pr https://github.com/example/shop/pull/42\n' +
  '  hitch-mcp report --pr https://github.com/example/shop/pull/42 [--pr URL ...]\n\n' +
  'Use CAPY_API_KEY for --project or --all. Each compares 1 to 14 days with the preceding period.\n' +
  'Use --cache to save encrypted progress for 14 days. Use --deep for a longer scan with up to 15,000 pages.\n' +
  'Use --public-pr for an anonymous GitHub read. Use --pr with the signed-in GitHub CLI.\n' +
  'Use --github OWNER/REPO to check links with the signed-in GitHub CLI. Repeat for each repo.\n' +
  'Use --verify-check APP-SLUG/NAME for a production check after a matching deployment.\n' +
  'Output goes to the terminal. Choose --json or --html FILE for an export. Files are never overwritten.';
const string = { type:'string' }, flag = { type:'boolean' };
const options = { demo:flag, cache:flag, deep:flag, check:flag, 'public-pr':{...string,multiple:true}, help:flag, all:flag, json:flag, html:string, since:string, limit:string,
  pages:string, project:string, thread:string, after:string, to:string, 'verify-check':string,
  github:{...string, multiple:true}, pr:{...string, multiple:true} };
class Usage extends Error {}
const check = (condition, message = 'Invalid report options. Run hitch-mcp report --help.') => {
  if (!condition) throw new Usage(message);
};
const exec = promisify(execFile);

async function readGitHub(path, deadline) {
  const timeout = Math.min(12000, deadline - Date.now());
  if (timeout <= 0) throw Error('time_budget');
  const env = { ...process.env, GH_PROMPT_DISABLED:'1' };
  delete env.CAPY_API_KEY;
  const { stdout } = await exec('gh', ['api','--hostname','github.com','--method','GET',path],
    { env, timeout, maxBuffer:2_000_000 });
  return JSON.parse(stdout);
}

function capyKey() {
  const key = process.env.CAPY_API_KEY;
  check(key && /^[\x21-\x7e]{1,512}$/.test(key), 'Set CAPY_API_KEY for a live read, or try report --demo.');
  return key;
}

async function diagnose(v) {
  check(Object.keys(v).every(k => ['json','check'].includes(k)), 'Use doctor [--check] [--json].');
  const keySet = !!process.env.CAPY_API_KEY;
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = major > 22 || (major === 22 && minor >= 13);
  const projects = v.check && keySet
    ? await checkProjects(path => capy({ CAPY_API_KEY:capyKey() }, path))
    : { state:keySet ? 'not_checked' : 'key_missing' };
  let next;
  if (!supported) next = 'Use Node 22.13 or newer.';
  else if (!keySet) next = 'Try report --demo or report --public-pr URL. Set CAPY_API_KEY for your own projects.';
  else if (!v.check) next = 'Use doctor --check for one read of the Capy project list.';
  else next = projects.state === 'readable' ? 'Run report --all.' : 'Check the Capy key and project permissions.';
  const result = { version:pkg.version, node:process.versions.node, supported, keySet, projects, next };
  console.log(v.json ? JSON.stringify(result) : 'Hitch ' + pkg.version + ' · Node ' + result.node +
    '\nCapy project access · ' + projects.state.replaceAll('_',' ') + '\n' + next);
  if (!supported || (v.check && projects.state !== 'readable')) process.exitCode = 1;
}

async function generate(v) {
  check(!v.check);
  if (v.demo) {
    check(Object.keys(v).every(k => ['demo','json','html'].includes(k)), 'Use --demo by itself with an optional output format.');
    return demoReport();
  }
  const useCapy = v.all || v.project !== undefined;
  const anonymous = v['public-pr'];
  if (anonymous) check(anonymous.length <= 5 && !v.pr && !useCapy);
  const extraPulls = (anonymous ?? v.pr ?? []).map(url => pullReference(url)?.url);
  check(extraPulls.every(Boolean) && extraPulls.length <= 40);
  check((useCapy || extraPulls.length) && !(v.all && v.project !== undefined));
  const repos = v.github ?? [];
  check(repos.length <= 40 && repos.every(repo => repositoryPattern.test(repo)));
  const verifyCheck = v['verify-check'];
  if (verifyCheck !== undefined) check(/^[a-z0-9-]+\/[^\r\n]+$/.test(verifyCheck) && verifyCheck.length <= 160);
  const deadline = Date.now() + 10 * 60_000;
  const github = { read:path => readGitHub(path, deadline), repos, requested:extraPulls, verifyCheck, limit:40 };
  if (!useCapy) {
    check(Object.keys(v).every(k => ['pr','public-pr','json','html','verify-check'].includes(k)));
    if (anonymous) github.read = publicGitHub(Date.now() + 30000, async () => {});
    const receipts = await githubReceipts(extraPulls, github);
    return summarize({ window:reportWindow(7,Date.now()), threads:[], extraPulls, receipts, githubOnly:true });
  }
  check(/^(?:[1-9]|1[0-4])d$/.test(v.since ?? '7d'));
  const limit = Number(v.limit ?? (v.deep ? 500 : 12)), pages = Number(v.pages ?? (v.deep ? 3000 : 10));
  check(Number.isInteger(limit) && limit >= 1 && limit <= 500 && Number.isInteger(pages) && pages >= 1 && pages <= (v.deep ? 3000 : 100));
  if (v.project !== undefined) check(projectIdPattern.test(v.project));
  if (v.thread !== undefined) check(/^[\w-]{1,191}$/.test(v.thread));
  if (v.after !== undefined) check(v.thread && !v.cache && eventPosition(v.after));
  if (v.to !== undefined) check(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v.to));
  const key = capyKey();
  let cache;
  if (v.cache) {
    try { cache = localReportCache(key); }
    catch { throw new Usage('A private cache directory is required. Check ~/.hitch-report-cache or omit --cache.'); }
  }
  const read = (path, query) => capy({CAPY_API_KEY:key},path,query,deadline);
  const allowed = id => typeof id === 'string' && projectIdPattern.test(id) && (!v.project || id === v.project);
  const usage = range => localThreadUsage(range, v.project,
    params => read('/usage/series', Object.fromEntries(params)));
  return readReport({ projectId:v.project, threadId:v.thread, after:v.after, to:v.to, days:parseInt(v.since ?? '7d',10),
    limit, pages, extraPulls }, { read, deadline, allowed, filter:(rows,id) => rows.filter(row => allowed(id(row))),
      usage, github, cache, budget:{ left:15000 }, archiveLimit:v.deep ? 500 : 64 });
}

async function run() {
  let parsed;
  try { parsed = parseArgs({ options, allowPositionals:true }); }
  catch { throw new Usage('Unknown or incomplete option. Run hitch-mcp report --help.'); }
  const { values:v, positionals } = parsed;
  if (v.help || !process.argv[2]) { console.log(help); return; }
  if (positionals.length === 1 && positionals[0] === 'doctor') return diagnose(v);
  check(positionals.length === 1 && positionals[0] === 'report' && !(v.json && v.html !== undefined) && v.html !== '');
  const report = await generate(v);
  if (v.html) {
    writeFileSync(v.html, reportHtml(report), { flag:'wx', mode:0o600 });
    console.log(report.demo ? 'Saved the offline sample report.' : 'Saved a private report. Check coverage before sharing.');
  } else console.log(v.json ? JSON.stringify(report,null,2) : reportText(report));
}
run().catch(error => {
  console.error(error instanceof Usage ? error.message : error instanceof CapyError ? 'Capy read stopped. ' + error.reason
    : error.code === 'EEXIST' ? 'That file exists. Choose a new filename.' : 'Report failed. Check access and the output path.');
  process.exitCode = 1;
});
