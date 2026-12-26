#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';
import { capy, CapyError } from '../src/capy.mjs';
import { demoReport } from '../src/report-demo.mjs';
import { githubReceipts } from '../src/report-github.mjs';
import { readReport } from '../src/report-reader.mjs';
import { eventPosition } from '../src/thread-reads.mjs';
import { pullReference, repositoryPattern, reportWindow, summarize } from '../src/work-report.mjs';
import { reportHtml, reportText } from '../src/report-view.mjs';
import { localThreadUsage } from '../src/usage.mjs';

const help = 'Hitch work report · Node 22.13+\n\n' +
  '  hitch-mcp report --demo [--html report.html]\n' +
  '  hitch-mcp report (--project project_ID | --all) [--since 7d] [--thread ID] [--pages 10] [--limit 12]\n' +
  '  hitch-mcp report --pr https://github.com/example/shop/pull/42 [--pr URL ...]\n\n' +
  'Use CAPY_API_KEY for --project or --all. Each compares 1 to 14 days with the preceding period.\n' +
  'Use --github OWNER/REPO to check links with the signed-in GitHub CLI. Repeat for each repo.\n' +
  'Use --verify-check APP-SLUG/NAME for a production check after a matching deployment.\n' +
  'Output goes to the terminal. Choose --json or --html FILE for an export. Files are never overwritten.';
const string = { type:'string' }, flag = { type:'boolean' };
const options = { demo:flag, help:flag, all:flag, json:flag, html:string, since:string, limit:string,
  pages:string, project:string, thread:string, after:string, to:string, 'verify-check':string,
  github:{...string, multiple:true}, pr:{...string, multiple:true} };
class Usage extends Error {}
const check = (condition, message = 'Invalid report options. Run hitch-mcp report --help.') => {
  if (!condition) throw new Usage(message);
};
const exec = promisify(execFile);

async function readGitHub(path) {
  const env = { ...process.env, GH_PROMPT_DISABLED:'1' };
  delete env.CAPY_API_KEY;
  const { stdout } = await exec('gh', ['api','--hostname','github.com','--method','GET',path],
    { env, timeout:12000, maxBuffer:2_000_000 });
  return JSON.parse(stdout);
}

async function generate(v) {
  if (v.demo) {
    check(Object.keys(v).every(k => ['demo','json','html'].includes(k)), 'Use --demo by itself with an optional output format.');
    return demoReport();
  }
  const useCapy = v.all || v.project !== undefined;
  const extraPulls = (v.pr ?? []).map(url => pullReference(url)?.url);
  check(extraPulls.every(Boolean) && extraPulls.length <= 40);
  check((useCapy || extraPulls.length) && !(v.all && v.project !== undefined));
  const repos = v.github ?? [];
  check(repos.length <= 40 && repos.every(repo => repositoryPattern.test(repo)));
  const verifyCheck = v['verify-check'];
  if (verifyCheck !== undefined) check(/^[a-z0-9-]+\/[^\r\n]+$/.test(verifyCheck) && verifyCheck.length <= 160);
  const github = { read:readGitHub, repos, requested:extraPulls, verifyCheck, limit:40 };
  if (!useCapy) {
    check(Object.keys(v).every(k => ['pr','json','html','verify-check'].includes(k)));
    const receipts = await githubReceipts(extraPulls, github);
    return summarize({ window:reportWindow(7,Date.now()), threads:[], extraPulls, receipts, githubOnly:true });
  }
  check(/^(?:[1-9]|1[0-4])d$/.test(v.since ?? '7d'));
  const limit = Number(v.limit ?? 12), pages = Number(v.pages ?? 10);
  check(Number.isInteger(limit) && limit >= 1 && limit <= 500 && Number.isInteger(pages) && pages >= 1 && pages <= 100);
  if (v.project !== undefined) check(/^project_[\w-]{1,120}$/.test(v.project));
  if (v.thread !== undefined) check(/^[\w-]{1,191}$/.test(v.thread));
  if (v.after !== undefined) check(v.thread && eventPosition(v.after));
  if (v.to !== undefined) check(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v.to));
  const key = process.env.CAPY_API_KEY;
  check(key && /^[\x21-\x7e]{1,512}$/.test(key), 'Set CAPY_API_KEY for a live read, or try report --demo.');
  const deadline = Date.now() + 10 * 60_000;
  const read = (path, query) => capy({CAPY_API_KEY:key},path,query,deadline);
  const allowed = id => typeof id === 'string' && /^project_[\w-]{1,120}$/.test(id) && (!v.project || id === v.project);
  const usage = range => localThreadUsage(range, v.project,
    params => read('/usage/series', Object.fromEntries(params)));
  return readReport({ projectId:v.project, threadId:v.thread, after:v.after, to:v.to, days:parseInt(v.since ?? '7d',10),
    limit, pages, extraPulls }, { read, deadline, allowed, filter:(rows,id) => rows.filter(row => allowed(id(row))),
      usage, github });
}

async function run() {
  let parsed;
  try { parsed = parseArgs({ options, allowPositionals:true }); }
  catch { throw new Usage('Unknown or incomplete option. Run hitch-mcp report --help.'); }
  const { values:v, positionals } = parsed;
  if (v.help || !process.argv[2]) { console.log(help); return; }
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
