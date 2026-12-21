// The owner's picture of who is connected: the capybara in the band carries one rider for each live connection, and
// the one just approved drops in. It is drawn in the page from SVG and CSS alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { call, ORIGIN, signIn } from './helpers.mjs';
import { randomToken, sha256hex } from '../src/crypto.mjs';
import { CONTENT_SECURITY_POLICY, STYLE } from '../src/layout.mjs';

const TEAM = 'https://riders.cloudflareaccess.com', AUD = 'r'.repeat(64), OWNER = 'owner@example.com';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect', CLAUDE = 'https://claude.ai/api/mcp/auth_callback', OTHER = 'https://agents.example.org/oauth/callback';
const DAY = 86_400_000;
const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const published = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'riders-key' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt() {
  const seconds = Math.floor(Date.now() / 1000);
  const signed = part({ alg: 'RS256', kid: published.kid }) + '.' + part({ iss: TEAM, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 300 });
  return signed + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(signed))).toString('base64url');
}
function bridge(t, names = { heron: 'Heron', wren: 'Wren', otter: 'Otter' }) {
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(String(url), TEAM + '/cdn-cgi/access/certs'); return Response.json({ keys: [published] }); });
  const env = { ...environment(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER, OAUTH_CLIENTS: 'chatgpt,claude', OAUTH_REDIRECT_URIS: OTHER, SECOND_KEY: 'capy_second', THIRD_KEY: 'capy_third' };
  const keys = ['CAPY_API_KEY', 'SECOND_KEY', 'THIRD_KEY'];
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify(Object.fromEntries(Object.entries(names).map(([id, name], index) =>
    [id, { name, credential_binding: keys[index], actor_id: 'user_' + id, target: id, project_ids: '*', enabled: true }])));
  return env;
}
// A live connection: a client registered at one app's address, holding an unexpired token, approved for a profile.
async function connected(env, identity, redirect, approvedAt) {
  const grant = 'grant_' + randomToken(18), client = 'client_' + randomToken(18), at = Date.now();
  env.DB.raw.prepare('INSERT INTO oauth_clients (id,redirect_uris,created_at) VALUES (?,?,?)').run(client, JSON.stringify([redirect]), at);
  env.DB.raw.prepare('INSERT INTO oauth_tokens (hash,kind,client_id,grant_id,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(await sha256hex(randomToken()), 'access', client, grant, at, at + 3_600_000);
  env.DB.raw.prepare('INSERT INTO oauth_grant_identities (grant_id,identity_id,approved_at) VALUES (?,?,?)').run(grant, identity, approvedAt);
}
const ownerPage = async env => (await call(env, '/approve', { headers: { 'Cf-Access-Jwt-Assertion': await jwt() } })).text();
// The band a page draws, and the riders in it front to back: which kind, where its picture starts, its tooltip, and
// whether it is dropping in.
const KIND = { rb: 'bird', rr: 'robot', rf: 'frog' };
const band = html => /<div class="trace" data-s=(\w+)><svg class="sc" [^>]*>(.*?)<\/svg><\/div>/s.exec(html);
const riders = html => [...band(html)[2].matchAll(/<use href="#(r[brf])" x="(-?\d+)" y="(-?\d+)"( class="new")?><title>([^<]*)<\/title><\/use>/g)]
  .map(match => ({ kind: KIND[match[1]], x: Number(match[2]), y: Number(match[3]), dropping: Boolean(match[4]), title: match[5] }));
const said = html => riders(html).map(({ kind, title, dropping }) => ({ kind, title, dropping }));
// The riders pictured beside the connections in the list, top to bottom.
const listed = html => [...html.matchAll(/<li class="row"><span>([^<]*)<span class="sub">.*?<\/span><\/span><\/span><svg class="ri" viewBox="0 0 15 19" shape-rendering="crispEdges" aria-hidden="true"><use href="#(r[brf])" x="\d+" y="\d+"\/><\/svg><form /g)]
  .map(match => [KIND[match[2]], match[1]]);

test('the owner\'s page seats one rider for each live connection: the app chooses the kind, the tooltip names the profile, the longest approved sits in front', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'wren', CHATGPT, now - 2 * DAY);
  await connected(env, 'heron', CLAUDE, now - 9 * DAY);
  await connected(env, 'otter', OTHER, now - DAY);
  const html = await ownerPage(env), seated = riders(html);
  assert.deepEqual(said(html), [
    { kind: 'bird', title: 'Heron through Claude', dropping: false },
    { kind: 'robot', title: 'Wren through ChatGPT', dropping: false },
    { kind: 'frog', title: 'Otter through an app listed in OAUTH_REDIRECT_URIS', dropping: false },
  ]);
  // Each picture's own seat cell is 4, 10 and 5 cells in from its left edge, and the capybara faces left.
  assert.deepEqual(seated.map((rider, place) => rider.x + [4, 10, 5][place]), [28, 40, 52], 'front to back along the back');
  const [, state, picture] = band(html);
  assert.equal(state, 'quiet');
  assert.match(picture, /^<defs><g id="rb">(?:<path [^>]+\/>)+<\/g><g id="rr">(?:<path [^>]+\/>)+<\/g><g id="rf">(?:<path [^>]+\/>)+<\/g><\/defs>/, 'each kind is drawn once');
  assert.match(picture, /<g class="fer">(?:<path [^>]+\/>)+<use /, 'nobody dropped in, so the capybara does not dip');
  // The list is by profile, in the order the profiles are configured. Each connection shows the rider it has in the band.
  assert.deepEqual(listed(html), [['bird', 'Claude'], ['robot', 'ChatGPT'], ['frog', 'an app listed in OAUTH_REDIRECT_URIS']]);
  for (const id of ['rb', 'rr', 'rf']) assert.equal(html.split('id="' + id + '"').length, 2);
});

