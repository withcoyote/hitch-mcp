import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localReportCache } from '../bin/report-cache.mjs';
import { readReport } from '../src/report-reader.mjs';
import { reportHtml, reportText } from '../src/report-view.mjs';
import { connection, fakeIdentityCapy, identityEnvironment, HARBOR, HOME, LAGOON } from './identity-fixtures.mjs';

const day = 86400000;
const now = Date.parse('2026-12-01T20:00:00Z');
const iso = n => new Date(now - n * day).toISOString();
const thread = (id, projectId = HARBOR, days = 2) => ({ id, projectId, title:'private title', status:'idle',
  needsYou:false, owed:false, createdAt:iso(days), lastActivityAt:iso(0.5) });
const page = items => ({ items, cursor:null });
const cursor = n => 'event_' + String(n).padStart(10,'0');
const group = (n, ms, days) => ({ source:'tool', id:'group_'+n, text:'sensitive stdout', createdAt:iso(days),
  calls:[{tool:'read',durationMs:ms,arguments:'sensitive argument'}] });
const pages = [
  [group(0,10,13.9),group(1,20,6.8),{source:'assistant',id:'reply',text:'See https://github.com/example/shop/pull/4 private text',createdAt:iso(1)}],
  [group(2,10000,1)], [group(3,15000,0.5)]
];
const transcript = (i, data = pages) => ({items:data[i],cursor:i+1 < data.length ? cursor(i+1) : null,beforeCursor:i ? cursor(i) : null});

function setup(t) {
  let at = now;
  t.mock.method(Date,'now',() => at);
  const env = { ...identityEnvironment(false), CAPY_USAGE_ENABLED:'false', CAPY_REPORTS_ENABLED:'true', CAPY_REPORT_CACHE_ENABLED:'true' };
  const api = fakeIdentityCapy(t);
  const row = thread('active');
  let mode = 'ok', checks = 0;
  api.intercept(({path,query}) => {
    if (path.endsWith('/captains')) return Response.json(page([]));
    if (path.endsWith('/threads')) return Response.json(page(query.includes(HARBOR) ? [row] : []));
    if (path.endsWith('/threads/active')) return Response.json({ ...row, projectId:++checks%2 === 0 && mode === 'move' ? HOME : HARBOR });
    if (path.endsWith('/messages')) {
      const n = Number(new URLSearchParams(query).get('after')?.slice(6) ?? 0);
      if (mode === 'expired' && n === 2) return Response.json({}, { status:422 });
      if (mode === 'forbidden') return Response.json({}, { status:403 });
      if (mode === 'revoke') env.DB.raw.exec('DELETE FROM oauth_tokens');
      if (mode === 'changed' && n === 2) return Response.json({ ...transcript(2), items:[group(3,20000,0.5)] });
      return Response.json(transcript(n));
    }
  });
  const run = async (client, args = {}) => (await client.tool('bridge_work_report',{resume:true,...args})).structuredContent;
  return { env, api, run, advance:ms => {
    // Keep the fixture's one-hour connection live when simulating a return visit.
    env.DB.raw.prepare('UPDATE oauth_tokens SET expires_at = expires_at + ?').run(ms);
    at += ms;
  }, set:value => { mode = value; checks = 0; } };
}

