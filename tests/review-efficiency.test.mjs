// Load and repetition savings from the bridge review. Each test also checks that the saving changes no answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { configuredBridgeActors, allIdentityEnvironments, identityEnabled, projectAllowed, resolveProfile } from '../src/identities.mjs';

const actorIds = env => configuredBridgeActors(env).map(actor => actor.id);
import { deliver } from '../src/deliveries.mjs';
import { continueAuthorization, token } from '../src/oauth.mjs';
import { open, seal, sha256hex } from '../src/crypto.mjs';

const HARBOR = 'project_01EXAMPLE00000000000000001';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

// A registry string no other test uses, so the module's parsed-registry cache starts empty for it.
const registryFor = (label, extra = {}) => JSON.stringify({ [label]: { name: 'Agent ' + label, credential_binding: 'CAPY_REVIEW_KEY',
  actor_id: 'user_' + label, target: 'kiwi', project_ids: [HARBOR], enabled: true, ...extra } });
const parsesOf = (spy, value) => spy.mock.calls.filter(call => call.arguments[0] === value).length;

test('a registry setting is parsed once and every lookup still gives the same answer', t => {
  const configured = registryFor('cached_once');
  const env = { ...environment(), CAPY_REVIEW_KEY: 'capy_review', BRIDGE_IDENTITIES_JSON: configured };
  const parse = t.mock.method(JSON, 'parse');
  const first = resolveProfile(env, 'cached_once');
  const [selected] = allIdentityEnvironments(env);
  assert.deepEqual(resolveProfile(env, 'cached_once'), first);
  assert.equal(identityEnabled(selected), true);
  assert.equal(projectAllowed(selected, HARBOR), true);
  assert.deepEqual(actorIds(env), ['user_cached_once']);
  assert.equal(parsesOf(parse, configured), 1);
  assert.equal(first.name, 'Agent cached_once');
});

test('credentials are read from the environment on every lookup, never from the parsed registry', t => {
  const configured = registryFor('live_credential');
  const env = { ...environment(), CAPY_REVIEW_KEY: 'capy_review', BRIDGE_IDENTITIES_JSON: configured };
  const parse = t.mock.method(JSON, 'parse');
  const [selected] = allIdentityEnvironments(env);
  assert.equal(selected.CAPY_API_KEY, 'capy_review');
  delete env.CAPY_REVIEW_KEY;
  assert.equal(resolveProfile(env, 'live_credential'), null);
  assert.equal(identityEnabled(selected), false);
  env.CAPY_REVIEW_KEY = 'capy_rotated';
  assert.equal(allIdentityEnvironments(env)[0].CAPY_API_KEY, 'capy_rotated');
  assert.equal(identityEnabled(selected), false, 'an environment resolved with the old credential stays disabled');
  assert.equal(parsesOf(parse, configured), 1);
});

test('a changed setting is a new registry, and a refused one stays refused', t => {
  const env = { ...environment(), CAPY_REVIEW_KEY: 'capy_review', BRIDGE_IDENTITIES_JSON: registryFor('before_change') };
  const parse = t.mock.method(JSON, 'parse');
  assert.ok(resolveProfile(env, 'before_change'));
  env.BRIDGE_IDENTITIES_JSON = registryFor('before_change', { enabled: false });
  assert.equal(resolveProfile(env, 'before_change'), null);
  for (const malformed of ['{"broken":', registryFor('bad_field', { unexpected: true })]) {
    env.BRIDGE_IDENTITIES_JSON = malformed;
    assert.deepEqual(allIdentityEnvironments(env), []);
    assert.deepEqual(allIdentityEnvironments(env), []);
    assert.deepEqual(actorIds(env), []);
    assert.equal(parsesOf(parse, malformed), 1, 'a refused setting is not parsed again');
  }
});

test('only a few settings are kept; an older one is parsed again when needed', t => {
  const env = { ...environment(), CAPY_REVIEW_KEY: 'capy_review' };
  const first = registryFor('kept_first');
  const parse = t.mock.method(JSON, 'parse');
  env.BRIDGE_IDENTITIES_JSON = first;
  assert.ok(resolveProfile(env, 'kept_first'));
  for (let i = 0; i < 8; i++) { env.BRIDGE_IDENTITIES_JSON = registryFor('kept_other_' + i); assert.ok(resolveProfile(env, 'kept_other_' + i)); }
  env.BRIDGE_IDENTITIES_JSON = first;
  assert.ok(resolveProfile(env, 'kept_first'));
  assert.equal(parsesOf(parse, first), 2);
});

test('the legacy registry still follows the settings it is built from', () => {
  const env = { ...environment(), TARGET: 'orchid' };
  assert.equal(resolveProfile(env, 'legacy').name, 'Orchid');
  env.BRIDGE_PROFILE_NAME = 'Night Desk';
  env.ACTOR_ID = 'user_changed';
  assert.deepEqual([resolveProfile(env, 'legacy').name, resolveProfile(env, 'legacy').actorId], ['Night Desk', 'user_changed']);
  assert.deepEqual(actorIds(env), ['user_changed']);
  env.TARGET = 'Not A Target';
  assert.equal(resolveProfile(env, 'legacy'), null);
});

