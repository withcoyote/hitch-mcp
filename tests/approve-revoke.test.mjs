// The owner's list of connections and revoking one. This file loads only the OAuth, approval and identity
// modules (not the Worker), so it runs without the MCP packages installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, setDatabaseClock } from './d1.mjs';
import { ORIGIN, REDIRECT, finishSignIn, startSignIn } from './worker-client.mjs';
import { approve } from '../src/approve.mjs';
import { authorize, continueAuthorization, grantOf, register, token as tokenEndpoint } from '../src/oauth.mjs';
import { resolveIdentityEnvironment } from '../src/identities.mjs';

const TEAM = 'https://team.cloudflareaccess.com', AUD = 'a'.repeat(64), OWNER = 'owner@example.com';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const access = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const published = { ...await crypto.subtle.exportKey('jwk', access.publicKey), kid: 'kid-1' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function ownerToken(claims = {}) {
  const seconds = Math.floor(Date.now() / 1000);
  const signed = part({ alg: 'RS256', kid: 'kid-1', typ: 'JWT' }) + '.' + part({ iss: TEAM, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 300, type: 'app', ...claims });
  return signed + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', access.privateKey, Buffer.from(signed))).toString('base64url');
}

// The routes these tests need, dispatched as the Worker does for them (no execution context, no test clock).
const routes = { 'POST /register': register, 'GET /authorize': authorize, 'GET /authorize/continue': continueAuthorization,
  'GET /approve': approve, 'POST /approve': approve, 'POST /token': tokenEndpoint };
const requestFor = env => (path, init = {}) => { const request = new Request(ORIGIN + path, init); return routes[request.method + ' ' + new URL(request.url).pathname](request, env); };

function bridge(t) {
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(String(url), TEAM + '/cdn-cgi/access/certs'); return Response.json({ keys: [published] }); });
  const env = { ...environment(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER, OAUTH_CLIENTS: 'chatgpt,claude', CAPY_KIWI_API_KEY: 'kiwi_test' };
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({
    juno: { name: 'Juno', credential_binding: 'CAPY_API_KEY', actor_id: env.ACTOR_ID, target: env.TARGET, project_ids: '*', enabled: true },
    kiwi: { name: 'Kiwi & friends <test>', credential_binding: 'CAPY_KIWI_API_KEY', actor_id: 'user_kiwi', target: 'kiwi',
      project_ids: ['project_01EXAMPLE00000000000000001'], enabled: true },
  });
  return env;
}
const headers = (jwt, origin = ORIGIN) => ({ ...(jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {}), ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/x-www-form-urlencoded' });
const open = async (env, jwt) => requestFor(env)('/approve', { headers: headers(jwt ?? await ownerToken()) });
const post = async (env, fields, { jwt, origin } = {}) => requestFor(env)('/approve', { method: 'POST',
  headers: headers(jwt ?? await ownerToken(), origin), body: new URLSearchParams(fields) });
const logs = t => { const seen = []; t.mock.method(console, 'log', line => { seen.push(JSON.parse(line)); }); return seen; };

// A sign-in that asked for `profile`, reviewed and confirmed by the owner on the page, then finished by the app.
async function connect(env, profile, redirect = REDIRECT, verifier = 'v'.repeat(50)) {
  const request = requestFor(env), s = await startSignIn(request, verifier, redirect, 'st', profile);
  const review = await (await post(env, { code: s.pairing })).text();
  const confirm = /name="confirm" value="([^"]+)"/.exec(review)[1];
  assert.match(await (await post(env, { code: s.pairing, identity_id: profile, confirm })).text(), /Approved/);
  return finishSignIn(request, s);
}
const refreshed = (env, s, refresh) => requestFor(env)('/token', { method: 'POST', body: new URLSearchParams({
  grant_type: 'refresh_token', refresh_token: refresh, client_id: s.clientId }) });
