// Dedicated scanner tests for multi-watch catch-up, budget exhaustion and wake preservation.
// They drive the exported scheduler and scanner modules directly with synthetic Capy data and an
// in-memory D1 database, so they do not need a generated contracts/contract.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { health, status, tick } from '../src/events.mjs';
import { position, THREAD_EVENT, watches } from '../src/threads.mjs';
import { seal } from '../src/crypto.mjs';

const SECRET = 'whsec_' + Buffer.alloc(32, 7).toString('base64');
const CALLBACK = 'https://connectors.api.openai.com/callbacks/catchup';
const GRANT = 'grant_catchup', SUB_ID = 'sub_catchup', TAG = '<@user_agent>';
const MINUTE = 60_000;

async function world(t, { watchCount = 10, history = 700, delay = 4000, fail = null, issues = [] } = {}) {
  const env = environment();
  const base = Date.now();
  const clock = { now: base, elapsed: 0 };
  t.mock.method(Date, 'now', () => clock.now + clock.elapsed);
  const future = base + 30 * 86_400_000;
  env.DB.raw.exec(`INSERT INTO oauth_clients(id, redirect_uris, created_at) VALUES ('client_catchup', '["https://chatgpt.com/connector_platform_oauth_redirect"]', 0);
    INSERT INTO oauth_grant_identities(grant_id, identity_id, approved_at) VALUES ('${GRANT}', 'legacy', 0);
    INSERT INTO oauth_tokens(hash, kind, client_id, grant_id, created_at, expires_at) VALUES ('hash_catchup', 'access', 'client_catchup', '${GRANT}', 0, ${future});`);
  const sealed = await seal(SECRET, env.SUBSCRIPTION_ENCRYPTION_KEY, SUB_ID);
  env.DB.raw.prepare(`INSERT INTO subscriptions (id, identity_id, grant_id, name, args, callback, secret, created_at, expires_at) VALUES (?, 'legacy', ?, ?, ?, ?, ?, ?, ?)`)
    .run(SUB_ID, GRANT, THREAD_EVENT, JSON.stringify({ scope: ['capy:managed-threads'], target: 'kiwi' }), CALLBACK, sealed, base, future);

  const threads = new Map(), sent = [], calls = [], quiet = new Set(), expected = new Set(), pagesByThread = new Map();
  let n = 0;
  const nextId = ms => position(ms).slice(0, 10) + String(n++).padStart(16, '0');
  const say = (thread, ms, text, extra = {}) => {
    const message = { id: nextId(ms), source: 'user', text, authorName: 'Morgan', createdAt: new Date(ms).toISOString(), ...extra };
    threads.get(thread).messages.push(message);
    return message;
  };
  for (let w = 1; w <= watchCount; w++) {
    const thread = 'jam_watch' + w;
    threads.set(thread, { projectId: 'project_1', messages: [] });
    for (let p = 0; p < history; p++) {
      const message = say(thread, base - 7_200_000 + p * 1000, p === 10 ? TAG + ' old quiet tag' : 'history ' + p);
      if (p === 10) quiet.add(message.id);
    }
    for (let m = 0; m < 2; m++) expected.add(say(thread, base + 2000 + w * 100 + m, TAG + ' after the watch began').id);
    env.DB.raw.prepare('INSERT INTO watches (identity_id, thread, enrollment, project, added_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy', thread, crypto.randomUUID(), 'project_1', base - 1000);
  }

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    url = new URL(url);
    if (url.hostname !== 'api.capy.ai') {
      const body = JSON.parse(init.body);
      if (body.type === 'verification') return Response.json({ challenge: body.challenge });
      sent.push(body);
      return new Response(null, { status: 202 });
    }
    const path = url.pathname.replace('/api/v1', '');
    calls.push({ path, after: url.searchParams.get('after') });
    clock.elapsed += typeof delay === 'function' ? delay(url) : delay;
    if (fail) {
      const answer = await fail(url, { clock, path, calls });
      if (answer) return answer;
    }
    if (path === '/issues') {
      const who = url.searchParams.get('assignee') ?? url.searchParams.get('mentioned');
      const all = issues.filter(item => url.searchParams.has('assignee') ? (item.assignees ?? []).some(a => a.id === who) : (item.mentions ?? []).includes(who));
      return Response.json({ items: all.map(({ mentions, ...item }) => item), cursor: null });
    }
    if (/^\/issues\/[^/]+\/(comments|timeline)$/.test(path)) return Response.json({ items: [] });
    const match = /^\/threads\/([^/]+)\/messages$/.exec(path);
    if (!match) return Response.json({}, { status: 404 });
    const threadId = match[1], thread = threads.get(threadId);
    if (!thread) return Response.json({}, { status: 404 });
    pagesByThread.set(threadId, (pagesByThread.get(threadId) ?? 0) + 1);
    const all = thread.messages, limit = Number(url.searchParams.get('limit') ?? 50), after = url.searchParams.get('after');
    let from = 0;
    if (after) {
      const exact = all.findIndex(m => m.id === after);
      from = exact >= 0 ? exact + 1 : all.findIndex(m => m.id > after);
      if (from < 0) from = all.length;
    }
    const items = all.slice(from, from + limit);
    return Response.json({ items, cursor: from + limit < all.length ? items.at(-1).id : null });
  });

  const state = key => env.DB.raw.prepare('SELECT value FROM state WHERE key = ?').get(key)?.value;
  const readWatches = () => env.DB.raw.prepare('SELECT thread, cursor, baselined, checked_at, problem FROM watches ORDER BY thread').all();
  const w = { env, base, clock, threads, sent, calls, quiet, expected, pagesByThread, nextId, say, readWatches,
    state,
    lastScan: () => JSON.parse(state('last_scan')),
    lastEvent: () => env.DB.raw.prepare("SELECT status, reason, detail FROM gateway_log WHERE kind='scan' ORDER BY id DESC LIMIT 1").get(),
    health: ms => health(env, ms),
    status: (ms = clock.now) => status(env, GRANT, ms),
    watchList: () => watches(env),
    async run(minute) {
      clock.now = base + minute * MINUTE;
      clock.elapsed = 0;
      await tick(env, clock.now);
      return { scan: w.lastScan(), health: await health(env, clock.now) };
    },
    mentions: () => sent.flatMap(event => event.data?.mentions ?? []),
  };
  return w;
}

