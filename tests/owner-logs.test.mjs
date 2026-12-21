// The owner's logs page and the log behind it: who may read it, what it shows, its filters and how long entries last.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { ORIGIN, finishSignIn, startSignIn } from './worker-client.mjs';
import { CALLBACK, SECRET, fakeCapy, fakeChatGPT, rpc, tokens } from './helpers.mjs';
import worker from '../src/worker.mjs';
import { tick } from '../src/events.mjs';
import { deliver, queue } from '../src/deliveries.mjs';
import { logActivity, logEvent } from '../src/gateway-log.mjs';

const AUD = 'logs-audience', OWNER = 'owner@example.com', DAY = 86_400_000;
const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const published = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'logs-key' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
// Each bridge gets its own Access team address, so the Worker fetches that team's keys afresh.
let teams = 0;
async function ownerJwt(env, claims = {}) {
  const seconds = Math.floor(Date.now() / 1000);
  const signed = part({ alg: 'RS256', kid: published.kid }) + '.' + part({ iss: env.ACCESS_TEAM_DOMAIN, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 300, ...claims });
  return signed + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(signed))).toString('base64url');
}
function bridge(t, extra = {}) {
  const env = { ...environment(), ACCESS_TEAM_DOMAIN: 'https://logs-' + ++teams + '.cloudflareaccess.com', ACCESS_AUD: AUD, OWNER_EMAIL: OWNER, CAPY_KIWI_API_KEY: 'kiwi_secret_key_value', ...extra };
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({
    juno: { name: 'Juno', credential_binding: 'CAPY_API_KEY', actor_id: env.ACTOR_ID, target: env.TARGET, project_ids: '*', enabled: true },
    kiwi: { name: 'Kiwi & friends <test>', credential_binding: 'CAPY_KIWI_API_KEY', actor_id: 'user_kiwi', target: 'kiwi', project_ids: ['project_harbor'], enabled: true },
  });
  const certs = env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs';
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(String(url), certs); return Response.json({ keys: [published] }); });
  return env;
}
const open = async (env, query = '', jwt) => worker.fetch(new Request(ORIGIN + '/owner/logs' + query, { headers: jwt === null ? {} : { 'Cf-Access-Jwt-Assertion': jwt ?? await ownerJwt(env) } }), env);
const insert = (env, rows) => {
  const statement = env.DB.raw.prepare('INSERT INTO gateway_log (at, kind, status, identity_id, reason, detail) VALUES (?, ?, ?, ?, ?, ?)');
  for (const row of rows) statement.run(row.at ?? Date.now(), row.kind ?? 'wake', row.status ?? 'delivered', row.identity ?? 'juno', row.reason ?? null, row.detail ?? null);
};
// The log entries a page lists, as "kind status detail" in page order.
const listed = html => [...html.matchAll(/<li><div class="row"><span>([^<]+) <span class="tag [^"]+">([^<]+)<\/span><\/span><time[^>]*>[^<]*<\/time><\/div><span class="sub">([^<]*)<\/span><\/li>/g)]
  .map(match => match[1] + ' ' + match[2] + ' ' + match[3].split(' · ').at(-1));
const older = html => /<a class="btn btn-ghost" href="([^"]+)">Older<\/a>/.exec(html)?.[1].replace(/&amp;/g, '&');

test('the logs page refuses anyone Access did not sign in as the owner, and says when Access does not cover it', async t => {
  const env = bridge(t);
  insert(env, [{ detail: 'secret-looking detail that only the owner may read' }]);
  const without = await open(env, '', null);
  assert.equal(without.status, 403);
  const text = await without.text();
  assert.match(text, /Owner only/);
  assert.match(text, /Put \/owner\/logs under the same Access application as \/approve/);
  assert.doesNotMatch(text, /secret-looking detail/);
  const stranger = await open(env, '', await ownerJwt(env, { email: 'someone@example.com' }));
  assert.equal(stranger.status, 403);
  const strangerText = await stranger.text();
  assert.doesNotMatch(strangerText, /secret-looking detail|Put \/owner\/logs/);
  const unsigned = await open(env, '', (await ownerJwt(env)).replace(/\.[^.]+$/, '.' + 'A'.repeat(342)));
  assert.equal(unsigned.status, 403);
  // Without the Access settings nobody is the owner.
  const bare = bridge(t, { ACCESS_AUD: undefined });
  assert.equal((await open(bare)).status, 403);
  const posted = await worker.fetch(new Request(ORIGIN + '/owner/logs', { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await ownerJwt(env), Origin: ORIGIN } }), env);
  assert.equal(posted.status, 400, 'a blank form cannot change logging');
  const ok = await open(env);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('Content-Security-Policy'), /^default-src 'none'/);
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  assert.equal(ok.headers.get('Referrer-Policy'), 'same-origin');
  assert.match(await ok.text(), /secret-looking detail/);
});