test('with nobody connected the capybara swims alone', async t => {
  const html = await ownerPage(bridge(t));
  assert.deepEqual(riders(html), []);
  assert.match(band(html)[2], /<g class="fer">(?:<path [^>]+\/>)+<\/g>/);
  assert.doesNotMatch(band(html)[2], /<text|<title>/);
  assert.deepEqual(listed(html), []);
});

test('five riders have seats: the newest five, and the band counts the rest', async t => {
  const env = bridge(t), now = Date.now();
  for (let index = 0; index < 8; index++) await connected(env, ['heron', 'wren', 'otter'][index % 3], [CHATGPT, CLAUDE][index % 2], now - (20 - index) * DAY);
  const html = await ownerPage(env), seated = riders(html);
  assert.equal(seated.length, 5);
  // Connections four to eight, the oldest of them in front. The first three, approved longest ago, are only counted.
  assert.deepEqual(seated.map(rider => rider.title), ['Heron through Claude', 'Wren through ChatGPT', 'Otter through Claude', 'Heron through ChatGPT', 'Wren through Claude']);
  assert.deepEqual(seated.map(rider => rider.kind), ['bird', 'robot', 'bird', 'robot', 'bird']);
  assert.match(band(html)[2], /<text x="66" y="9">\+3<\/text>/);
  assert.equal(listed(html).length, 8, 'the list still shows every connection');
});

test('a rider rests on the capybara\'s back wherever its seat falls, however many ride', async t => {
  const env = bridge(t), now = Date.now(), seats = new Map();
  for (let index = 0; index < 5; index++) {
    await connected(env, 'heron', CLAUDE, now - (9 - index) * DAY);
    const seated = riders(await ownerPage(env));
    assert.equal(seated.length, index + 1);
    assert.equal(new Set(seated.map(rider => rider.x)).size, index + 1, 'each has its own seat');
    // A bird's seat cell is 4 across and 7 down its picture, so x + 4 is the column it sits on and y + 7 the back's top row there.
    for (const rider of seated) { seats.set(rider.x + 4, rider.y + 7); assert.ok(rider.x + 4 >= 26 && rider.x + 4 <= 54, 'on the back, behind the ears and before the rump'); }
  }
  for (const [column, row] of seats) assert.ok(row >= 6 && row <= 9, 'column ' + column + ' meets the back at row ' + row);
});

test('a profile\'s name is escaped in its tooltip', async t => {
  const env = bridge(t, { heron: 'Kiwi & <b>friends</b> "crew"', wren: 'Wren' });
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const html = await ownerPage(env);
  assert.deepEqual(riders(html).map(rider => rider.title), ['Kiwi &amp; &lt;b&gt;friends&lt;/b&gt; &quot;crew&quot; through Claude']);
  assert.doesNotMatch(band(html)[2], /<b>|friends<\/b>/);
});