test('ten-watch backlog: budget exhaustion progresses fairly, stays healthy past ten minutes, and history finishes with every mention once', async t => {
  const w = await world(t);
  t.mock.method(console, 'log', () => {});
  let progressingPastTen = false, completedAt = null;
  for (let minute = 1; minute <= 40 && !completedAt; minute++) {
    const { scan, health: current } = await w.run(minute);
    assert.equal(current.status, 'ok', 'a progressing catch-up is not a scan problem: ' + JSON.stringify(current.problems) + ' at minute ' + minute);
    assert.deepEqual(current.problems, []);
    assert.ok(scan.pages > 0, 'each pass reads at least one page');
    if (scan.result !== 'ok') {
      assert.equal(scan.result, 'scan_incomplete');
      assert.equal(scan.stop, 'budget');
      assert.equal(scan.progressed, true);
      assert.equal(w.lastEvent().status, 'catching up');
      assert.equal(w.lastEvent().reason, null);
      assert.match(w.lastEvent().detail, /^\d+ pages · \d+ checked · \d+ woke$/);
    }
    if (minute >= 11 && scan.result === 'scan_incomplete' && scan.progressed && scan.backlog.threads > 0) progressingPastTen = true;
    assert.equal(Number.isFinite(Date.parse(scan.last_progress_at)), true);
    if (scan.result === 'ok' && scan.backlog.threads === 0) completedAt = minute;
  }
  assert.equal(progressingPastTen, true, 'catch-up is still progressing and healthy after ten minutes');
  assert.ok(completedAt, 'the ten-watch history finishes');
  const visits = [];
  for (const call of w.calls) {
    const match = /^\/threads\/([^/]+)\/messages$/.exec(call.path);
    if (match && visits.at(-1) !== match[1]) visits.push(match[1]);
  }
  assert.equal(new Set(visits).size, 10, 'every watch is visited');
  assert.equal(new Set(visits.slice(0, 10)).size, 10, 'each watch gets a turn before any watch is visited again');
  const list = await w.watchList();
  assert.deepEqual(list.watches.map(item => item.status), Array(10).fill('watching'));
  const { scan: last, health: final } = await w.run(completedAt + 1);
  assert.equal(last.result, 'ok');
  assert.equal(last.stop, 'complete');
  assert.equal(last.progressed, true);
  assert.deepEqual(last.backlog, { issues: 0, threads: 0 });
  assert.deepEqual(final, { status: 'ok', problems: [] });
  assert.equal(w.state('last_ok_scan') !== undefined, true);
  const events = w.sent.filter(event => event.name === THREAD_EVENT);
  assert.equal(new Set(events.map(event => event.eventId)).size, events.length, 'event ids are unique');
  const mentions = w.mentions();
  assert.deepEqual(mentions.map(m => m.messageId).sort(), [...w.expected].sort(), 'every post-baseline mention is reported exactly once');
  assert.equal(new Set(mentions.map(m => m.messageId)).size, mentions.length, 'no duplicate mentions');
  for (const m of mentions) { assert.equal(w.quiet.has(m.messageId), false); assert.equal(w.quiet.has(m.rootId), false, 'history from before the watch stays quiet'); }
  assert.equal(events.some(event => event.data.projectId !== 'project_1'), false);
});

