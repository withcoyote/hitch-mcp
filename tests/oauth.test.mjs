import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { approve, approvedCode, call, ORIGIN, REDIRECT, registerClient, rpc, rpcRequest, signIn, tokens } from './helpers.mjs';
import { MAX_CLIENTS } from '../src/oauth.mjs';

test('publishes the discovery documents ChatGPT reads', async () => {
  const env = environment();
  const resource = await (await call(env, '/.well-known/oauth-protected-resource')).json();
  assert.deepEqual([resource.resource, resource.authorization_servers], [ORIGIN + '/mcp', [ORIGIN]]);
  const server = await (await call(env, '/.well-known/oauth-authorization-server')).json();
  assert.equal(server.issuer, ORIGIN);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  assert.equal(server.authorization_response_iss_parameter_supported, true);
});

test('registers only clients that redirect to ChatGPT', async () => {
  const env = environment();
  for (const bad of ['https://evil.example/cb', 'https://chatgpt.com.evil.example/connector_platform_oauth_redirect', 'http://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com/connector_platform_oauth_redirect?x=1', 'https://chatgpt.com/other']) {
    assert.equal((await registerClient(env, bad)).status, 400, bad);
  }
  assert.equal((await registerClient(env)).status, 201);
  assert.equal((await registerClient(env, 'https://chatgpt.com/connector/oauth/cb_123')).status, 201);
});

test('unused clients make room for new ones; clients in use are kept', async () => {
  const env = environment();
  const first = (await (await registerClient(env)).json()).client_id;
  for (let i = 0; i < MAX_CLIENTS + 2; i++) assert.equal((await registerClient(env)).status, 201);
  const ids = env.DB.raw.prepare('SELECT id FROM oauth_clients').all().map(r => r.id);
  assert.equal(ids.length, MAX_CLIENTS);
  assert.equal(ids.includes(first), false, 'the oldest unused client was dropped');
  await env.DB.prepare('UPDATE oauth_clients SET created_at = 1').run();
  await registerClient(env);
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_clients').get().n, 1, 'unused clients expire after ten minutes');
});

test('refuses registration only when every client slot is in use', async () => {
  const env = environment();
  for (let i = 0; i < MAX_CLIENTS; i++) {
    const id = (await (await registerClient(env)).json()).client_id;
    await env.DB.prepare("INSERT INTO oauth_tokens (hash, kind, client_id, grant_id, created_at, expires_at) VALUES (?, 'refresh', ?, 'g', 1, ?)").bind('h' + i, id, Date.now() + 60_000).run();
    await env.DB.prepare("INSERT OR IGNORE INTO oauth_grant_identities (grant_id,identity_id,approved_at) VALUES ('g','legacy',1)").run();
  }
  assert.equal((await registerClient(env)).status, 429);
});

test('an unknown client or redirect address is shown a page, never redirected', async () => {
  const env = environment();
  const { clientId } = await signIn(env);
  for (const query of ['client_id=nope&redirect_uri=' + encodeURIComponent(REDIRECT), 'client_id=' + clientId + '&redirect_uri=' + encodeURIComponent('https://evil.example/cb')]) {
    const response = await call(env, '/authorize?response_type=code&' + query);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Location'), null);
  }
});

test('nothing is issued until the owner approves the pairing code', async () => {
  const env = environment();
  const s = await signIn(env);
  const waiting = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
  assert.equal(waiting.status, 200);
  assert.match(await waiting.text(), /Pairing code/);
  await approve(env, s.pairing);
  const done = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
  assert.equal(done.status, 302);
  const location = new URL(done.headers.get('Location'));
  assert.equal(location.origin + location.pathname, REDIRECT);
  assert.deepEqual([location.searchParams.get('state'), location.searchParams.get('iss')], ['st-1', ORIGIN]);
  assert.ok(location.searchParams.get('code'));
});

test('an approval cannot be collected from another browser, or twice', async () => {
  const env = environment();
  const s = await signIn(env);
  await approve(env, s.pairing);
  const stranger = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: '__Host-bridge_signin=' + 'x'.repeat(43) } });
  assert.equal(stranger.status, 200);
  assert.equal((await call(env, '/authorize/continue?request=' + s.request)).status, 200);
  assert.equal((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } })).status, 302);
  assert.equal((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } })).status, 200);
});

