// ChatGPT and Claude register once per connector and send that client id on every later sign-in. A client that has
// completed a sign-in must therefore outlive its connections: revoking the last one, or letting it expire, and then
// another app registering, must not leave the connector with "Sign-in request not recognised".
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { call, REDIRECT, registerClient, tokens } from './helpers.mjs';
import { challengeFor } from './worker-client.mjs';
import { MAX_CLIENTS } from '../src/oauth.mjs';

const authorize = (env, clientId) => call(env, '/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
  redirect_uri: REDIRECT, state: 's', code_challenge: challengeFor('v'.repeat(50)), code_challenge_method: 'S256' }));

test('a connector can sign in again with its client after its connection is revoked and another app registers', async t => {
  const env = environment();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { clientId } = await tokens(env);
  env.DB.raw.prepare('DELETE FROM oauth_tokens WHERE client_id = ?').run(clientId);
  now += 11 * 60_000;
  assert.equal((await registerClient(env)).status, 201);
  const again = await authorize(env, clientId);
  assert.equal(again.status, 200);
  assert.doesNotMatch(await again.text(), /Sign-in request not recognised/);
});

test('a client that never completed a sign-in still expires after ten minutes', async t => {
  const env = environment();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const stale = (await (await registerClient(env)).json()).client_id;
  now += 11 * 60_000;
  await registerClient(env);
  assert.match(await (await authorize(env, stale)).text(), /Sign-in request not recognised/);
});

test('under the cap a never-used client is evicted before an idle client that has signed in', async t => {
  const env = environment();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { clientId } = await tokens(env);
  env.DB.raw.prepare('DELETE FROM oauth_tokens WHERE client_id = ?').run(clientId);
  for (let i = 0; i < MAX_CLIENTS + 3; i++) { now += 1; assert.equal((await registerClient(env)).status, 201); }
  const ids = env.DB.raw.prepare('SELECT id FROM oauth_clients').all().map(row => row.id);
  assert.equal(ids.length, MAX_CLIENTS);
  assert.ok(ids.includes(clientId), 'the client that signed in is kept while never-used ones can go');
});

test('migration 0008 adds the client-use table to an existing database and marks clients holding tokens', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE oauth_clients (id TEXT PRIMARY KEY, redirect_uris TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE oauth_tokens (hash TEXT PRIMARY KEY, kind TEXT, client_id TEXT, grant_id TEXT, created_at INTEGER, expires_at INTEGER);
    INSERT INTO oauth_clients VALUES ('held', '[]', 5), ('idle', '[]', 6);
    INSERT INTO oauth_tokens VALUES ('h', 'refresh', 'held', 'g', 5, 9);`);
  const migration = readFileSync(new URL('../migrations/0008-client-used.sql', import.meta.url), 'utf8');
  db.exec(migration);
  db.exec(migration);
  assert.deepEqual(db.prepare('SELECT client_id, used_at FROM oauth_client_use').all().map(row => ({ ...row })), [{ client_id: 'held', used_at: 5 }]);
});