test('a new mention posted while ten watches are catching up wakes before that thread history finishes and is not repeated', async t => {
  const w = await world(t, { history: 700, delay: 4000 });
  t.mock.method(console, 'log', () => {});
  await w.run(1);
  assert.equal(w.lastScan().result, 'scan_incomplete');
  const thread = 'jam_watch2';
  const fresh = w.say(thread, w.base + 3 * MINUTE + 30_000, TAG + ' posted during the backlog');
  w.expected.add(fresh.id);
  let deliveredAt = null;
  for (let minute = 2; minute <= 8 && deliveredAt === null; minute++) {
    await w.run(minute);
    if (w.mentions().some(m => m.messageId === fresh.id)) deliveredAt = minute;
  }
  assert.ok(deliveredAt !== null, 'the new mention wakes during catch-up');
  const row = w.readWatches().find(item => item.thread === thread);
  assert.equal(row.baselined, 0, 'the history was still catching up when the mention woke');
  assert.ok(w.lastScan().backlog.threads > 0);
  for (let minute = deliveredAt + 1; minute <= 40 && w.lastScan().result !== 'ok'; minute++) await w.run(minute);
  assert.equal(w.lastScan().result, 'ok', 'history still finishes afterwards');
  const reported = w.mentions().filter(m => m.messageId === fresh.id);
  assert.equal(reported.length, 1, 'the new mention is reported once, not again when history reaches it');
  assert.deepEqual(w.mentions().map(m => m.messageId).sort(), [...w.expected].sort());
});

test('a watch whose reads always run out of budget is reported as stalled, not as a Capy error', async t => {
  const w = await world(t, { watchCount: 1, history: 300, delay: 0,
    fail: async (url, { clock }) => { clock.elapsed += 45_000; throw new Error('aborted at the deadline'); } });
  t.mock.method(console, 'log', () => {});
  let result;
  for (let minute = 1; minute <= 11; minute++) result = await w.run(minute);
  assert.equal(result.scan.result, 'scan_out_of_time');
  assert.equal(result.scan.stop, 'budget');
  assert.equal(result.scan.progressed, false);
  assert.equal(result.scan.pages, 0);
  assert.equal(w.lastEvent().status, 'stalled');
  assert.equal(w.lastEvent().reason, 'budget');
  assert.equal(result.scan.last_progress_at, null);
  assert.deepEqual(result.scan.backlog, { issues: 0, threads: 1 });
  assert.equal(w.state('last_ok_scan'), undefined);
  assert.equal(w.state('last_progress_scan'), undefined);
  assert.deepEqual(result.health, { status: 'degraded', problems: ['scan_stalled'] });
});

test('a Capy server error is reported by its own error label rather than as a stalled scan', async t => {
  const w = await world(t, { watchCount: 1, history: 300, delay: 0,
    fail: async () => new Response(null, { status: 503 }) });
  t.mock.method(console, 'log', () => {});
  let result;
  for (let minute = 1; minute <= 11; minute++) result = await w.run(minute);
  assert.equal(result.scan.result, 'capy_unavailable');
  assert.equal(w.lastEvent().status, 'failed');
  assert.equal(w.lastEvent().reason, 'capy_unavailable');
  assert.equal(result.scan.stop, 'error');
  assert.equal(result.scan.progressed, false);
  assert.deepEqual(result.health, { status: 'degraded', problems: ['capy_unavailable'] });
});

test('repeated recent reads do not mask a stalled history cursor', async t => {
  const w = await world(t, { watchCount: 1, history: 300, delay: 0,
    fail: async (url, { clock }) => {
      if (!url.searchParams.has('after')) { clock.elapsed += 30_000; throw new Error('history budget'); }
    } });
  t.mock.method(console, 'log', () => {});
  let result;
  for (let minute = 1; minute <= 11; minute++) result = await w.run(minute);
  assert.ok(result.scan.pages > 0);
  assert.equal(result.scan.progressed, false);
  assert.deepEqual(result.health.problems, ['scan_stalled']);
});

async function subscribeIssues(w) {
  const issueSecret = await seal(SECRET, w.env.SUBSCRIPTION_ENCRYPTION_KEY, 'sub_issue');
  w.env.DB.raw.prepare(`INSERT INTO subscriptions (id, identity_id, grant_id, name, args, callback, secret, created_at, expires_at) VALUES (?, 'legacy', ?, ?, ?, ?, ?, ?, ?)`)
    .run('sub_issue', GRANT, 'capy.issue.activity', JSON.stringify({ scope: ['capy:accessible-projects'], target: 'kiwi' }), CALLBACK, issueSecret, w.base, w.base + 30 * 86_400_000);
}

