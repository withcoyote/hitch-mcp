// Activity log persistence: the owner's on/off setting, optional success entries, essential failures, safe labels and
// the same fourteen-day / 20,000-row retention as the rest of the gateway log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { ACTIVITY_LOG, LOG_KINDS, activityLogEnabled, logActivity, logEvent, pruneLog, setActivityLogEnabled } from '../src/gateway-log.mjs';

const DAY = 86_400_000;
const rows = env => env.DB.raw.prepare('SELECT at, kind, status, identity_id, reason, detail FROM gateway_log ORDER BY id').all().map(row => ({ ...row }));
const count = env => env.DB.raw.prepare('SELECT count(*) AS n FROM gateway_log').get().n;
const failingDb = error => ({ prepare: () => ({ bind: () => ({ first: async () => { throw error; }, run: async () => { throw error; } }) }) });

test('a synthetic thread message and issue comment each record once with actor, action, destination and outcome, and no bodies or credentials', async () => {
  const env = { ...environment(), IDENTITY_ID: 'juno' };
  assert.equal(await activityLogEnabled(env), true, 'optional activity is on unless the owner turns it off');
  assert.deepEqual(ACTIVITY_LOG, { kind: 'activity', actions: { message_send: 'sent', issue_comment: 'commented' }, failures: ['failed', 'refused', 'uncertain'] });
  assert.equal(Object.hasOwn(LOG_KINDS, 'activity'), false, 'activity stays out of the event-kind filter list until the page adds its own label');
  const at = 1_700_000_000_000;
  await logActivity(env, { action: 'message_send', destination: 'jam_01SYNTHETICTHREAD', outcome: 'sent', at,
    body: 'secret thread message body', text: 'secret thread text', detail: 'ignored detail', reason: 'ignored reason', token: 'capy_token_secret' });
  await logActivity(env, { action: 'issue_comment', destination: 'FOR-1496', outcome: 'commented', at: at + 1, identity: 'kiwi',
    body: 'secret comment body', content: 'secret comment content', key: 'capy_key_secret' });
  assert.deepEqual(rows(env), [
    { at, kind: 'activity', status: 'sent', identity_id: 'juno', reason: 'message_send', detail: 'jam_01SYNTHETICTHREAD' },
    { at: at + 1, kind: 'activity', status: 'commented', identity_id: 'kiwi', reason: 'issue_comment', detail: 'FOR-1496' },
  ]);
  const dump = JSON.stringify(env.DB.raw.prepare('SELECT * FROM gateway_log').all());
  for (const secret of ['secret thread message body', 'secret thread text', 'ignored detail', 'ignored reason', 'capy_token_secret',
    'secret comment body', 'secret comment content', 'capy_key_secret']) assert.equal(dump.includes(secret), false);
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM gateway_log WHERE kind = 'activity'").get().n, 2, 'each action appears once');
});