test('the sign-in cookie is a host-only __Host- cookie, and only that name continues a sign-in', async () => {
  const env = environment(), s = await signIn(env);
  const attributes = s.headers.get('Set-Cookie').split(/;\s*/);
  assert.match(attributes[0], /^__Host-bridge_signin=[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(attributes.slice(1).filter(part => /^(Path|Domain|Secure)\b/i.test(part)), ['Path=/', 'Secure']);
  await approve(env, s.pairing);
  const subdomain = 'bridge_signin=' + s.cookie.split('=')[1];
  assert.equal((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: subdomain } })).status, 200);
  assert.equal((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } })).status, 302);
});

test('a sign-in request expires after ten minutes', async () => {
  const env = environment();
  const s = await signIn(env);
  await approve(env, s.pairing);
  await env.DB.prepare('UPDATE oauth_requests SET expires_at = 1').run();
  const late = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
  assert.equal(late.status, 200);
  assert.match(await late.text(), /expired/);
});

test('holds five pending sign-ins: the oldest unapproved one makes room, approved ones are kept', async () => {
  const env = environment();
  const started = [];
  for (let i = 0; i < 5; i++) started.push(await signIn(env));
  await signIn(env);
  const codes = env.DB.raw.prepare('SELECT pairing_code FROM oauth_requests').all().map(r => r.pairing_code);
  assert.equal(codes.length, 5);
  assert.equal(codes.includes(started[0].pairing), false);
  await env.DB.prepare('UPDATE oauth_requests SET approved = 1').run();
  const clientId = (await (await registerClient(env)).json()).client_id;
  const response = await call(env, '/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }));
  assert.equal(new URL(response.headers.get('Location')).searchParams.get('error'), 'temporarily_unavailable');
});

test('exchanges the code once, with the right verifier only', async () => {
  const env = environment();
  const good = await tokens(env);
  assert.equal(good.body.token_type, 'Bearer');
  assert.ok(good.body.access_token && good.body.refresh_token);
  const replay = await call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: good.code, code_verifier: good.verifier, client_id: good.clientId, redirect_uri: REDIRECT }) });
  assert.equal(replay.status, 400);

  const s = await signIn(env, 'w'.repeat(50));
  await approve(env, s.pairing);
  const code = new URL((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } })).headers.get('Location')).searchParams.get('code');
  const wrong = await call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: 'z'.repeat(50), client_id: s.clientId, redirect_uri: REDIRECT }) });
  assert.equal((await wrong.json()).error, 'invalid_grant');
});

test('a redirect address with an empty query or fragment is not registered', async () => {
  for (const suffix of ['?', '#']) {
    assert.equal((await registerClient(environment(), REDIRECT + suffix)).status, 400, suffix);
    const listed = { ...environment(), OAUTH_REDIRECT_URIS: 'https://client.example/cb' + suffix };
    assert.equal((await registerClient(listed, 'https://client.example/cb')).status, 400, 'listed ' + suffix);
  }
});

test('a PKCE verifier outside RFC 7636 redeems nothing, even when it matches the challenge', async () => {
  const env = environment();
  for (const verifier of ['', 'v'.repeat(42), 'v'.repeat(129), 'v'.repeat(49) + '+']) {
    const s = await signIn(env, verifier);
    await approve(env, s.pairing);
    const code = new URL((await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } })).headers.get('Location')).searchParams.get('code');
    const response = await call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code,
      code_verifier: verifier, client_id: s.clientId, redirect_uri: REDIRECT }) });
    assert.deepEqual([response.status, (await response.json()).error], [400, 'invalid_grant'], JSON.stringify(verifier));
  }
  assert.ok((await tokens(env, 'v'.repeat(43))).body.access_token);
});

test('the bearer scheme is matched without regard to case', async () => {
  const env = environment(), { body } = await tokens(env);
  for (const scheme of ['bearer', 'BEARER']) {
    const init = rpcRequest(body.access_token, 'tools/list');
    const response = await call(env, '/mcp', { ...init, headers: { ...init.headers, Authorization: scheme + ' ' + body.access_token } });
    assert.equal(response.status, 200, scheme);
  }
});

test('the MCP endpoint refuses callers without a live token and tells them where to sign in', async () => {
  const env = environment();
  const anonymous = await rpc(env, null, 'tools/list');
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('WWW-Authenticate'), /resource_metadata="https:\/\/bridge\.example\/\.well-known\/oauth-protected-resource"/);
  assert.equal((await rpc(env, 'A'.repeat(43), 'tools/list')).status, 401);
  const { body } = await tokens(env);
  assert.equal((await rpc(env, body.access_token, 'tools/list')).status, 200);
  await env.DB.prepare("UPDATE oauth_tokens SET expires_at = 1 WHERE kind = 'access'").run();
  assert.equal((await rpc(env, body.access_token, 'tools/list')).status, 401);
});