test('only an owner posting one same-origin choice can change successful receipts', async t => {
  const env = bridge(t), jwt = await ownerJwt(env);
  const post = (body, origin = ORIGIN, token = jwt) => worker.fetch(new Request(ORIGIN + '/owner/logs', {
    method: 'POST', body, headers: { ...(origin && { Origin: origin }), ...(token && { 'Cf-Access-Jwt-Assertion': token }) },
  }), env);
  const off = 'activity_log=off';
  for (const [origin, token] of [[null, jwt], ['https://other.example', jwt], [ORIGIN, null], [ORIGIN, await ownerJwt(env, { email: 'other@example.com' })]])
    assert.equal((await post(off, origin, token)).status, 403);
  for (const body of [off + '&x=1', off + '&' + off, 'activity_log=false', 'x=on']) assert.equal((await post(body)).status, 400);
  assert.equal((await post('x'.repeat(2049))).status, 413);
  const send = (destination, outcome = 'sent') => logActivity(env, { identity: 'kiwi', action: 'message_send', destination, outcome });
  await send('thread_before');
  const saved = await post(off);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('Location'), '/owner/logs');
  assert.equal(saved.headers.get('Cache-Control'), 'no-store');
  await send('thread_suppressed');
  await send('thread_failed', 'failed');
  const html = await (await open(env)).text();
  assert.match(html, /value="off" checked/);
  assert.doesNotMatch(html, /thread_suppressed/);
  assert.deepEqual(listed(html), ['Thread message failed thread_failed', 'Thread message sent thread_before']);
  assert.equal((await post('activity_log=on')).status, 303);
  await send('thread_after');
  assert.deepEqual(listed(await (await open(env, '?kind=activity&status=sent')).text()), ['Thread message sent thread_after', 'Thread message sent thread_before']);
  env.DB.raw.exec('DROP TABLE state');
  assert.equal((await post(off)).status, 503);
  await send('thread_unreadable');
  await send('thread_essential', 'failed');
  assert.deepEqual(env.DB.raw.prepare('SELECT detail FROM gateway_log ORDER BY id DESC LIMIT 2').all().map(row => row.detail),
    ['thread_essential', 'thread_after']);
});

test('missing profile keys link to owner-only secret names, not values or inputs', async t => {
  const env = bridge(t);
  delete env.CAPY_KIWI_API_KEY;
  assert.match(await (await open(env)).text(), /href="\/approve#key-setup"/);
  const home = async headers => (await worker.fetch(new Request(ORIGIN + '/approve', { headers }), env)).text();
  assert.doesNotMatch(await home({}), /key-setup|CAPY_KIWI_API_KEY/);
  const html = await home({ 'Cf-Access-Jwt-Assertion': await ownerJwt(env) });
  const setup = html.split('<section id="key-setup">')[1].split('</section>')[0];
  assert.match(setup, /Configured.*Kiwi &amp; friends &lt;test&gt;.*Missing key.*CAPY_KIWI_API_KEY/);
  assert.doesNotMatch(setup, /<input|<form/);
  assert.ok(!html.includes(env.CAPY_API_KEY));
});