test('turning optional activity off stops successes at once across profiles while failures and essential errors stay; turning it on resumes', async () => {
  const env = { ...environment(), IDENTITY_ID: 'juno' }, kiwi = { ...env, IDENTITY_ID: 'kiwi' };
  assert.equal(await setActivityLogEnabled(env, false), false);
  assert.equal(await activityLogEnabled(env), false);
  assert.equal(await activityLogEnabled(kiwi), false, 'one owner-wide switch covers every profile');
  assert.deepEqual(env.DB.raw.prepare("SELECT identity_id, value FROM state WHERE key = 'activity_log'").all().map(row => ({ ...row })),
    [{ identity_id: '_owner', value: 'off' }]);
  await logActivity(env, { action: 'message_send', destination: 'jam_quiet', outcome: 'sent' });
  await logActivity(kiwi, { action: 'issue_comment', destination: 'FOR-1', outcome: 'commented' });
  await logActivity(env, { action: 'message_send', destination: 'jam_failed', outcome: 'failed', identity: 'kiwi' });
  await logActivity(env, { action: 'issue_comment', destination: 'FOR-2', outcome: 'refused' });
  await logActivity(env, { action: 'message_send', destination: 'jam_uncertain', outcome: 'uncertain' });
  await logEvent(env, { kind: 'capy', status: 'error', reason: 'capy_forbidden', detail: 'capy_message_send · HTTP 403', identity: 'kiwi' });
  await logEvent(env, { kind: 'wake', status: 'refused', reason: 'http_403', detail: 'issue wake · attempt 1', identity: 'kiwi' });
  assert.deepEqual(rows(env).map(row => [row.kind, row.status, row.identity_id, row.reason, row.detail]), [
    ['activity', 'failed', 'kiwi', 'message_send', 'jam_failed'],
    ['activity', 'refused', 'juno', 'issue_comment', 'FOR-2'],
    ['activity', 'uncertain', 'juno', 'message_send', 'jam_uncertain'],
    ['capy', 'error', 'kiwi', 'capy_forbidden', 'capy_message_send · HTTP 403'],
    ['wake', 'refused', 'kiwi', 'http_403', 'issue wake · attempt 1'],
  ]);
  assert.equal(await setActivityLogEnabled(kiwi, true), true);
  assert.equal(await activityLogEnabled(env), true);
  await logActivity(env, { action: 'message_send', destination: 'jam_sent', outcome: 'sent' });
  await logActivity(env, { action: 'issue_comment', destination: 'FOR-3', outcome: 'commented', identity: 'kiwi' });
  assert.deepEqual(rows(env).slice(-2).map(row => [row.kind, row.status, row.identity_id, row.reason, row.detail]), [
    ['activity', 'sent', 'juno', 'message_send', 'jam_sent'],
    ['activity', 'commented', 'kiwi', 'issue_comment', 'FOR-3'],
  ]);
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM state WHERE key = 'activity_log'").get().n, 1, 'saving twice keeps one setting row');
  await assert.rejects(() => setActivityLogEnabled(env, 'off'), TypeError);
  await assert.rejects(() => setActivityLogEnabled(env), TypeError);
  assert.equal(await activityLogEnabled(env), true, 'an invalid value changes nothing');
  await assert.rejects(() => setActivityLogEnabled({ ...env, DB: failingDb(new Error('d1 down')) }, false), /d1 down/);
  assert.equal(await activityLogEnabled({ ...env, DB: failingDb(new Error('d1 down')) }), true, 'an unreadable setting keeps the default');
  await logActivity({ ...env, DB: failingDb(new Error('d1 down')) }, { action: 'message_send', destination: 'jam_down', outcome: 'failed' });
});

test('unknown actions, mismatched or unknown outcomes, unsafe destinations and invalid actors are dropped', async () => {
  const env = { ...environment(), IDENTITY_ID: 'juno' };
  const at = 1_700_000_000_000;
  for (const entry of [
    undefined,
    {},
    { action: 'other', destination: 'jam_1', outcome: 'failed' },
    { action: 'message_send', destination: 'jam_1', outcome: 'commented' },
    { action: 'issue_comment', destination: 'FOR-1', outcome: 'sent' },
    { action: 'message_send', destination: 'jam_1', outcome: 'ok' },
    { action: 'message_send', destination: '', outcome: 'sent' },
    { action: 'message_send', destination: 'has space', outcome: 'sent' },
    { action: 'message_send', destination: 'user@example.com', outcome: 'sent' },
    { action: 'message_send', destination: 'capy_live.abc', outcome: 'sent' },
    { action: 'message_send', destination: 'token/abc', outcome: 'sent' },
    { action: 'message_send', destination: 'line\nbreak', outcome: 'sent' },
    { action: 'message_send', destination: 'x'.repeat(161), outcome: 'sent' },
    { action: 'message_send', destination: 'jam_1', outcome: 'sent', identity: 'bad actor <x>' },
  ]) await logActivity(env, entry);
  await logEvent(env, { kind: 'activity', status: 'sent', reason: 'message_send', detail: 'jam_1', identity: 'juno' });
  assert.equal(count(env), 0, 'nothing invalid or posted through logEvent reaches the log');
  await logActivity(env, { action: 'message_send', destination: 'a'.repeat(160), outcome: 'sent', identity: 'kiwi', at });
  await logActivity(env, { action: 'issue_comment', destination: 'FOR-20', outcome: 'commented', identity: 'juno', at: at + 1, body: 'secret' });
  assert.deepEqual(rows(env), [
    { at, kind: 'activity', status: 'sent', identity_id: 'kiwi', reason: 'message_send', detail: 'a'.repeat(160) },
    { at: at + 1, kind: 'activity', status: 'commented', identity_id: 'juno', reason: 'issue_comment', detail: 'FOR-20' },
  ]);
  const noTable = environment();
  noTable.DB.raw.exec('DROP TABLE gateway_log');
  await logActivity(noTable, { action: 'message_send', destination: 'jam_1', outcome: 'failed' });
  await setActivityLogEnabled(noTable, false);
  assert.equal(await activityLogEnabled(noTable), false, 'the setting still works without the log table');
});