test('does not store tokens, codes or the browser secret in readable form', async () => {
  const env = environment();
  const t = await tokens(env);
  const dump = JSON.stringify(['oauth_tokens', 'oauth_requests', 'oauth_clients'].map(name => env.DB.raw.prepare('SELECT * FROM ' + name).all()));
  for (const secret of [t.body.access_token, t.body.refresh_token, t.code, t.cookie.split('=')[1]]) assert.equal(dump.includes(secret), false);
});

test('code exchange races have one winner; concurrent refresh reuse revokes the winning family', async () => {
  const env = environment();
  const s = await approvedCode(env), { code } = s;
  const exchange = () => call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.clientId, redirect_uri: REDIRECT }) });
  const first = await Promise.all([exchange(), exchange(), exchange()]);
  assert.deepEqual(first.map(r => r.status).sort(), [200, 400, 400]);
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_tokens').get().n, 2);
  const winner = await first.find(r => r.status === 200).json();
  const refresh = () => call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: winner.refresh_token, client_id: s.clientId }) });
  const second = await Promise.all([refresh(), refresh(), refresh()]);
  assert.deepEqual(second.map(r => r.status).sort(), [200, 400, 400]);
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_tokens').get().n, 0);
  const renewed = await second.find(r => r.status === 200).json();
  assert.equal((await rpc(env, renewed.access_token, 'tools/list')).status, 401, 'a losing refresh is a replay and revokes the family');
  assert.equal((await rpc(env, winner.access_token, 'tools/list')).status, 401);
});

test('a failed write during an exchange leaves the code and the refresh token usable', async t => {
  const env = environment();
  const s = await approvedCode(env), { code } = s;
  const exchange = body => call(env, '/token', { method: 'POST', body: new URLSearchParams(body) });
  const byCode = { grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.clientId, redirect_uri: REDIRECT };
  const batch = env.DB.batch;
  env.DB.batch = async () => { throw new Error('storage unavailable'); };
  assert.equal((await exchange(byCode)).status, 503);
  env.DB.batch = batch;
  const issued = await (await exchange(byCode)).json();
  assert.ok(issued.refresh_token);
  const byRefresh = { grant_type: 'refresh_token', refresh_token: issued.refresh_token, client_id: s.clientId };
  env.DB.batch = async () => { throw new Error('storage unavailable'); };
  assert.equal((await exchange(byRefresh)).status, 503);
  env.DB.batch = batch;
  assert.equal((await rpc(env, issued.access_token, 'tools/list')).status, 200, 'the old access token still works');
  assert.equal((await exchange(byRefresh)).status, 200);
});

test('an exchange that committed still answers when the database fails straight afterwards', async () => {
  const env = environment();
  const s = await approvedCode(env), { code } = s;
  const exchange = body => call(env, '/token', { method: 'POST', body: new URLSearchParams(body) });
  const { batch, prepare } = env.DB;
  const failAfterCommit = () => {
    env.DB.batch = async statements => {
      const results = await batch(statements);
      env.DB.prepare = () => { throw new Error('storage unavailable'); };
      return results;
    };
  };
  const restore = () => Object.assign(env.DB, { batch, prepare });

  failAfterCommit();
  const first = await exchange({ grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.clientId, redirect_uri: REDIRECT });
  restore();
  assert.equal(first.status, 200);
  const issued = await first.json();
  assert.equal((await rpc(env, issued.access_token, 'tools/list')).status, 200);

  const byRefresh = token => ({ grant_type: 'refresh_token', refresh_token: token, client_id: s.clientId });
  failAfterCommit();
  const second = await exchange(byRefresh(issued.refresh_token));
  restore();
  assert.equal(second.status, 200);
  const renewed = await second.json();
  assert.equal((await rpc(env, renewed.access_token, 'tools/list')).status, 200);
  assert.equal((await rpc(env, issued.access_token, 'tools/list')).status, 401);
  assert.equal((await exchange(byRefresh(issued.refresh_token))).status, 400);
  assert.equal((await exchange(byRefresh(renewed.refresh_token))).status, 400, 'replaying the old refresh revoked its descendants');
  assert.equal((await rpc(env, renewed.access_token, 'tools/list')).status, 401);
});

