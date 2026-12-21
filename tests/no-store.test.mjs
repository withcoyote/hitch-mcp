// The answers the router gives itself, outside any handler, are marked not to be stored, like the handlers' own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { approve, call, continueSignIn, ORIGIN, REDIRECT, registerClient, signIn, tokens } from './helpers.mjs';

const check = async (response, status, body) => {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  if (body) assert.deepEqual(await response.json(), body);
};

test('health answers are not stored, healthy or not', async () => {
  const healthy = await call(environment(), '/health');
  await check(healthy, 200);
  assert.equal((await healthy.json()).status, 'ok');
  await check(await call({ ...environment(), TARGET: 'Not A Target' }, '/health'), 503);
  await check(await call({ ...environment(), CAPY_API_KEY: '' }, '/health'), 503);
});

test('an unknown path, a wrong method and a handler that failed are not stored', async t => {
  await check(await call(environment(), '/nowhere'), 404, { error: 'not_found' });
  await check(await call(environment(), '/health', { method: 'POST' }), 405, { error: 'not_found' });
  await check(await call(environment(), '/mcp'), 405, { error: 'not_found' });
  t.mock.method(console, 'error', () => {});
  const broken = { ...environment(), DB: { prepare() { throw new Error('database gone'); }, batch() { throw new Error('database gone'); } } };
  await check(await call(broken, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }) }), 503, { error: 'service_unavailable' });
});

test('authorization redirects are not stored and pass on no referrer', async () => {
  const env = environment(), s = await signIn(env);
  await approve(env, s.pairing);
  const clientId = (await (await registerClient(env)).json()).client_id;
  for (const response of [await continueSignIn(env, s),
    await call(env, '/authorize?' + new URLSearchParams({ response_type: 'token', client_id: clientId, redirect_uri: REDIRECT, state: 'st' }))]) {
    assert.equal(response.status, 302);
    assert.match(response.headers.get('Location'), /[?&](code|error)=/);
    assert.deepEqual(['Cache-Control', 'Referrer-Policy', 'X-Content-Type-Options'].map(name => response.headers.get(name)), ['no-store', 'no-referrer', 'nosniff']);
  }
});

test('MCP refusals before the body is read are not stored', async () => {
  const env = environment(), access = (await tokens(env)).body.access_token;
  const headers = { Authorization: 'Bearer ' + access, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  for (const [status, init] of [[403, { headers: { ...headers, Origin: 'https://evil.example' }, body: '{}' }],
    [413, { headers: { ...headers, Origin: ORIGIN }, body: 'x'.repeat(1_500_001) }]]) {
    const response = await call(env, '/mcp', { method: 'POST', ...init });
    assert.equal(response.status, status);
    assert.deepEqual(['Cache-Control', 'X-Content-Type-Options'].map(name => response.headers.get(name)), ['private, no-store', 'nosniff']);
  }
});