test('issue progress does not hide a persistent upstream thread error', async t => {
  const issues = Array.from({ length: 96 }, (_, i) => ({ id: 'issue_' + i, code: 'BAY-' + (i + 1), number: i + 1, projectId: 'project_1',
    title: 'Synthetic issue', assignees: [{ kind: 'user', id: 'user_agent' }], mentions: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', closedAt: null }));
  const w = await world(t, { watchCount: 1, delay: 0, issues,
    fail: async url => url.pathname.endsWith('/messages') ? new Response(null, { status: 503 }) : null });
  await subscribeIssues(w);
  t.mock.method(console, 'log', () => {});
  let result;
  for (let minute = 1; minute <= 11; minute++) result = await w.run(minute);
  assert.ok(result.scan.checked > 0);
  assert.equal(result.scan.stop, 'error');
  assert.equal(result.scan.last_progress_at, null);
  assert.deepEqual(result.health.problems, ['capy_unavailable']);
  assert.equal(w.lastEvent().status, 'failed');
});

test('an issue backlog cannot starve recent thread mentions', async t => {
  const issues = Array.from({ length: 20 }, (_, i) => ({ id: 'issue_' + (i + 1), code: 'TST-' + (i + 1), number: i + 1, projectId: 'project_1',
    title: 'Synthetic issue', assignees: [{ kind: 'user', id: 'user_agent' }], mentions: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', closedAt: null }));
  const w = await world(t, { watchCount: 1, history: 300, issues,
    delay: url => url.pathname.endsWith('/issues') ? 15_000 : 3000 });
  await subscribeIssues(w);
  t.mock.method(console, 'log', () => {});
  const fresh = w.say('jam_watch1', w.base + 2 * MINUTE + 30_000, TAG + ' while issues are busy');
  w.expected.add(fresh.id);
  const { scan, health: current } = await w.run(1);
  assert.equal(current.status, 'ok');
  assert.equal(scan.result, 'scan_incomplete', 'the issue listing used its slice and the pass is incomplete, not an error');
  assert.equal(scan.stop, 'budget');
  assert.ok(scan.backlog.issues > 0, 'the issue backlog is still being worked through');
  assert.equal(scan.pages > 0, true, 'the thread scan also got a slice of the pass');
  assert.equal(w.mentions().some(m => m.messageId === fresh.id), true, 'a new thread mention still wakes while issues are behind');
  assert.equal(w.lastScan().progressed, true);
  assert.equal(w.lastScan().blocked, true);
  assert.equal(w.lastEvent().status, 'stalled');
  for (let minute = 2; minute <= 12; minute++) await w.run(minute);
  assert.deepEqual((await w.health(w.clock.now)).problems, ['scan_stalled']);
});

test('replaying an unchanged page advances fairness without another receipt lookup or watch checkpoint', async t => {
  const w = await world(t, { watchCount: 1, history: 0, delay: 0 });
  t.mock.method(console, 'log', () => {});
  const { DB } = w.env;
  const prepare = t.mock.method(DB, 'prepare');
  const reads = () => prepare.mock.calls.filter(c => /SELECT message_id FROM bridge_posts/.test(c.arguments[0])).length;
  DB.raw.exec(`CREATE TEMP TABLE checkpoints(n INTEGER);
    CREATE TEMP TRIGGER watch_checkpoints AFTER UPDATE OF cursor, seen, baselined ON watches
    BEGIN INSERT INTO checkpoints VALUES (1); END`);
  const writes = () => DB.raw.prepare('SELECT count(*) AS n FROM checkpoints').get().n;
  await w.run(1);
  assert.deepEqual([reads(), writes(), w.mentions().length], [1, 1, 2]);
  await w.run(2);
  assert.equal(w.readWatches()[0].checked_at, w.base + 2 * MINUTE);
  assert.deepEqual([reads(), writes(), w.mentions().length], [1, 1, 2]);
  DB.raw.exec("UPDATE watches SET problem = 'capy_forbidden'");
  await w.run(3);
  assert.equal(w.readWatches()[0].problem, null, 'a successful read still clears an earlier problem');
  const self = w.say('jam_watch1', w.base + 3 * MINUTE, TAG + ' from the bridge');
  DB.raw.prepare('INSERT INTO bridge_posts(thread, message_id, identity_id, created_at) VALUES (?, ?, ?, ?)')
    .run('jam_watch1', self.id, 'legacy', w.base + 3 * MINUTE);
  const next = w.say('jam_watch1', w.base + 3 * MINUTE + 1, TAG + ' new');
  await w.run(4);
  await w.run(5);
  assert.deepEqual([reads(), writes()], [2, 3]);
  assert.deepEqual(w.mentions().map(m => m.messageId), [...w.expected, next.id]);
});