test('progress crosses calls, refreshes the last page and re-bins both moving windows without double counting',async t => {
  const {env,run,advance,set,api} = setup(t);
  const client = await connection(env,'kiwi_crew');
  const first = await run(client,{pages:1});
  assert.equal(first.coverage.completed,0);
  assert.equal(first.weekly.delta.groupMs,null);
  assert.equal(first.coverage.timingComparison,'partial_transcripts');
  assert.match(reportText(first),/0 of 1 transcript complete/);
  assert.doesNotMatch(reportHtml(first),/scope="row">Grouped time/);
  const second = await run(client,{pages:1});
  assert.equal(second.coverage.pagesReused,1);
  assert.equal(second.performance.timed,2);
  const complete = await run(client,{pages:1});
  assert.equal(complete.coverage.completed,1);
  assert.equal(complete.coverage.pagesReused,2);
  assert.equal(complete.performance.combinedMs,25020);
  assert.equal(complete.weekly.previous.groupMs,10);
  assert.equal(complete.weekly.delta.groupMs,25010);
  assert.equal(complete.delivery.items[0].number,4);
  assert.equal(api.calls.filter(c => c.path.endsWith('/messages')).length,3);
  const stored = env.DB.raw.prepare('SELECT * FROM hitch_read_positions').all();
  assert.equal(stored.length,1);
  assert.match(stored[0].position,/^v1\./);
  assert.doesNotMatch(JSON.stringify(stored),/sensitive|private|event_|group_|github|project_|kiwi|example\/shop/);
  advance(day/2);
  set('changed');
  const changed = await run(client);
  assert.equal(changed.coverage.pagesRead,1);
  assert.equal(changed.weekly.current.groupMs,30000);
  assert.equal(changed.weekly.previous.groupMs,20);
  assert.equal(changed.coverage.cache.hits,1);
  const cold = await run(client,{resume:false});
  assert.deepEqual(changed.performance,cold.performance);
  assert.deepEqual(changed.weekly,cold.weekly);
  assert.equal(cold.coverage.pagesRead,3);
  assert.equal(cold.coverage.cache,undefined);
});

test('separate grants, key rotations, project filters and time ranges cannot inherit another checkpoint',async t => {
  const {env,run} = setup(t);
  const a = await connection(env,'kiwi_crew'), b = await connection(env,'kiwi_crew');
  assert.equal((await run(a)).coverage.pagesRead,3);
  assert.equal((await run(b)).coverage.pagesRead,3);
  assert.equal((await run(a,{projectId:HARBOR})).coverage.pagesRead,3);
  assert.equal((await run(a,{days:5})).coverage.pagesRead,3);
  assert.equal((await run(a,{to:iso(0)})).coverage.pagesRead,3);
  assert.equal((await run(a)).coverage.pagesRead,1);
  env.KIWI_CREW_KEY = 'test_new_credential';
  assert.equal((await run(a)).coverage.pagesRead,3);
  env.BRIDGE_IDENTITIES_JSON = env.BRIDGE_IDENTITIES_JSON.replace(',"'+LAGOON+'"','');
  assert.equal((await run(a)).coverage.pagesRead,3);
  env.CAPY_REPORT_CACHE_ENABLED = 'false';
  assert.equal((await run(a)).error.code,'report_cache_disabled');
});

test('a saved prefix never bypasses current message access, project validation or revocation',async t => {
  const {env,run,set} = setup(t);
  const client = await connection(env,'kiwi_crew');
  await run(client);
  set('forbidden');
  assert.equal((await run(client)).error.code,'capy_forbidden');
  set('move');
  assert.equal((await run(client)).error.code,'project_not_permitted');
  set('revoke');
  assert.equal((await run(client)).error.code,'identity_unavailable');
});

test('invalid ciphertext, expired entries and stale cursors fall back to bounded reads',async t => {
  const {env,run,advance,set} = setup(t);
  const client = await connection(env,'kiwi_crew');
  const first = await run(client);
  env.DB.raw.exec("UPDATE hitch_read_positions SET position = 'not a sealed checkpoint'");
  const restored = await run(client);
  assert.equal(restored.coverage.cache.rejected,1);
  assert.deepEqual(restored.performance,first.performance);
  set('expired');
  const stale = await run(client,{pages:1});
  assert.equal(stale.coverage.completed,0);
  assert.equal(stale.performance.timed,0);
  set('ok');
  assert.equal((await run(client)).coverage.pagesRead,3);
  advance(7*day);
  const weekly = await run(client);
  assert.equal(weekly.coverage.pagesRead,1);
  assert.equal(weekly.weekly.previous.groupMs,first.weekly.current.groupMs);
  assert.equal(weekly.weekly.current.groupMs,null);
  advance(7*day);
  assert.equal((await run(client,{threadId:'active'})).coverage.pagesRead,3);
  assert.equal((await run(client,{after:cursor(1),threadId:'active'})).error.code,'invalid_arguments');
  env.DB.raw.exec('DROP TABLE hitch_read_positions');
  const unavailable = await run(client,{threadId:'active'});
  assert.equal(unavailable.coverage.pagesRead,3);
  assert.ok(unavailable.coverage.cache.unavailable > 0);
});

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(),'hitch-progress-')), previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = previous; rmSync(home,{recursive:true,force:true}); });
  return home;
}