const count = (env, table, grant) => env.DB.raw.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE grant_id = ?').get(grant).n;
const bearer = value => new Request(ORIGIN + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + value } });
const revokeValue = (html, n = 0) => [...html.matchAll(/name="revoke" value="([^"]+)"/g)][n]?.[1];

test('approvals log a fixed-shape line naming only the outcome, the profile and the kind of app', async t => {
  const env = bridge(t), seen = logs(t);
  const juno = await connect(env, 'juno'), kiwi = await connect(env, 'kiwi', CLAUDE, 'w'.repeat(50));
  const approvals = seen.filter(line => line.event === 'approval');
  assert.deepEqual(approvals, [{ event: 'approval', approved: true, identity: 'juno', client: 'chatgpt' },
    { event: 'approval', approved: true, identity: 'kiwi', client: 'claude' }]);
  const text = JSON.stringify(seen);
  for (const secret of [juno.pairing, juno.request, juno.state, juno.redirect, juno.body.access_token, kiwi.pairing, kiwi.request, CLAUDE, OWNER]) {
    assert.equal(text.includes(secret), false, 'the log never names ' + secret);
  }
});

test('the owner page lists each live connection with its profile, app and dates, and no grant id in sight', async t => {
  const env = bridge(t);
  const empty = await (await open(env)).text();
  assert.match(empty, /No app is connected through this bridge right now/);
  const juno = await connect(env, 'juno'), kiwi = await connect(env, 'kiwi', CLAUDE, 'w'.repeat(50));
  // A connection whose tokens all expired is not live and is not listed.
  const stale = await connect(env, 'juno', REDIRECT, 'x'.repeat(50));
  env.DB.raw.prepare('UPDATE oauth_tokens SET expires_at = 1 WHERE grant_id = ?').run(stale.request);
  const response = await open(env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Referrer-Policy'), 'same-origin', 'its forms can be posted back');
  assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'; form-action 'self'/);
  const html = await response.text();
  assert.match(html, /<h2>Connections<\/h2>/);
  const today = new Date().toISOString().slice(0, 10), month = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  // Each profile is listed with its kind and reach, and each live connection under it with its app and dates.
  assert.match(html, new RegExp('<span class="name">Juno</span><span class="sub">Member · all projects available to this account</span></span><span class="count">1 connected</span></div>' +
    '<ul class="sublist"><li class="row"><span>ChatGPT · writes enabled<span class="sub"><span class="nw">Approved ' + today + '</span><span class="sep"> · </span><span class="nw">lasts until ' + month + '</span>'));
  assert.match(html, /<span class="name">Kiwi &amp; friends &lt;test&gt;<\/span><span class="sub">Member · 1 approved projects<\/span><\/span><span class="count">1 connected<\/span><\/div><ul class="sublist"><li class="row"><span>Claude · writes enabled/);
  assert.deepEqual(new Set([revokeValue(html, 0), revokeValue(html, 1)]), new Set([juno.request, kiwi.request]));
  assert.equal(revokeValue(html, 2), undefined, 'the expired connection is not listed');
  // A grant id appears only as the hidden value of a revoke form; no token ever appears.
  for (const grant of [juno.request, kiwi.request]) assert.equal(html.split(grant).length - 1, 1);
  for (const secret of [juno.body.access_token, juno.body.refresh_token, kiwi.body.access_token, 'kiwi_test', 'capy_test']) assert.equal(html.includes(secret), false);
  // The code field comes first, before the list of connections.
  assert.ok(html.indexOf('name="code"') < html.indexOf('<h2>Connections</h2>'));
});

test('a revoke post only shows the connection; nothing is revoked until the owner confirms that connection', async t => {
  const env = bridge(t), kiwi = await connect(env, 'kiwi', CLAUDE);
  const before = count(env, 'oauth_tokens', kiwi.request);
  const review = await post(env, { revoke: kiwi.request });
  assert.equal(review.status, 200);
  assert.equal(review.headers.get('Referrer-Policy'), 'same-origin');
  const html = await review.text();
  assert.match(html, /<h1>Revoke this connection\?<\/h1>/);
  assert.match(html, /<dt>Connection profile<\/dt><dd>Kiwi &amp; friends &lt;test&gt; — 1 approved projects<\/dd>/);
  assert.match(html, /<dt>Client app<\/dt><dd>Claude<\/dd>/);
  assert.match(html, /<input type="hidden" name="identity_id" value="kiwi">/);
  assert.equal(/name="confirm" value="([^"]+)"/.exec(html)[1], kiwi.request);
  assert.equal(count(env, 'oauth_tokens', kiwi.request), before, 'reviewing revokes nothing');
  assert.ok(await grantOf(bearer(kiwi.body.access_token), env));
  // A confirmation counts only for the connection shown, with the profile it was shown with.
  const other = await connect(env, 'juno', REDIRECT, 'w'.repeat(50));
  for (const [label, fields] of [['no profile', { revoke: kiwi.request, confirm: kiwi.request }],
    ['another profile', { revoke: kiwi.request, identity_id: 'juno', confirm: kiwi.request }],
    ['another connection\'s confirmation', { revoke: kiwi.request, identity_id: 'kiwi', confirm: other.request }],
    ['two confirmations', [['revoke', kiwi.request], ['identity_id', 'kiwi'], ['confirm', kiwi.request], ['confirm', kiwi.request]]]]) {
    assert.match(await (await post(env, fields)).text(), /Revoke this connection\?/, label);
    assert.equal(count(env, 'oauth_tokens', kiwi.request), before, label);
  }
  for (const fields of [{ revoke: 'grant_that_does_not_exist' }, { revoke: '' }, { revoke: 'x'.repeat(201) }, [['revoke', kiwi.request], ['revoke', other.request]]]) {
    assert.match(await (await post(env, fields)).text(), /That connection is not live/);
  }
  assert.equal(count(env, 'oauth_tokens', kiwi.request), before);
  assert.equal(count(env, 'oauth_tokens', other.request), 2);
});