test('scan states distinguish remaining history, stalled passes and failed upstream calls', async t => {
  const env = bridge(t);
  const scan = async values => {
    env.DB.raw.prepare("INSERT OR REPLACE INTO state (identity_id,key,value) VALUES ('kiwi','last_scan',?)").run(JSON.stringify(values));
    return (await open(env)).text();
  };
  assert.match(await scan({ result: 'ok', backlog: { threads: 0, issues: 0 } }), /Caught up/);
  assert.match(await scan({ result: 'ok', pages: 4, backlog: { threads: 7 } }), /Catching up.*4 pages · 7 pending/);
  assert.match(await scan({ result: 'scan_incomplete', progressed: true, checked: 3 }), /Catching up · 3 checked/);
  assert.match(await scan({ result: 'scan_out_of_time', progressed: false }), /Stalled/);
  assert.match(await scan({ result: 'scan_incomplete', progressed: true, stop: 'cursor_cycle' }), /Stalled/);
  assert.match(await scan({ result: 'capy_unavailable', progressed: true }), /Error: capy_unavailable/);
  insert(env, [{ kind: 'scan', status: 'incomplete', reason: 'scan_incomplete', detail: '3 checked' },
    { kind: 'scan', status: 'catching up', detail: '14 pages · 3 checked' }]);
  assert.deepEqual(listed(await (await open(env, '?kind=scan')).text()), ['Scan catching up 3 checked', 'Scan incomplete 3 checked']);
  assert.deepEqual(listed(await (await open(env, '?status=catching+up')).text()), ['Scan catching up 3 checked']);
});