test('the local store uses private ciphertext, scopes entries by key and refuses symlinks',async t => {
  const home = tempHome(t), target = join(home,'outside');
  writeFileSync(target,'untouched');
  const dir = join(home,'.hitch-report-cache');
  symlinkSync(home, dir);
  assert.throws(() => localReportCache('example'));
  rmSync(dir);
  const store = localReportCache('example');
  const value = { label:'private_'.repeat(30000) };
  await store.put(['thread'],value);
  const path = join(dir,readdirSync(dir)[0]);
  assert.equal(statSync(dir).mode & 0o777,0o700);
  assert.equal(statSync(path).mode & 0o777,0o600);
  assert.ok(!readFileSync(path,'utf8').includes('private_'));
  assert.ok((await localReportCache('example').get(['thread'])).label === value.label);
  assert.equal(await localReportCache('other').get(['thread']),null);
  rmSync(path);
  symlinkSync(target,path);
  assert.equal(await store.get(['thread']),null);
  await store.put(['thread'],value);
  assert.equal(readFileSync(target,'utf8'),'untouched');
});

test('limited scans rotate across active projects and never reuse a partial comparison', async t => {
  tempHome(t);
  const rows = [thread('new1',HARBOR,1),thread('new2',HARBOR,2),thread('old1',LAGOON,3),thread('old2',LAGOON,4)];
  const seen = [];
  const read = async (path,params) => {
    if (path === '/projects') return page([HARBOR,LAGOON].map(id=>({id})));
    if (path === '/captains') return page([]);
    if (path === '/threads') return page(rows.filter(t=>t.projectId===params.projectId));
    if (path.endsWith('/messages')) { seen.push(path.split('/')[2]); return transcript(0,[pages[0]]); }
    return rows.find(t=>path.endsWith('/'+t.id));
  };
  const report = () => readReport({limit:2,to:iso(0)}, { read,deadline:Date.now()+20000,allowed:()=>true,
    filter:r=>r,cache:localReportCache('example') });
  const r = await report();
  assert.deepEqual(seen,['new1','old1']);
  assert.equal(r.coverage.projectsSampled,2);
  assert.equal(r.weekly.delta.timed,null);
  await report();
  assert.deepEqual(seen.slice(2),['new2','old2']);
});

test('oversized evidence still contributes to the report without being saved',async t => {
  tempHome(t);
  const row = thread('large');
  const pages = [[{...group(1,1,1),calls:Array.from({length:9000},()=>({tool:'a'.repeat(98),durationMs:1}))}],[group(2,13000,1)]];
  const read = async (path,params) => {
    if (path === '/projects') return page([{id:HARBOR}]);
    if (path === '/captains') return page([]);
    if (path === '/threads') return page([row]);
    if (path.endsWith('/messages')) return transcript(params.after ? 1 : 0,pages);
    return row;
  };
  const result = await readReport({to:iso(0)}, {read,deadline:Date.now()+20000,allowed:()=>true,
    filter:r=>r,cache:localReportCache('example')});
  assert.equal(result.performance.combinedMs,22000);
  assert.equal(result.coverage.completed,1);
  assert.equal(result.coverage.cache.tooLarge,1);
  assert.equal(result.coverage.cache.saved,0);
});