test('confirming revokes that connection at once: its bearer, its refresh token and its grant stop working', async t => {
  const env = bridge(t), seen = logs(t);
  const first = await connect(env, 'kiwi', CLAUDE), kept = await connect(env, 'juno', REDIRECT, 'w'.repeat(50));
  // Renew once, so the connection also holds a spent-refresh marker.
  const renewed = await refreshed(env, first, first.body.refresh_token);
  assert.equal(renewed.status, 200);
  const current = await renewed.json();
  assert.equal(count(env, 'oauth_spent_refresh', first.request), 1);
  assert.ok(await grantOf(bearer(current.access_token), env));
  assert.ok(await resolveIdentityEnvironment(env, first.request));

  const review = await (await post(env, { revoke: first.request })).text();
  const done = await post(env, { revoke: first.request, identity_id: 'kiwi', confirm: /name="confirm" value="([^"]+)"/.exec(review)[1] });
  assert.equal(done.status, 200);
  const html = await done.text();
  assert.match(html, /<h1>Connection revoked<\/h1>/);
  assert.match(html, /<strong>Kiwi &amp; friends &lt;test&gt;<\/strong> through <strong>Claude<\/strong> is no longer connected/);
  assert.equal(html.includes(first.request), false);

  assert.equal(count(env, 'oauth_tokens', first.request), 0);
  assert.equal(count(env, 'oauth_spent_refresh', first.request), 0);
  assert.equal(count(env, 'oauth_grant_identities', first.request), 1, 'the profile mapping is kept; nothing reads it without a live token');
  assert.equal(await grantOf(bearer(current.access_token), env), null, 'the bearer no longer authorizes /mcp');
  assert.equal(await resolveIdentityEnvironment(env, first.request), null);
  assert.equal((await refreshed(env, first, current.refresh_token)).status, 400, 'the refresh token cannot renew it');
  assert.equal((await refreshed(env, first, first.body.refresh_token)).status, 400);
  // The other connection is untouched.
  assert.equal(count(env, 'oauth_tokens', kept.request), 2);
  assert.ok(await grantOf(bearer(kept.body.access_token), env));
  const listed = await (await open(env)).text();
  assert.equal(listed.includes(first.request), false);
  assert.equal(listed.includes(kept.request), true);

  assert.deepEqual(seen.filter(line => line.event === 'connection_revoked'), [{ event: 'connection_revoked', identity: 'kiwi', client: 'claude' }]);
  assert.equal(JSON.stringify(seen).includes(first.request), false, 'the log never names the grant');
  // Confirming again finds nothing live and revokes nothing more.
  assert.match(await (await post(env, { revoke: first.request, identity_id: 'kiwi', confirm: first.request })).text(), /That connection is not live/);
  assert.equal(seen.filter(line => line.event === 'connection_revoked').length, 1);
});