test('activity rows share the fourteen-day and 20,000-row retention, pruned by scheduled runs and by every hundredth write', async () => {
  const env = { ...environment(), IDENTITY_ID: 'juno' }, now = Date.now();
  const statement = env.DB.raw.prepare("INSERT INTO gateway_log (at, kind, status, identity_id, reason, detail) VALUES (?, 'activity', 'sent', 'juno', 'message_send', ?)");
  const seed = () => {
    env.DB.raw.exec('BEGIN');
    for (let n = 0; n < 5; n++) statement.run(now - 15 * DAY, 'jam_old');
    for (let n = 0; n < 20_000; n++) statement.run(now - 1000, 'jam_fresh');
    env.DB.raw.exec('COMMIT');
  };
  const oldCount = () => env.DB.raw.prepare('SELECT count(*) AS n FROM gateway_log WHERE detail = ?').get('jam_old').n;
  seed();
  await pruneLog(env, now);
  assert.equal(count(env), 20_000);
  assert.equal(oldCount(), 0, 'scheduled pruning drops old activity rows');
  env.DB.raw.exec('DELETE FROM gateway_log');
  seed();
  for (let n = 0; n < 94; n++) await logActivity(env, { action: 'message_send', destination: 'jam_new', outcome: 'sent' });
  assert.equal(count(env), 20_099, 'nothing is pruned before the hundredth entry');
  await logActivity(env, { action: 'issue_comment', destination: 'FOR-9', outcome: 'commented' });
  assert.equal(count(env), 20_000);
  assert.equal(oldCount(), 0, 'old activity rows are gone');
  assert.equal(env.DB.raw.prepare('SELECT min(id) AS n FROM gateway_log').get().n, 101, 'the oldest go first');
  assert.equal(env.DB.raw.prepare('SELECT max(id) AS n FROM gateway_log').get().n, 20_100);
  env.DB.raw.exec('DELETE FROM gateway_log');
  seed();
  await setActivityLogEnabled(env, false);
  for (let n = 0; n < 94; n++) await logEvent(env, { kind: 'capy', status: 'error', reason: 'capy_unavailable' });
  assert.equal(count(env), 20_099);
  await logEvent(env, { kind: 'capy', status: 'error', reason: 'capy_unavailable' });
  assert.equal(count(env), 20_000, 'retention still applies to existing activity rows while optional logging is off');
  assert.equal(oldCount(), 0);
});

test('retention counts actual rows when expired entries leave gaps in log IDs', async () => {
  const env = environment(), now = Date.now();
  const insert = env.DB.raw.prepare("INSERT INTO gateway_log (id, at, kind, status) VALUES (?, ?, 'scan', 'ok')");
  for (let n = 1; n <= 20_001; n++) insert.run(n * 2, n === 2 ? now - 15 * DAY : now);
  await pruneLog(env, now);
  assert.equal(count(env), 20_000);
  assert.equal(env.DB.raw.prepare('SELECT min(id) AS n FROM gateway_log').get().n, 2);
  insert.run(90_000, now);
  await pruneLog(env, now);
  assert.equal(count(env), 20_000);
  assert.equal(env.DB.raw.prepare('SELECT min(id) AS n FROM gateway_log').get().n, 6);
});