test('an exchange whose code or refresh token is spent before it commits is refused and writes nothing', async () => {
  const env = environment();
  const s = await approvedCode(env), { code } = s;
  const exchange = body => call(env, '/token', { method: 'POST', body: new URLSearchParams(body) });
  const count = () => env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_tokens').get().n;
  const { batch } = env.DB;
  const spendFirst = sql => { env.DB.batch = statements => { env.DB.raw.exec(sql); return batch(statements); }; };

  const byCode = { grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.clientId, redirect_uri: REDIRECT };
  spendFirst('DELETE FROM oauth_requests WHERE code_hash IS NOT NULL');
  const late = await exchange(byCode);
  env.DB.batch = batch;
  assert.equal(late.status, 400);
  assert.equal((await late.json()).error, 'invalid_grant');
  assert.equal(count(), 0);

  const { clientId, body: issued } = await tokens(env);
  spendFirst("DELETE FROM oauth_tokens WHERE kind = 'refresh'");
  const lateRefresh = await exchange({ grant_type: 'refresh_token', refresh_token: issued.refresh_token, client_id: clientId });
  env.DB.batch = batch;
  assert.equal(lateRefresh.status, 400);
  assert.equal((await lateRefresh.json()).error, 'invalid_grant');
  assert.equal(count(), 1);
  assert.equal((await rpc(env, issued.access_token, 'tools/list')).status, 200, 'the loser does not retire the access token');
});

test('refuses oversized bodies before parsing them', async () => {
  const env = environment();
  const { body } = await tokens(env);
  const big = 'x'.repeat(70_000);
  assert.equal((await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [REDIRECT], pad: big }) })).status, 400);
  assert.equal((await call(env, '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: big }) })).status, 413);
  const mcp = await call(env, '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + body.access_token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(1_600_000) } }) });
  assert.equal(mcp.status, 413);
});

// One Worker for two agents: the sign-in page asks which connection is wanted; the owner still approves it.
const twoAgents = () => {
  const env = { ...environment(), JUNO_CAPY_KEY: 'capy_test_juno', WILLOW_CAPY_KEY: 'capy_test_willow' };
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({
    juno: { name: 'Juno', credential_binding: 'JUNO_CAPY_KEY', actor_id: 'user_juno', target: 'juno', project_ids: '*', enabled: true },
    willow: { name: 'Willow <agent>', nickname: 'Wil', credential_binding: 'WILLOW_CAPY_KEY', actor_id: 'user_willow', target: 'willow',
      project_ids: ['project_01EXAMPLE00000000000000001'], enabled: true },
  });
  return env;
};
const signInQuery = async (env, extra = {}) => {
  const clientId = (await (await registerClient(env)).json()).client_id;
  return new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'st-1',
    code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', resource: ORIGIN + '/mcp', ...extra });
};
const pendingRows = env => env.DB.raw.prepare('SELECT requested_identity_id FROM oauth_requests').all().map(row => row.requested_identity_id);

test('with several enabled profiles the sign-in page first asks how to connect, and stores nothing until asked', async () => {
  const env = twoAgents(), query = await signInQuery(env);
  const shown = await call(env, '/authorize?' + query);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get('Set-Cookie'), null);
  assert.equal(shown.headers.get('Cache-Control'), 'no-store');
  assert.match(shown.headers.get('Content-Security-Policy'), /default-src 'none'/);
  const html = await shown.text();
  assert.match(html, /<h1>Choose how to connect<\/h1>/);
  assert.match(html, /<a href="[^"]*profile=juno">Juno<\/a> — all projects available to this account/);
  assert.match(html, /<a href="[^"]*profile=willow">Willow &lt;agent&gt;<\/a> \(Wil\) — 1 approved projects/);
  assert.equal(/capy_test_|user_juno|project_01EXAMPLE/.test(html), false, 'no key, actor or project id is shown');
  // Each choice carries the original request unchanged.
  const link = new URLSearchParams(/href="\/authorize\?([^"]+profile=willow)"/.exec(html)[1].replaceAll('&amp;', '&'));
  for (const [name, value] of query) assert.equal(link.get(name), value, name);
  assert.deepEqual(pendingRows(env), []);
});