test('everything the page shows is escaped, filters it does not know are ignored, and no key is shown', async t => {
  const env = bridge(t);
  insert(env, [{ identity: 'kiwi', reason: '<b>reason</b>', detail: '<script>alert("x")</script> & "quoted" \'single\'' },
    { identity: '"><img src=x>', kind: 'scan', status: 'failed' }]);
  const html = await (await open(env, '?profile=%3Cscript%3E&kind=%22%3E%3Cx%3E&status=nope&range=forever&before=-1')).text();
  assert.doesNotMatch(html, /<script|<img|<b>reason|<x>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &quot;quoted&quot; &#39;single&#39;/);
  assert.match(html, /Kiwi &amp; friends &lt;test&gt;/);
  assert.match(html, /&quot;&gt;&lt;img src=x&gt;/);
  assert.match(html, /<option value="14d" selected>/, 'an unknown range falls back to everything kept');
  assert.equal(listed(html).length, 2, 'unknown filters filter nothing');
  for (const secret of ['kiwi_secret_key_value', env.CAPY_API_KEY, env.SUBSCRIPTION_ENCRYPTION_KEY]) assert.equal(html.includes(secret), false);
});

test('the log lists newest first, fifty to a page, and filters by profile, kind, status and time', async t => {
  const env = bridge(t), now = Date.now();
  const rows = [];
  for (let n = 0; n < 120; n++) rows.push({ at: now - (120 - n) * 60_000, detail: 'wake ' + n });
  rows.push({ at: now - 3 * DAY, kind: 'scan', status: 'failed', identity: 'kiwi', reason: 'capy_unavailable', detail: 'old scan' });
  rows.push({ at: now - 2 * 3_600_000 - 1, kind: 'signin', status: 'approved', identity: 'kiwi', detail: 'sign-in' });
  rows.push({ at: now - 10_000, kind: 'capy', status: 'paused', identity: 'kiwi', reason: 'capy_rate_limited', detail: 'paused scan' });
  insert(env, rows);
  const first = await (await open(env)).text();
  const page1 = listed(first);
  assert.equal(page1.length, 50);
  assert.deepEqual(page1.slice(0, 3), ['Capy API paused paused scan', 'Sign-in approved sign-in', 'Scan failed old scan']);
  assert.equal(page1[3], 'Wake delivered wake 119');
  const second = await (await open(env, older(first).slice('/owner/logs'.length))).text();
  assert.equal(listed(second)[0], 'Wake delivered wake 72');
  assert.match(second, /Back to newest/);
  const third = await (await open(env, older(second).slice('/owner/logs'.length))).text();
  assert.equal(listed(third).length, 23);
  assert.equal(listed(third).at(-1), 'Wake delivered wake 0');
  assert.equal(older(third), undefined, 'the last page offers no older one');

  assert.deepEqual(listed(await (await open(env, '?profile=kiwi')).text()), ['Capy API paused paused scan', 'Sign-in approved sign-in', 'Scan failed old scan']);
  assert.deepEqual(listed(await (await open(env, '?kind=scan')).text()), ['Scan failed old scan']);
  assert.deepEqual(listed(await (await open(env, '?status=paused')).text()), ['Capy API paused paused scan']);
  assert.deepEqual(listed(await (await open(env, '?profile=kiwi&range=24h')).text()), ['Capy API paused paused scan', 'Sign-in approved sign-in']);
  assert.deepEqual(listed(await (await open(env, '?profile=kiwi&range=1h')).text()), ['Capy API paused paused scan']);
  const filtered = await (await open(env, '?kind=wake&range=7d')).text();
  assert.equal(listed(filtered).length, 50);
  assert.equal(older(filtered), '/owner/logs?kind=wake&range=7d&before=' + (70 + 1), 'paging keeps the filters');
  assert.match(await (await open(env, '?kind=health')).text(), /Nothing recorded that matches these filters in this time range\./);
});

test('profiles show their health and waiting wakes; uncertain and stuck writes are listed', async t => {
  const env = bridge(t, { OWNERSHIP_ENABLED: 'true', OWNERSHIP_NAMESPACE: 'org_fixture' }), now = Date.now();
  const html = await (await open(env)).text();
  assert.match(html, /<span class="name">Juno<\/span><span class="tag t-good">ok<\/span>/);
  assert.match(html, /<span class="name">Kiwi &amp; friends &lt;test&gt;<\/span>/);
  assert.match(html, /No write is uncertain or stuck\./);
  assert.match(html, /<a href="\/owner\/logs" aria-current="page">Logs<\/a>/);
  const operation = env.DB.raw.prepare('PRAGMA table_info(ownership_operations)').all().map(column => column.name);
  assert.ok(operation.includes('operation'));
  env.DB.raw.exec('PRAGMA ignore_check_constraints = ON; PRAGMA foreign_keys = OFF');
  const columns = name => env.DB.raw.prepare('PRAGMA table_info(' + name + ')').all().filter(c => c.notnull && c.dflt_value === null).map(c => c.name);
  const row = (table, values) => { const all = Object.fromEntries(columns(table).map(c => [c, typeof values[c] === 'undefined' ? (/_at$|epoch/.test(c) ? 1 : 'x') : values[c]]));
    Object.assign(all, values);
    env.DB.raw.prepare('INSERT INTO ' + table + ' (' + Object.keys(all).join(',') + ') VALUES (' + Object.keys(all).map(() => '?').join(',') + ')').run(...Object.values(all)); };
  row('ownership_operations', { id: 'op_uncertain', namespace: 'org_fixture', state: 'uncertain', resource_kind: 'thread', resource_id: 'jam_<1>', identity_id: 'kiwi', operation: 'message_send', created_at: now - 900_000, dispatched_at: now - 900_000 });
  row('ownership_operations', { id: 'op_stuck', namespace: 'org_fixture', state: 'dispatched', resource_kind: 'issue', resource_id: 'issue_2', identity_id: 'juno', operation: 'issue_update', created_at: now - 300_000, dispatched_at: now - 300_000 });
  row('ownership_operations', { id: 'op_fresh', namespace: 'org_fixture', state: 'dispatched', resource_kind: 'issue', resource_id: 'issue_3', identity_id: 'juno', operation: 'issue_update', created_at: now - 1_000, dispatched_at: now - 1_000 });
  env.DB.raw.prepare("INSERT INTO state (identity_id, key, value) VALUES ('kiwi', 'capy_pause_until', ?)").run(String(now + 600_000));
  const after = await (await open(env)).text();
  assert.match(after, /Write message_send<\/span><span class="tag t-wait">uncertain<\/span><\/div><span class="sub">Kiwi &amp; friends &lt;test&gt; · thread jam_&lt;1&gt; · sent /);
  assert.match(after, /Write issue_update<\/span><span class="tag t-wait">stuck<\/span>/);
  assert.doesNotMatch(after, /issue_3/, 'a write still within its answer time is not stuck');
  assert.match(after, /Capy calls paused until /);
  assert.match(after, /<a href="\/owner-recovery">Owner recovery<\/a>/);
});

test('scheduled runs delete entries older than fourteen days and keep at most 20,000', async t => {
  const env = environment(), now = Date.now();
  env.DB.raw.prepare("INSERT INTO state (key,value) VALUES ('capy_pause_until',?)").run(String(Number.MAX_SAFE_INTEGER));
  const statement = env.DB.raw.prepare("INSERT INTO gateway_log (at, kind, status) VALUES (?, 'wake', 'delivered')");
  env.DB.raw.exec('BEGIN');
  statement.run(now - 14 * DAY - 1);
  statement.run(now - 14 * DAY + 60_000);
  for (let n = 0; n < 20_010; n++) statement.run(now - 1000);
  env.DB.raw.exec('COMMIT');
  await tick(env, now);
  const count = () => env.DB.raw.prepare('SELECT count(*) AS n FROM gateway_log').get().n;
  assert.equal(count(), 20_000);
  assert.equal(env.DB.raw.prepare('SELECT min(id) AS id FROM gateway_log').get().id, 13, 'the oldest go first');
  env.DB.raw.exec('DELETE FROM gateway_log');
  statement.run(now - 14 * DAY - 1);
  statement.run(now - 14 * DAY + 60_000);
  await tick(env, now);
  assert.deepEqual(env.DB.raw.prepare('SELECT at FROM gateway_log').all().map(row => row.at), [now - 14 * DAY + 60_000]);
});

test('without any scheduled run, writing to the log prunes it every hundredth entry', async t => {
  // The default install has no cron trigger, so the log must stay bounded by its own writes.
  const env = bridge(t), now = Date.now();
  const statement = env.DB.raw.prepare("INSERT INTO gateway_log (at, kind, status) VALUES (?, 'wake', 'delivered')");
  env.DB.raw.exec('BEGIN');
  for (let n = 0; n < 5; n++) statement.run(now - 15 * DAY);
  for (let n = 0; n < 20_000; n++) statement.run(now - 1000);
  env.DB.raw.exec('COMMIT');
  const count = () => env.DB.raw.prepare('SELECT count(*) AS n FROM gateway_log').get().n;
  for (let n = 0; n < 94; n++) await logEvent(env, { kind: 'capy', status: 'error', reason: 'upstream_http_error' });
  assert.equal(count(), 20_099, 'nothing is pruned before the hundredth entry');
  await logEvent(env, { kind: 'capy', status: 'error', reason: 'upstream_http_error' });
  assert.equal(count(), 20_000);
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM gateway_log WHERE at <= ?').get(now - 14 * DAY).n, 0, 'old entries are gone');
  assert.equal(env.DB.raw.prepare('SELECT min(id) AS id FROM gateway_log').get().id, 101, 'the oldest go first');
  assert.equal(env.DB.raw.prepare('SELECT max(id) AS id FROM gateway_log').get().id, 20_100);
});

test('only known kinds and outcomes are recorded, with bounded labels, and without the table nothing breaks', async t => {
  const env = bridge(t);
  await logEvent(env, { kind: 'wake', status: 'not_a_status' });
  await logEvent(env, { kind: 'nope', status: 'ok' });
  await logEvent(env, { kind: 'scan', status: 'ok', reason: 'has spaces <x>', detail: 'd'.repeat(500) });
  const rows = env.DB.raw.prepare('SELECT kind, status, identity_id, reason, length(detail) AS n FROM gateway_log').all().map(row => ({ ...row }));
  assert.deepEqual(rows, [{ kind: 'scan', status: 'ok', identity_id: 'legacy', reason: null, n: 160 }]);
  env.DB.raw.exec('DROP TABLE gateway_log');
  await logEvent(env, { kind: 'scan', status: 'ok' });
  assert.equal((await open(env)).status, 200);
  assert.match(await (await open(env)).text(), /Apply <code>migrations\/0007-gateway-log.sql<\/code>/);
});

test('a delivered wake, a retried one and a refused one each leave one entry', async t => {
  const env = environment();
  env.DB.raw.prepare("INSERT INTO state (key,value) VALUES ('capy_pause_until',?)").run(String(Number.MAX_SAFE_INTEGER));
  const access = (await tokens(env)).body.access_token;
  const answers = [200, 503, 403];
  fakeChatGPT(t, record => record.json.type === 'verification' ? Response.json({ challenge: record.json.challenge }) : new Response(null, { status: answers.shift() }));
  const { id } = (await rpc(env, access, 'events/subscribe', { name: 'capy.issue.activity', arguments: { target: 'kiwi', scope: ['capy:accessible-projects'] },
    delivery: { mode: 'webhook', url: CALLBACK, secret: SECRET } })).body.result;
  const now = Date.now();
  for (const [n, source] of [[1, 'issue_1'], [2, 'issue_2'], [3, 'issue_3']]) await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO state (key, value) VALUES ('scan_lease', 'held-by-test')"),
    ...queue(env, { eventId: 'evt_' + n, name: 'capy.issue.activity', timestamp: new Date(now).toISOString(), data: { projectId: 'project_fixture' }, cursor: null }, source, [id], now - 100 + n, 'held-by-test')]);
  await deliver(env, () => Date.now());
  assert.deepEqual(env.DB.raw.prepare("SELECT status, reason, detail FROM gateway_log WHERE kind = 'wake' ORDER BY id").all().map(row => ({ ...row })), [
    { status: 'delivered', reason: 'http_200', detail: 'issue wake · attempt 1' },
    { status: 'retrying', reason: 'http_503', detail: 'issue wake · attempt 1' },
    { status: 'refused', reason: 'http_403', detail: 'issue wake · attempt 1' },
  ]);
});