test('after an approval the riders already aboard stay seated and the one just approved drops in, with or without the sign-in\'s own browser', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'heron', CLAUDE, now - 3 * DAY);
  for (const sameBrowser of [false, true]) {
    const s = await signIn(env, undefined, CHATGPT);
    const headers = { 'Cf-Access-Jwt-Assertion': await jwt(), Origin: ORIGIN, ...(sameBrowser ? { Cookie: s.cookie } : {}) };
    const review = await (await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing }) })).text();
    assert.deepEqual(riders(review), [], 'the review shows no riders');
    assert.doesNotMatch(review, /<defs>/);
    const done = await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing, identity_id: 'wren', confirm: /name="confirm" value="([^"]+)"/.exec(review)[1] }) });
    const html = await done.text();
    assert.match(html, /<h1>Approved<\/h1>/);
    assert.equal(/<meta http-equiv="refresh"/.test(html), sameBrowser);
    assert.equal(band(html)[1], 'steady');
    assert.deepEqual(said(html), [{ kind: 'bird', title: 'Heron through Claude', dropping: false }, { kind: 'robot', title: 'Wren through ChatGPT', dropping: true }]);
    assert.match(band(html)[2], /<g class="fer hit">/, 'the capybara dips as the rider lands');
    assert.equal(done.headers.get('Content-Security-Policy'), CONTENT_SECURITY_POLICY);
    assert.doesNotMatch(html, /<script|\son[a-z]+=|\sstyle=|<image|<animate|<set\b/i, 'no script, inline style or SVG animation element');
  }
});

test('an approval still answers Approved when the list of connections cannot be read for the picture', async t => {
  const env = bridge(t);
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const s = await signIn(env, undefined, CHATGPT), headers = { 'Cf-Access-Jwt-Assertion': await jwt(), Origin: ORIGIN };
  const review = await (await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing }) })).text();
  const prepare = env.DB.prepare;
  let failed = 0;
  // From here the query behind the list fails, as a database error after the approval was written would.
  env.DB.prepare = sql => { if (/^SELECT t\.grant_id, gi\.identity_id/.test(sql)) { failed++; return { bind: () => ({ all: async () => { throw new Error('unavailable'); } }) }; } return prepare(sql); };
  const done = await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing, identity_id: 'wren', confirm: /name="confirm" value="([^"]+)"/.exec(review)[1] }) });
  assert.equal(done.status, 200);
  assert.equal(failed, 1);
  const html = await done.text();
  assert.match(html, /<h1>Approved<\/h1>/);
  assert.deepEqual(riders(html).map(rider => [rider.title, rider.dropping]), [['Wren through ChatGPT', true]], 'the new rider alone');
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_requests WHERE approved = 1').get().n, 1);
});

test('a connection approved within the last minute drops in on the owner\'s page; an older one is seated', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'heron', CLAUDE, now - 61_000);
  await connected(env, 'otter', CHATGPT, now - 5_000);
  assert.deepEqual(riders(await ownerPage(env)).map(rider => [rider.title, rider.dropping]), [['Heron through Claude', false], ['Otter through ChatGPT', true]]);
});

test('pages that are not the owner\'s list or an approval draw no riders: the person connecting learns nothing about other connections', async t => {
  const env = bridge(t);
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const waiting = (await signIn(env, undefined, CHATGPT)).html;
  for (const html of [waiting, await (await call(env, '/approve')).text(), await (await call(env, '/owner/logs', { headers: { 'Cf-Access-Jwt-Assertion': await jwt() } })).text()]) {
    assert.ok(band(html), 'the band is still there');
    assert.deepEqual(riders(html), []);
    assert.doesNotMatch(html, /<defs>|href="#r|class="ri"|Heron through/);
  }
});

test('the drop is CSS alone in whole cells, ends on the seat before the page moves on, and stops when reduced motion is asked for', () => {
  assert.match(STYLE, /\.sc \.new\{animation:drop 1s step-end \.3s backwards\}/);
  const drop = /@keyframes drop\{((?:\d+%\{transform:translateY\(-\d+px\)\})+)\}/.exec(STYLE)[1];
  const falls = [...drop.matchAll(/(\d+)%\{transform:translateY\(-(\d+)px\)\}/g)].map(frame => [Number(frame[1]), Number(frame[2])]);
  assert.deepEqual(falls[0], [0, 40], 'it starts above the band, which is 40 cells tall, so unseen');
  for (let frame = 1; frame < falls.length; frame++) assert.ok(falls[frame][0] > falls[frame - 1][0] && falls[frame][1] < falls[frame - 1][1], 'each step is lower than the last');
  assert.ok(falls.at(-1)[0] < 100 && falls.at(-1)[1] === 1, 'no closing frame: it ends on the seat the page draws it in');
  assert.match(STYLE, /\.sc \.hit\{animation:dip \.25s step-end 1\.3s\}\n@keyframes dip\{0%\{transform:translateY\(1px\)\}\}/, 'the capybara dips as the drop ends, at .3 + 1 seconds');
  assert.ok(.3 + 1 + .25 < 2, 'all of it is over before the same-browser page moves on after two seconds');
  assert.match(STYLE, /\.ri\{flex:none;order:-1;/, 'the list shows a connection\'s rider first in its row');
  assert.match(STYLE, /@media \(prefers-reduced-motion:reduce\)\{\*,::before,::after\{animation:none!important;transition:none!important\}\}$/);
});