const delivery = (env, values) => env.DB.raw.prepare(`INSERT INTO deliveries (event_id, sub, identity_id, source, body, state, next_at, created_at, updated_at)
  VALUES (?, ?, ?, 'issue_fixture', '{}', ?, ?, ?, ?)`).run(values.id, 'sub_absent', values.identity ?? 'legacy', values.state, values.at, values.at, values.at);

test('an idle delivery run reads once and writes nothing; another profile\'s waiting wake does not wake it', async t => {
  const env = environment(), now = Date.now();
  delivery(env, { id: 'evt_other', identity: 'other_profile', state: 'pending', at: now - 2 * 24 * 60 * 60_000 });
  delivery(env, { id: 'evt_done', state: 'delivered', at: now - 2 * 24 * 60 * 60_000 });
  const prepare = t.mock.method(env.DB, 'prepare');
  assert.equal(await deliver(env, () => now), 0);
  assert.equal(prepare.mock.calls.length, 1);
  assert.match(prepare.mock.calls[0].arguments[0], /^SELECT 1 FROM deliveries WHERE identity_id = \? AND state IN \('pending', 'sending'\) LIMIT 1$/);
  assert.deepEqual(env.DB.raw.prepare('SELECT event_id, state FROM deliveries ORDER BY event_id').all().map(row => ({ ...row })),
    [{ event_id: 'evt_done', state: 'delivered' }, { event_id: 'evt_other', state: 'pending' }]);
});

test('a delivery run with waiting rows still recovers and expires them as before', async () => {
  const env = environment(), now = Date.now();
  delivery(env, { id: 'evt_lapsed', state: 'pending', at: now - 2 * 24 * 60 * 60_000 });
  delivery(env, { id: 'evt_stuck', state: 'sending', at: now - 10 * 60_000 });
  assert.equal(await deliver(env, () => now), 0);
  assert.deepEqual(env.DB.raw.prepare('SELECT event_id, state FROM deliveries ORDER BY event_id').all().map(row => ({ ...row })),
    [{ event_id: 'evt_lapsed', state: 'cancelled' }, { event_id: 'evt_stuck', state: 'pending' }]);
});

const tokenRequest = fields => new Request('https://bridge.example/token', { method: 'POST', body: new URLSearchParams(fields) });
const insertToken = async (env, value, kind, grant, expires) => env.DB.raw.prepare(
  'INSERT INTO oauth_tokens (hash, kind, client_id, grant_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run(await sha256hex(value), kind, 'client_review', grant, 1, expires);

test('the token endpoint does not sweep expired rows, and still refuses an expired token it finds', async () => {
  const env = environment(), now = Date.now();
  env.DB.raw.prepare('INSERT INTO oauth_clients (id, redirect_uris, created_at) VALUES (?, ?, ?)').run('client_review', JSON.stringify([REDIRECT]), now);
  for (const grant of ['grant_live', 'grant_old']) env.DB.raw.prepare("INSERT INTO oauth_grant_identities (grant_id, identity_id, approved_at) VALUES (?, 'legacy', 1)").run(grant);
  await insertToken(env, 'review-refresh-live-0000000000', 'refresh', 'grant_live', now + 60_000);
  await insertToken(env, 'review-refresh-expired-0000000', 'refresh', 'grant_old', now - 1);
  const expired = env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_tokens WHERE expires_at <= ?');
  const refused = await token(tokenRequest({ grant_type: 'refresh_token', client_id: 'client_review', refresh_token: 'review-refresh-expired-0000000' }), env, now);
  assert.deepEqual([refused.status, await refused.json()], [400, { error: 'invalid_grant' }]);
  assert.equal(expired.get(now).n, 1, 'the expired row is left for the scheduled run or /register');
  const issued = await token(tokenRequest({ grant_type: 'refresh_token', client_id: 'client_review', refresh_token: 'review-refresh-live-0000000000' }), env, now);
  assert.equal(issued.status, 200);
  assert.equal(expired.get(now).n, 1);
  const again = await token(tokenRequest({ grant_type: 'refresh_token', client_id: 'client_review', refresh_token: 'review-refresh-expired-0000000' }), env, now);
  assert.equal(again.status, 400);
});

test('an expired sign-in page names no particular client app', async () => {
  const page = await continueAuthorization(new Request('https://bridge.example/authorize/continue?request=absent'), environment());
  const body = await page.text();
  assert.match(body, /Start the connection again from the app you were connecting\./);
  assert.doesNotMatch(body, /ChatGPT/);
});

test('the sealing key is imported once per key value and a bad key is refused every time', async t => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const importKey = t.mock.method(crypto.subtle, 'importKey');
  const sealed = await seal('whsec_fixture', key, 'sub_review');
  assert.equal(await open(sealed, key, 'sub_review'), 'whsec_fixture');
  assert.equal(await open(await seal('second', key, 'sub_review'), key, 'sub_review'), 'second');
  assert.equal(importKey.mock.calls.length, 1);
  await assert.rejects(open(sealed, other, 'sub_review'));
  await assert.rejects(open(sealed, key, 'sub_moved'));
  assert.equal(importKey.mock.calls.length, 2);
  const short = Buffer.alloc(16, 1).toString('base64');
  for (let i = 0; i < 2; i++) await assert.rejects(seal('x', short, 'sub_review'), /invalid_encryption_key/);
  assert.equal(importKey.mock.calls.length, 2);
});