test('an approval, a revoke and a form posted from another site are recorded with the profile and app only', async t => {
  const env = bridge(t);
  const request = (path, init = {}) => worker.fetch(new Request(ORIGIN + path, init), env);
  const s = await startSignIn(request, undefined, undefined, 'st', 'kiwi');
  const headers = { 'Cf-Access-Jwt-Assertion': await ownerJwt(env), Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' };
  const post = (fields, extra = {}) => request('/approve', { method: 'POST', headers: { ...headers, ...extra }, body: new URLSearchParams(fields) });
  const confirm = async fields => /name="confirm" value="([^"]+)"/.exec(await (await post(fields)).text())[1];
  await post({ code: s.pairing, identity_id: 'kiwi', confirm: await confirm({ code: s.pairing }) });
  const tokens = (await finishSignIn(request, s)).body;
  await post({ revoke: s.request, identity_id: 'kiwi', confirm: await confirm({ revoke: s.request }) });
  assert.equal((await post({ code: s.pairing }, { Origin: 'https://elsewhere.example' })).status, 403);
  const rows = env.DB.raw.prepare("SELECT kind, status, identity_id, reason, detail FROM gateway_log ORDER BY id").all().map(row => ({ ...row }));
  assert.deepEqual(rows, [
    { kind: 'signin', status: 'approved', identity_id: 'kiwi', reason: 'chatgpt', detail: 'approved from another browser or device' },
    { kind: 'signin', status: 'revoked', identity_id: 'kiwi', reason: 'chatgpt', detail: 'revoked by the owner' },
    { kind: 'signin', status: 'refused', identity_id: null, reason: 'other_origin', detail: 'an owner form posted from another site' },
  ]);
  const html = await (await open(env)).text();
  for (const value of [s.pairing, s.request, tokens.access_token, tokens.refresh_token, OWNER]) assert.equal(html.includes(value), false);
});