test('picker links escape hostile query values and carry them back unchanged', async () => {
  const env = twoAgents(), hostile = '"><script>alert(1)</script>&x=1\'<b>';
  const query = await signInQuery(env, { state: hostile });
  const html = await (await call(env, '/authorize?' + query)).text();
  for (const markup of ['<script>', '</script>', '<b>', '"><s']) assert.equal(html.includes(markup), false, markup);
  const links = [...html.matchAll(/<a href="([^"]*)">/g)].map(match => match[1]);
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.equal(/[<>"']|&(?!amp;)/.test(link), false, link);
    const back = new URLSearchParams(link.replaceAll('&amp;', '&').split('?')[1]);
    assert.equal(back.get('state'), hostile);
    assert.equal(back.get('x'), null, 'an ampersand in a value starts no new parameter');
    for (const [name, value] of query) assert.equal(back.get(name), value, name);
  }
  const followed = await call(env, links[1].replaceAll('&amp;', '&'));
  assert.equal(followed.status, 200);
  assert.ok(followed.headers.get('Set-Cookie'));
  assert.deepEqual(env.DB.raw.prepare('SELECT state, requested_identity_id FROM oauth_requests').all().map(row => ({ ...row })),
    [{ state: hostile, requested_identity_id: 'willow' }]);
});

test('the picker never appears for a request that fails the usual checks', async () => {
  const env = twoAgents();
  const unknown = await call(env, '/authorize?response_type=code&client_id=nope&redirect_uri=' + encodeURIComponent(REDIRECT));
  assert.doesNotMatch(await unknown.text(), /Choose how to connect/);
  for (const bad of [{ response_type: 'token' }, { code_challenge_method: 'plain' }, { resource: 'https://evil.example/mcp' }, { state: 's'.repeat(2049) }]) {
    const response = await call(env, '/authorize?' + await signInQuery(env, bad));
    assert.equal(response.status, 302, JSON.stringify(Object.keys(bad)));
    assert.ok(new URL(response.headers.get('Location')).searchParams.get('error'));
  }
  assert.deepEqual(pendingRows(env), []);
});

test('a chosen connection is stored with the pending sign-in and named on the waiting page', async () => {
  const env = twoAgents(), s = await signIn(env, undefined, undefined, undefined, 'willow');
  assert.equal(s.requested, 'willow');
  assert.match(s.html, /You asked to connect as <strong>Willow &lt;agent&gt;<\/strong>/);
  assert.match(s.html, /Approving the connection you asked for lets that app read and change Capy data as <strong>Willow &lt;agent&gt;<\/strong>, in 1 approved projects\./);
  assert.doesNotMatch(s.html, /every project that key can reach/, 'a project-limited choice is not described as the whole key');
  assert.match(s.html, /Pairing code/);
  assert.deepEqual(pendingRows(env), ['willow']);
  const again = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
  assert.match(await again.text(), /You asked to connect as <strong>Willow &lt;agent&gt;<\/strong>/);
  // The choice alone grants nothing: only the owner's approval binds a profile.
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
  assert.equal(env.DB.raw.prepare('SELECT approved FROM oauth_requests').get().approved, 0);
});

test('an unknown, disabled, repeated or keyless profile choice is refused with the picker again', async () => {
  const env = twoAgents(), entries = JSON.parse(env.BRIDGE_IDENTITIES_JSON);
  entries.juno.enabled = false;
  const { nickname, ...rest } = entries.willow, third = { ...rest, name: 'Third', credential_binding: 'THIRD_CAPY_KEY' };
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({ ...entries, third, spare: { ...third, name: 'Spare', credential_binding: 'SPARE_CAPY_KEY' } });
  env.SPARE_CAPY_KEY = 'capy_test_spare';
  for (const asked of [['missing'], ['juno'], ['third'], ['willow', 'spare'], ['legacy'], ['']]) {
    const query = await signInQuery(env);
    for (const value of asked) query.append('profile', value);
    const response = await call(env, '/authorize?' + query);
    assert.equal(response.status, 400, asked.join());
    assert.equal(response.headers.get('Set-Cookie'), null);
    const html = await response.text();
    assert.match(html, /That connection is not available here/);
    assert.doesNotMatch(html, /Juno|Third/, 'a disabled or keyless profile is not offered');
    assert.match(html, /profile=willow/);
  }
  assert.deepEqual(pendingRows(env), []);
});

test('legacy and single-profile installs show no picker and store no choice, whatever the query says', async () => {
  const single = twoAgents(), entries = JSON.parse(single.BRIDGE_IDENTITIES_JSON);
  entries.juno.enabled = false; single.BRIDGE_IDENTITIES_JSON = JSON.stringify(entries);
  for (const env of [environment(), single]) {
    const response = await call(env, '/authorize?' + await signInQuery(env, { profile: 'juno' }));
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('Set-Cookie'));
    const html = await response.text();
    assert.doesNotMatch(html, /Choose how to connect|You asked to connect as/);
    assert.match(html, /Pairing code/);
    assert.deepEqual(pendingRows(env), [null]);
  }
});