test('a revoke posted from another site is refused, even with the owner\'s login', async t => {
  const env = bridge(t), s = await connect(env, 'juno');
  for (const origin of ['https://evil.example', 'null', null]) {
    for (const fields of [{ revoke: s.request }, { revoke: s.request, identity_id: 'juno', confirm: s.request }]) {
      assert.equal((await post(env, fields, { origin })).status, 403, String(origin));
    }
  }
  assert.equal(count(env, 'oauth_tokens', s.request), 2);
  assert.ok(await grantOf(bearer(s.body.access_token), env));
});

test('anyone but the owner sees no connections and cannot revoke one', async t => {
  const env = bridge(t), s = await connect(env, 'juno');
  for (const jwt of ['', await ownerToken({ email: 'someone@example.com' }), await ownerToken({ aud: ['b'.repeat(64)] }),
    await ownerToken({ exp: Math.floor(Date.now() / 1000) - 5 })]) {
    const page = await requestFor(env)('/approve', { headers: headers(jwt || null) });
    assert.equal(page.status, 403);
    assert.equal((await page.text()).includes(s.request), false);
    for (const fields of [{ revoke: s.request }, { revoke: s.request, identity_id: 'juno', confirm: s.request }]) {
      assert.equal((await requestFor(env)('/approve', { method: 'POST', headers: headers(jwt || null), body: new URLSearchParams(fields) })).status, 403);
    }
  }
  assert.equal(count(env, 'oauth_tokens', s.request), 2);
});

test('a connection whose profile was disabled is still listed and can still be revoked', async t => {
  const env = bridge(t), s = await connect(env, 'kiwi');
  delete env.CAPY_KIWI_API_KEY;
  const html = await (await open(env)).text();
  assert.match(html, /a connection profile that is no longer available \(kiwi\)/);
  const review = await (await post(env, { revoke: s.request })).text();
  assert.match(review, /Revoke this connection\?/);
  assert.match(await (await post(env, { revoke: s.request, identity_id: 'kiwi', confirm: s.request })).text(), /Connection revoked/);
  assert.equal(count(env, 'oauth_tokens', s.request), 0);
});

test('a confirmation cannot outlive the owner\'s login while the revoke is written', async t => {
  let now = Math.ceil(Date.now() / 1000) * 1000;
  t.mock.method(Date, 'now', () => now);
  const env = bridge(t), s = await connect(env, 'juno');
  setDatabaseClock(env.DB, () => now);
  const jwt = await ownerToken({ exp: now / 1000 + 1 });
  const batch = env.DB.batch;
  env.DB.batch = list => { now += 1000; return batch(list); };
  const response = await post(env, { revoke: s.request, identity_id: 'juno', confirm: s.request }, { jwt });
  assert.doesNotMatch(await response.text(), /Connection revoked/);
  assert.equal(count(env, 'oauth_tokens', s.request), 2);
});