test('a scan Capy rate-limits is recorded as a pause and a failed scan; a quiet clean scan is not recorded', async t => {
  const env = environment(), access = (await tokens(env)).body.access_token, { capy } = fakeCapy(t);
  await rpc(env, access, 'events/subscribe', { name: 'capy.issue.activity', arguments: { target: 'kiwi', scope: ['capy:accessible-projects'] },
    delivery: { mode: 'webhook', url: CALLBACK, secret: SECRET } });
  const start = Date.now();
  await tick(env, start + 60_000);
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM gateway_log WHERE kind IN ('scan', 'capy')").get().n, 0);
  capy.fail = () => new Response(null, { status: 429, headers: { 'Retry-After': '150' } });
  await tick(env, start + 120_000);
  await tick(env, start + 180_000);
  const rows = env.DB.raw.prepare("SELECT kind, status, reason, detail FROM gateway_log WHERE kind IN ('scan', 'capy') ORDER BY id").all().map(row => ({ ...row }));
  const until = new Date(start + 120_000 + 150_000).toISOString().slice(11, 16);
  assert.deepEqual(rows, [
    { kind: 'capy', status: 'paused', reason: 'capy_rate_limited', detail: 'event scan · HTTP 429 · paused until ' + until + ' UTC' },
    { kind: 'scan', status: 'failed', reason: 'capy_rate_limited', detail: '0 checked · 0 woke' },
  ], 'the paused minute that follows asks nothing and records nothing');
});
