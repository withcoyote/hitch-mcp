// Both source and bundled Worker tests use these requests. Keep this module independent of src/.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const ORIGIN = 'https://bridge.example';
export const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const challengeFor = verifier => createHash('sha256').update(verifier).digest('base64url');

export function executionContext() {
  const pending = [];
  const ctx = Object.freeze({ waitUntil(promise) { pending.push(Promise.resolve(promise)); },
    passThroughOnException() {}, props: Object.freeze({}) });
  return { ctx, pending };
}

export async function register(request, redirect = REDIRECT, ...otherRedirects) {
  return request('/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [redirect, ...otherRedirects] }) });
}

// A client may name the connection it wants with `profile`; the owner still chooses the profile when approving.
export async function startSignIn(request, verifier = 'v'.repeat(50), redirect = REDIRECT, state = 'st-1', profile) {
  const registered = await register(request, redirect);
  assert.equal(registered.status, 201, redirect);
  const clientId = (await registered.json()).client_id;
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, state,
    code_challenge: challengeFor(verifier), code_challenge_method: 'S256', resource: ORIGIN + '/mcp', ...(profile === undefined ? {} : { profile }) });
  const started = await request('/authorize?' + query);
  assert.equal(started.status, 200);
  const picked = profile;
  const cookie = started.headers.get('Set-Cookie').split(';')[0];
  const html = await started.text();
  const pairing = /<span class="code">([A-Z2-9]{4})<i>-<\/i>([A-Z2-9]{4})<\/span>/.exec(html).slice(1).join('');
  const requestId = /request=([A-Za-z0-9_-]+)/.exec(html)[1];
  return { clientId, cookie, pairing, request: requestId, verifier, html, redirect, state, headers: started.headers,
    requested: picked };
}

export const continueLogin = (request, s) => request('/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
export const exchange = (request, s, code) => request('/token', { method: 'POST', body: new URLSearchParams({
  grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.clientId, redirect_uri: s.redirect }) });

export async function finishSignIn(request, s) {
  const redirected = await continueLogin(request, s);
  assert.equal(redirected.status, 302);
  const destination = new URL(redirected.headers.get('Location'));
  assert.equal(destination.origin + destination.pathname, s.redirect);
  assert.equal(destination.searchParams.get('state'), s.state);
  const code = destination.searchParams.get('code');
  const exchanged = await exchange(request, s, code);
  assert.equal(exchanged.status, 200);
  const body = await exchanged.json();
  assert.ok(body.access_token && body.refresh_token);
  return { ...s, code, redirected, body };
}

export async function readRpc(response) {
  const text = await response.text();
  const payload = response.headers.get('Content-Type')?.startsWith('text/event-stream')
    ? text.split('\n').find(line => line.startsWith('data: '))?.slice(6) : text;
  return JSON.parse(payload);
}

export function legacyRequest(access, method, params = {}, origin) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + access, ...(origin === undefined ? {} : { Origin: origin }) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) };
}

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
export function rpcRequest(access, method, params = {}, metadata = {}) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': method };
  if (access) headers.Authorization = 'Bearer ' + access;
  if (params.name && method === 'tools/call') headers['mcp-name'] = params.name;
  return { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { ...META, ...metadata } } }) };
}

// Sign the owner assertion locally. Trap every Worker fetch, even if a handler catches the refusal.
export async function mockOwner(t, env) {
  Object.assign(env, { ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN ?? 'https://execution-context.cloudflareaccess.com',
    ACCESS_AUD: 'context-fixture-audience', OWNER_EMAIL: 'owner@example.com' });
  const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const published = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'context-fixture-key' };
  const requested = [];
  t.after(() => assert.deepEqual(requested, [env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs']));
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(String(url));
    assert.equal(String(url), env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs');
    return Response.json({ keys: [published] });
  });
  const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = Math.floor(Date.now() / 1000);
  const signed = encoded({ alg: 'RS256', kid: published.kid }) + '.' + encoded({
    iss: env.ACCESS_TEAM_DOMAIN, aud: [env.ACCESS_AUD], email: env.OWNER_EMAIL,
    iat: seconds, nbf: seconds, exp: seconds + 300 });
  const jwt = signed + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',
    key.privateKey, new TextEncoder().encode(signed))).toString('base64url');
  return { 'Cf-Access-Jwt-Assertion': jwt, Origin: ORIGIN };
}

// Complete the browser flow through the public routes, with no direct database approvals.
export async function connect(request, env, ownerHeaders, redirect = REDIRECT) {
  const signIn = await startSignIn(request, undefined, redirect);
  const { pairing, request: requestId } = signIn;
  const row = env.DB.raw.prepare('SELECT created_at, expires_at FROM oauth_requests WHERE id=?').get(requestId);
  assert.equal(typeof row.created_at, 'number');
  assert.ok(row.expires_at > row.created_at);
  const form = await request('/approve', { headers: ownerHeaders });
  assert.equal(form.status, 200);
  const review = await request('/approve', { method: 'POST', headers: ownerHeaders, body: new URLSearchParams({ code: pairing }) });
  assert.equal(review.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT approved FROM oauth_requests WHERE id=?').get(requestId).approved, 0);
  const shown = await review.text();
  const identity_id = /name="identity_id" value="([^"]+)"/.exec(shown)[1], confirm = /name="confirm" value="([^"]+)"/.exec(shown)[1];
  assert.equal(identity_id, 'legacy');
  const approval = await request('/approve', { method: 'POST', headers: ownerHeaders,
    body: new URLSearchParams({ code: pairing, identity_id, confirm }) });
  assert.equal(approval.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT approved FROM oauth_requests WHERE id=?').get(requestId).approved, 1);
  return finishSignIn(request, signIn);
}
