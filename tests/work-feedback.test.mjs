import test from 'node:test';
import assert from 'node:assert/strict';
import { connection, fakeIdentityCapy, identityEnvironment, HARBOR } from './identity-fixtures.mjs';
import { subscribeCrew, unsubscribeCrew, tickCrew, deliverCrew, CREW_EVENT } from '../src/crew-events.mjs';
import { enqueueCrewJob } from '../src/crew.mjs';
import { deliverWorkFeedback, tickWorkFeedback } from '../src/work-feedback.mjs';
import { SECRET, expectedSignature } from './helpers.mjs';
import { position } from '../src/threads.mjs';
import worker from '../src/worker.mjs';
import { identityEnabled, resolveIdentityEnvironment } from '../src/identities.mjs';

const proof = worker => ({ worker_id: worker.worker_id, worker_token: worker.worker_token });
const subscribe = (conn, worker, suffix) => subscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: proof(worker),
  delivery: { mode: 'webhook', url: 'https://connectors.api.openai.com/callbacks/' + suffix, secret: SECRET } });
async function setup(t) {
  const env = identityEnvironment(), f = fakeIdentityCapy(t);
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  const conn = await connection(env, 'tundra_crew'), a = await conn.worker('Research'), b = await conn.worker('Build');
  const resource = { resource_kind: 'thread', resource_id: 'thread_harbor' };
  const claimed = await conn.tool('bridge_owner_claim', { ...resource, ...proof(a) });
  assert.equal(claimed.isError, undefined);
  const sa = await subscribe(conn, a, 'research');
  await subscribe(conn, b, 'build');
  const owner = await env.DB.prepare('SELECT * FROM ownership_resources WHERE resource_id=?').bind('thread_harbor').first();
  const when = owner.updated_at + 1;
  f.threads.get('thread_harbor').messages.push({ id: position(when), source: 'assistant', text: 'The change passed its test.', createdAt: new Date(when).toISOString() });
  return { env, f, conn, a, b, resource, sa };
}

test('ordinary Capy feedback reaches only its exact owner, is signed, and never completes a queue task', async t => {
  const { env, f, conn, a, b } = await setup(t);
  await tickWorkFeedback(conn.resolved);
  const delivered = f.callbacks.filter(x => x.body.name === CREW_EVENT);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].url, /research$/);
  assert.equal(delivered[0].body.data.worker_id, a.worker_id);
  assert.equal(delivered[0].body.data.kind, 'work_feedback');
  assert.equal(delivered[0].headers['webhook-signature'], expectedSignature(SECRET, delivered[0].body.eventId,
    delivered[0].headers['webhook-timestamp'], JSON.stringify(delivered[0].body)));
  const json = JSON.stringify(delivered);
  assert.ok(!json.includes('The change passed'));
  assert.ok(!json.includes(a.worker_token));
  assert.ok(!json.includes(b.worker_id));
  const notification = delivered[0].body.data.notification_id;
  const allowed = await conn.tool('bridge_feedback_get', { ...proof(a), notification_id: notification });
  assert.equal(allowed.structuredContent.resource.id, 'thread_harbor');
  assert.equal(allowed.structuredContent.changes.length, 1);
  assert.equal((await conn.tool('bridge_feedback_get', { ...proof(b), notification_id: notification })).isError, true);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM crew_jobs').first()).n, 0);
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 1);
});

async function schedule(env) {
  const waits = [];
  await worker.scheduled({}, env, { waitUntil: promise => waits.push(promise) });
  await Promise.all(waits);
  return env.DB.raw.prepare('SELECT count(*) AS n FROM crew_deliveries').get().n;
}

for (const lostAck of [false, true]) test('one schedule shares the crew backfill limit across profiles' +
  (lostAck ? ' after a lost commit acknowledgement' : ''), async t => {
  const { env, f, a } = await setup(t);
  const kiwi = await connection(env, 'kiwi_crew'), lead = await kiwi.worker('Lead'), peer = await kiwi.worker('Peer');
  await subscribe(kiwi, lead, 'lead');
  const now = Date.now(), db = env.DB.raw;
  // 65 retained results need two passes even with three enabled profiles.
  const insert = db.prepare(`INSERT INTO crew_jobs
    (id,grant_id,requester_worker_id,target_worker_id,request_key,request_hash,prompt,state,created_at,expires_at,updated_at,terminal_at)
    VALUES (?,?,?,?,?,'hash','task','completed',?,?,?,?)`);
  for (let i = 0; i < 65; i++) insert.run('job_' + i, kiwi.grant, lead.worker_id, peer.worker_id, 'key_' + i, now, now + 60_000, now, now);
  const errors = [];
  t.mock.method(console, 'error', line => errors.push(JSON.parse(line)));
  if (lostAck) {
    const { batch } = env.DB;
    t.mock.method(env.DB, 'batch', async statements => {
      const results = await batch(statements);
      if (results.some(r => r.meta.changes === 64)) throw new Error('lost acknowledgement');
      return results;
    });
  }
  assert.equal(await schedule(env), 64);
  assert.deepEqual(errors, lostAck ? [{ event: 'crew_delivery_maintenance_failed' }] : []);
  assert.deepEqual(db.prepare("SELECT identity_id FROM state WHERE key='last_tick' ORDER BY identity_id").all().map(row => row.identity_id),
    ['kiwi_crew', 'legacy', 'tundra_crew']);
  const sent = f.callbacks.filter(c => c.body.name === CREW_EVENT);
  assert.deepEqual(sent.filter(c => c.body.data.kind === 'work_feedback').map(c => c.body.data.worker_id), [a.worker_id]);
  const results = sent.filter(c => c.body.data.kind === 'task_result');
  assert.equal(results.length, 20);
  assert.ok(results.every(c => c.body.data.worker_id === lead.worker_id && c.url.endsWith('/lead')));
  assert.equal(await schedule(env), 65);
  const ids = f.callbacks.filter(c => c.body.name === CREW_EVENT).map(c => c.body.eventId);
  assert.equal(new Set(ids).size, ids.length);
});

const DAY = 86_400_000;
function pendingResult({ env, conn, a, b, sa }, key, terminal, notified = terminal, queued = notified) {
  const db = env.DB.raw, job = 'job_' + key, event = 'evt_' + job + '_result';
  db.prepare(`INSERT INTO crew_jobs
    (id,grant_id,requester_worker_id,target_worker_id,request_key,request_hash,prompt,state,created_at,expires_at,updated_at,terminal_at)
    VALUES (?,?,?,?,?,'hash','task','completed',?,?,?,?)`)
    .run(job, conn.grant, a.worker_id, b.worker_id, key, terminal - 100, terminal + 60_000, terminal, terminal);
  db.prepare("INSERT INTO crew_notifications VALUES (?,?,?,?,'task_result',?)").run(event, conn.grant, a.worker_id, job, notified);
  db.prepare(`INSERT INTO crew_deliveries (notification_id,sub_id,state,next_at,created_at,updated_at)
    VALUES (?,?,'pending',0,?,?)`).run(event, sa.id, queued, queued);
}

function pendingFeedback({ env, conn, sa }, key, notified, queued = notified) {
  const db = env.DB.raw, event = 'wfb_' + String(key).padStart(64, '0');
  db.prepare(`INSERT INTO work_feedback_notifications
    SELECT ?,namespace,resource_kind,resource_id,resource_ref,project_id,epoch,owner_identity_id,owner_grant_id,owner_worker_id,'[]',?
    FROM ownership_resources WHERE owner_grant_id=?`).run(event, notified, conn.grant);
  db.prepare(`INSERT INTO work_feedback_deliveries (notification_id,sub_id,state,next_at,created_at,updated_at)
    VALUES (?,?,'pending',0,?,?)`).run(event, sa.id, queued, queued);
}

test('failed shared cleanup still delivers eligible pending work once and leaves expired work quiet', async t => {
  const fixture = await setup(t), { env, f, a } = fixture, now = Date.now(), errors = [];
  pendingResult(fixture, 'expired', now - DAY - 500, now - 1000); // Backfilled just before the job aged out.
  pendingResult(fixture, 'ready', now);
  pendingFeedback(fixture, 1, now - DAY);
  t.mock.method(console, 'error', line => errors.push(JSON.parse(line)));
  env.DB.raw.exec(`
    CREATE TRIGGER jobs_fault BEFORE DELETE ON crew_jobs BEGIN SELECT RAISE(ABORT,'job fault'); END;
    CREATE TRIGGER feedback_fault BEFORE DELETE ON work_feedback_notifications BEGIN SELECT RAISE(ABORT,'feedback fault'); END;`);
  await schedule(env);
  assert.deepEqual(errors, [{ event: 'crew_maintenance_failed' }, { event: 'feedback_cleanup_failed' }]);
  const sent = () => f.callbacks.filter(c => c.body.name === CREW_EVENT);
  assert.deepEqual(sent().map(c => c.body.data.job_id ?? c.body.data.kind), ['job_ready', 'work_feedback']);
  assert.ok(sent().every(c => c.body.data.worker_id === a.worker_id && c.url.endsWith('/research')));
  env.DB.raw.exec('DROP TRIGGER jobs_fault; DROP TRIGGER feedback_fault;');
  await schedule(env);
  assert.equal(sent().length, 2);
});

test('a failed crew claim leaves the same profile free to send feedback', async t => {
  const fixture = await setup(t), { env, f } = fixture, errors = [];
  pendingResult(fixture, 'ready', Date.now());
  t.mock.method(console, 'error', line => errors.push(JSON.parse(line)));
  env.DB.raw.exec(`CREATE TRIGGER claim_fault BEFORE UPDATE ON crew_deliveries WHEN NEW.state='sending'
    BEGIN SELECT RAISE(ABORT,'claim fault'); END;`);
  await schedule(env);
  assert.deepEqual(errors, [{ event: 'crew_tick_failed' }]);
  assert.deepEqual(f.callbacks.filter(c => c.body.name === CREW_EVENT).map(c => c.body.data.kind), ['work_feedback']);
});

test('rows expiring after shared cleanup cannot crowd out a delayed profile or trigger extra access checks', async t => {
  const fixture = await setup(t), { env, conn, f } = fixture;
  const fast = await connection(env, 'legacy'), maintenance = {};
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const expiring = now - DAY + 500;
  for (let i = 0; i < 20; i++) pendingResult(fixture, String(i), expiring, expiring, now - 1);
  for (let i = 0; i < 12; i++) pendingFeedback(fixture, i, expiring, now - 1);
  pendingResult(fixture, 'fresh', now);
  pendingFeedback(fixture, 12, now);
  await tickCrew(fast.resolved, now, maintenance);
  await deliverWorkFeedback(fast.resolved, maintenance);
  const before = f.calls.length;
  now += 1000;
  await tickCrew(conn.resolved, now, maintenance);
  assert.equal(await deliverWorkFeedback(conn.resolved, maintenance), 1);
  assert.equal(f.calls.length - before, 1);
  const sent = f.callbacks.filter(c => c.body.name === CREW_EVENT);
  assert.deepEqual(sent.map(c => c.body.eventId), ['evt_job_fresh_result', 'wfb_' + '12'.padStart(64, '0')]);
});

for (const [reason, invalidate] of [
  ['lapsed subscription', 'UPDATE crew_subscriptions SET expires_at=0'],
  ['revoked worker', 'UPDATE crew_workers SET revoked_at=1'],
  ['revoked grant', 'DELETE FROM oauth_tokens'],
  ['missing grant binding', 'DELETE FROM oauth_grant_identities'],
  ['hourly cap', `UPDATE work_feedback_deliveries SET attempts=2,last_attempt_at=created_at;
    UPDATE crew_deliveries SET attempts=1,last_attempt_at=created_at;
    UPDATE crew_deliveries SET attempts=2 WHERE notification_id IN (SELECT notification_id FROM crew_deliveries LIMIT 4)`],
  ['ownership transfer', "UPDATE ownership_resources SET epoch=epoch+1,owner_worker_id=(SELECT id FROM crew_workers WHERE name='Build')"],
]) test(`full queues after ${reason} leave room for another grant without stale reads`, async t => {
  const fixture = await setup(t), { env, f } = fixture, now = Date.now();
  for (let i = 0; i < 12; i++) pendingFeedback(fixture, i, now - 1000);
  // Resource ownership controls feedback only. A handoff leaves unrelated task results eligible.
  if (reason !== 'ownership transfer') for (let i = 0; i < 20; i++) pendingResult(fixture, String(i), now - 1000);
  env.DB.raw.exec(invalidate);
  const conn = await connection(env, 'tundra_crew'), owner = await conn.worker('Review'), peer = await conn.worker('Peer');
  const sa = await subscribe(conn, owner, 'review');
  f.threads.set('thread_ready', { projectId: HARBOR, messages: [] });
  const claim = await conn.tool('bridge_owner_claim', { ...proof(owner), resource_kind: 'thread', resource_id: 'thread_ready' });
  assert.equal(claim.isError, undefined);
  pendingFeedback({ env, conn, sa }, 12, now);
  pendingResult({ env, conn, sa, a: owner, b: peer }, 'ready', now);
  const before = f.calls.length;
  // Leave the stale subscriptions in place, as happens when the shared sweep fails.
  const errors = [];
  t.mock.method(console, 'error', line => errors.push(JSON.parse(line)));
  t.mock.method(env.DB, 'batch', async () => { throw new Error('cleanup unavailable'); }, { times: 1 });
  assert.equal(await deliverCrew(conn.resolved), 1);
  assert.equal(await deliverWorkFeedback(conn.resolved), 1);
  assert.deepEqual(errors, [{ event: 'crew_delivery_maintenance_failed' }]);
  assert.deepEqual(f.calls.slice(before).map(c => c.path), ['/api/v1/threads/thread_ready']);
  const sent = f.callbacks.filter(c => c.body.name === CREW_EVENT);
  assert.deepEqual(sent.map(c => c.body.data.kind), ['task_result', 'work_feedback']);
  assert.ok(sent.every(c => c.body.data.worker_id === owner.worker_id && c.url.endsWith('/review')));
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM work_feedback_deliveries WHERE state='pending' AND next_at=0").get().n, 12);
});

test('already claimed tasks leave room for a fresh result before stale notification cleanup', async t => {
  const fixture = await setup(t), { env, conn, a, b, sa, f } = fixture, now = Date.now();
  for (let i = 0; i < 20; i++) await enqueueCrewJob(conn.resolved, conn.grant,
    { ...proof(b), target_worker_id: a.worker_id, request_id: 'task-' + i, prompt: 'synthetic' }, now);
  env.DB.raw.prepare(`INSERT INTO crew_deliveries (notification_id,sub_id,state,next_at,created_at,updated_at)
    SELECT id,?,'pending',0,?,? FROM crew_notifications`).run(sa.id, now, now);
  env.DB.raw.exec("UPDATE crew_jobs SET state='leased',lease_until=expires_at");
  pendingResult(fixture, 'ready', now + 1);
  assert.equal(await deliverCrew(conn.resolved), 1);
  assert.deepEqual(f.callbacks.filter(c => c.body.name === CREW_EVENT).map(c => c.body.data.job_id), ['job_ready']);
});

test('a backfilled result that ages out during signing cannot send', async t => {
  const fixture = await setup(t), { conn, f } = fixture;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  pendingResult(fixture, 'expiring', now - DAY + 500, now);
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'sign', async (...args) => {
    const signature = await sign(...args);
    now += 1000;
    return signature;
  });
  const started = now;
  await tickCrew(conn.resolved, now);
  assert.ok(now > started);
  assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT).length, 0);
});

test('subscription lapse holds feedback for its owner and explicit unsubscribe cancels pending delivery', async t => {
  const { env, f, conn, a, sa } = await setup(t);
  // Record feedback without successfully sending it.
  f.intercept(call => call.path.endsWith('/threads/thread_harbor') &&
    f.calls.filter(c => c.path.endsWith('/threads/thread_harbor')).length >= 3 ? Response.json({}, { status: 503 }) : null);
  await tickWorkFeedback(conn.resolved);
  // A failed access recheck must send no private content or fallback callback.
  const row = await env.DB.prepare('SELECT id FROM work_feedback_notifications').first();
  assert.ok(row);
  await env.DB.prepare("UPDATE work_feedback_deliveries SET state='pending',next_at=0").run();
  await unsubscribeCrew(conn.resolved, conn.grant, { id: sa.id });
  assert.equal((await env.DB.prepare('SELECT state FROM work_feedback_deliveries').first()).state, 'cancelled');
  f.intercept(null);
  await subscribe(conn, a, 'research');
  const before = f.callbacks.filter(x => x.body.name === CREW_EVENT).length;
  await deliverWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, before);
});

for (const flag of ['false', undefined]) for (const state of ['pending', 'sending']) {
  test(`unsubscribe cancels ${state} owner feedback with ownership flag ${flag ?? 'absent'}`, async t => {
    const { env, f, conn, a, sa } = await setup(t);
    await tickWorkFeedback(conn.resolved);
    const before = f.callbacks.filter(c => c.body.name === CREW_EVENT).length;
    assert.equal(before, 1);
    await env.DB.prepare('UPDATE work_feedback_deliveries SET state=?,next_at=0,lease=?,lease_until=?')
      .bind(state, state === 'sending' ? 'old-dispatch-lease' : null, Date.now() + 60_000).run();
    if (flag === undefined) delete conn.resolved.OWNERSHIP_ENABLED;
    else conn.resolved.OWNERSHIP_ENABLED = flag;

    // An unrelated grant cannot turn a known subscription ID into cancellation authority.
    await unsubscribeCrew(conn.resolved, 'unrelated-grant', { id: sa.id });
    assert.equal((await env.DB.prepare('SELECT state FROM work_feedback_deliveries').first()).state, state);
    await unsubscribeCrew(conn.resolved, conn.grant, { id: sa.id });
    const cancelled = await env.DB.prepare('SELECT state,lease FROM work_feedback_deliveries').first();
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(cancelled.lease, null);
    assert.equal(await env.DB.prepare('SELECT id FROM crew_subscriptions WHERE id=?').bind(sa.id).first(), null);

    conn.resolved.OWNERSHIP_ENABLED = 'true';
    const renewed = await subscribe(conn, a, 'research');
    assert.equal(renewed.id, sa.id);
    await deliverWorkFeedback(conn.resolved);
    assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT).length, before);
    assert.equal((await env.DB.prepare('SELECT state FROM work_feedback_deliveries').first()).state, 'cancelled');
  });
}

test('handoff makes an old feedback receipt unreadable and prevents a queued old-owner wake', async t => {
  const { env, f, conn, a, b, resource } = await setup(t);
  await tickWorkFeedback(conn.resolved);
  const n = await env.DB.prepare('SELECT id FROM work_feedback_notifications').first();
  await env.DB.prepare("UPDATE work_feedback_deliveries SET state='pending',next_at=0").run();
  const offer = await conn.tool('bridge_owner_offer_handoff', { ...resource, ...proof(a), epoch: 1,
    target_identity_id: 'tundra_crew', target_worker_id: b.worker_id, request_id: 'handoff-feedback' });
  assert.equal(offer.isError, undefined);
  assert.equal((await conn.tool('bridge_owner_accept_handoff', { ...proof(b), handoff_id: offer.structuredContent.handoff_id })).isError, undefined);
  const before = f.callbacks.filter(x => x.body.name === CREW_EVENT).length;
  await deliverWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, before);
  assert.equal((await conn.tool('bridge_feedback_get', { ...proof(a), notification_id: n.id })).isError, true);
  assert.equal((await conn.tool('bridge_feedback_get', { ...proof(b), notification_id: n.id })).isError, true);
});

test('revocation during callback signing stops feedback before HTTP starts', async t => {
  const { env, f, conn } = await setup(t);
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'sign', async (...args) => {
    const value = await sign(...args);
    await env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').bind(conn.grant).run();
    return value;
  });
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 0);
});

test('other identities and messages older than the claim do not wake this owner', async t => {
  const { env, f, conn } = await setup(t);
  const owner = await env.DB.prepare('SELECT updated_at FROM ownership_resources').first();
  f.threads.get('thread_harbor').messages = [{ id: position(owner.updated_at - 10), source: 'assistant', text: 'Old result', createdAt: new Date(owner.updated_at - 10).toISOString() }];
  const kiwi = await connection(env, 'kiwi_crew');
  await tickWorkFeedback(kiwi.resolved);
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM work_feedback_notifications').first()).n, 0);
});

test('feedback read rechecks authority after the asynchronous Capy lookup', async t => {
  const { env, f, conn, a } = await setup(t);
  await tickWorkFeedback(conn.resolved);
  const n = await env.DB.prepare('SELECT id FROM work_feedback_notifications').first();
  f.intercept(async call => {
    if (call.path.endsWith('/threads/thread_harbor')) await env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').bind(conn.grant).run();
  });
  const response = await conn.tool('bridge_feedback_get', { ...proof(a), notification_id: n.id });
  assert.equal(response.isError, true);
  assert.ok(!JSON.stringify(response).includes('thread_harbor'));
});

test('a filled inbox keeps the unread feedback cursor until it can admit the notification', async t => {
  const { env, f, conn } = await setup(t);
  const now = Date.now();
  env.DB.raw.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<4096)
    INSERT INTO work_feedback_notifications (id,namespace,resource_kind,resource_id,resource_ref,project_id,epoch,identity_id,grant_id,worker_id,changes,created_at)
    SELECT 'full_'||n,'quota-fixture','thread','thread_quota','thread_quota','project_harbor',1,'legacy','quota-grant','quota-worker','[]',${now} FROM seq`);
  await tickWorkFeedback(conn.resolved);
  const held = await env.DB.prepare('SELECT cursor,seen,problem FROM work_feedback_state').first();
  assert.equal(held.cursor, null);
  assert.equal(held.seen, '{}');
  assert.equal(held.problem, 'feedback_read_unavailable');
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 0);
  await env.DB.prepare("DELETE FROM work_feedback_notifications WHERE namespace='quota-fixture'").run();
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 1);
});

test('an attempt reserved before a delayed identity disable is unspent when no HTTP request starts', async t => {
  const { env, f, conn } = await setup(t);
  const original = env.DB.prepare, registry = env.BRIDGE_IDENTITIES_JSON;
  let injected = false;
  env.DB.prepare = query => {
    const wrap = stmt => ({ ...stmt, bind: (...values) => wrap(stmt.bind(...values)), first: async () => {
      const result = await stmt.first();
      if (!injected && query.includes('WITH eligible AS') && query.includes('UPDATE work_feedback_deliveries') && result) {
        injected = true; const disabled = JSON.parse(registry); disabled.tundra_crew.enabled = false; env.BRIDGE_IDENTITIES_JSON = JSON.stringify(disabled);
      }
      return result;
    } });
    return wrap(original(query));
  };
  await tickWorkFeedback(conn.resolved);
  assert.equal(injected, true);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 0);
  const d = await original('SELECT attempts,state FROM work_feedback_deliveries').first();
  assert.equal(d.attempts, 0); assert.equal(d.state, 'pending');
  env.DB.prepare = original; env.BRIDGE_IDENTITIES_JSON = registry;
});

test('ChatGPT client disable and namespace changes both stop a pending feedback delivery', async t => {
  const { env, f, conn, a } = await setup(t);
  await tickWorkFeedback(conn.resolved);
  const n = await env.DB.prepare('SELECT id FROM work_feedback_notifications').first();
  await env.DB.prepare("UPDATE work_feedback_deliveries SET state='pending',next_at=0").run();
  const before = f.callbacks.filter(x => x.body.name === CREW_EVENT).length;
  conn.resolved.OAUTH_CLIENTS = 'claude';
  assert.equal(identityEnabled(conn.resolved), true, 'the identity itself stays enabled');
  assert.equal(await deliverWorkFeedback(conn.resolved), 0);
  conn.resolved.OAUTH_CLIENTS = 'chatgpt';
  conn.resolved.OWNERSHIP_NAMESPACE = 'capy:another-org';
  assert.equal(await deliverWorkFeedback(conn.resolved), 0);
  env.OWNERSHIP_NAMESPACE = 'capy:another-org';
  assert.equal((await conn.tool('bridge_feedback_get', { ...proof(a), notification_id: n.id })).isError, true);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, before);
});

test('new-thread feedback between provider creation and owner binding is retained', async t => {
  const { env, f, conn, a } = await setup(t), now = Date.now();
  await env.DB.prepare('UPDATE ownership_resources SET updated_at=?').bind(now).run();
  await env.DB.prepare(`INSERT INTO ownership_creations
    (id,namespace,project_id,identity_id,grant_id,worker_id,request_id,request_hash,operation,resource_kind,token_hash,state,
      resource_id,resource_ref,created_at,dispatched_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind('create_fixture', env.OWNERSHIP_NAMESPACE, HARBOR, 'tundra_crew', conn.grant,
    a.worker_id, 'create-fixture', 'fixture-hash', 'threads.create', 'thread', 'fixture-token-hash', 'applied',
    'thread_harbor', 'thread_harbor', now - 200, now - 100, now).run();
  f.threads.get('thread_harbor').messages = [{ id: position(now - 50), source: 'assistant', text: 'A very quick result.', createdAt: new Date(now - 50).toISOString() }];
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, 1);
});

test('a bounded issue history larger than 200 comments stays quiet after inbox retention cleanup', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew'), a = await conn.worker('Lead');
  f.comments.set('HBR-1', { id: 'issue_one', projectId: HARBOR, comments: [] });
  await conn.tool('bridge_owner_claim', { resource_kind: 'issue', resource_id: 'HBR-1', ...proof(a) });
  await subscribe(conn, a, 'issue-owner');
  const owner = await env.DB.prepare('SELECT updated_at FROM ownership_resources').first();
  f.comments.get('HBR-1').comments = Array.from({ length: 300 }, (_, i) => ({ id: 'comment_' + i, body: 'Feedback ' + i,
    author: { kind: 'thread', id: 'captain_one' }, createdAt: new Date(owner.updated_at + i + 1).toISOString() }));
  await tickWorkFeedback(conn.resolved);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM work_feedback_notifications').first()).n, 3);
  const before = f.callbacks.filter(x => x.body.name === CREW_EVENT).length;
  assert.equal(before, 3);
  await env.DB.prepare('DELETE FROM work_feedback_deliveries').run();
  await env.DB.prepare('DELETE FROM work_feedback_notifications').run();
  await tickWorkFeedback(conn.resolved);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM work_feedback_notifications').first()).n, 0);
  assert.equal(f.callbacks.filter(x => x.body.name === CREW_EVENT).length, before);
});

test('a narrowed callback host holds crew and owner wakes without an attempt, and they are sent once it is restored', async t => {
  const { env, f, conn, a, b } = await setup(t);
  const queued = await conn.tool('bridge_task_enqueue', { ...proof(a), target_worker_id: b.worker_id, request_id: 'host-narrowed', prompt: 'Do the thing.' });
  assert.equal(queued.isError, undefined);
  conn.resolved.CALLBACK_HOSTS = 'hooks.example.com';
  await tickCrew(conn.resolved);
  await tickWorkFeedback(conn.resolved);
  const rows = () => env.DB.raw.prepare(`SELECT 'crew' AS kind, state, attempts FROM crew_deliveries
    UNION ALL SELECT 'feedback', state, attempts FROM work_feedback_deliveries ORDER BY 1`).all().map(r => ({ ...r }));
  assert.deepEqual(rows(), [{ kind: 'crew', state: 'pending', attempts: 0 }, { kind: 'feedback', state: 'pending', attempts: 0 }]);
  assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT).length, 0);
  conn.resolved.CALLBACK_HOSTS = 'connectors.api.openai.com';
  const later = Date.now() + 61_000;
  t.mock.method(Date, 'now', () => later);
  await tickCrew(conn.resolved);
  await tickWorkFeedback(conn.resolved);
  assert.deepEqual(rows(), [{ kind: 'crew', state: 'delivered', attempts: 1 }, { kind: 'feedback', state: 'delivered', attempts: 1 }]);
  assert.deepEqual(f.callbacks.filter(c => c.body.name === CREW_EVENT).map(c => c.body.data.kind).sort(), ['task_available', 'work_feedback']);
});

test('owner feedback outside a narrowed project list is held, not cancelled', async t => {
  const { env, f, conn } = await setup(t);
  await tickWorkFeedback(conn.resolved);
  assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT).length, 1);
  env.DB.raw.prepare("UPDATE work_feedback_deliveries SET state='pending', attempts=0, next_at=0").run();
  const registry = JSON.parse(env.BRIDGE_IDENTITIES_JSON);
  registry.tundra_crew.project_ids = ['project_lagoon'];
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify(registry);
  const narrowed = await resolveIdentityEnvironment(env, conn.grant);
  assert.deepEqual(narrowed.CAPY_PROJECT_IDS, ['project_lagoon']);
  await tickWorkFeedback(narrowed);
  assert.deepEqual({ ...env.DB.raw.prepare('SELECT state, attempts FROM work_feedback_deliveries').get() }, { state: 'pending', attempts: 0 });
  assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT).length, 1);
});

test('owner feedback scans wait as Capy says after 429, pause after 401, and back one resource off after 403', async t => {
  const { f, conn } = await setup(t);
  let now = Date.now(), answer = null;
  t.mock.method(Date, 'now', () => now);
  f.intercept(call => call.method === 'GET' && answer ? answer() : null);
  const reads = () => f.calls.filter(c => c.method === 'GET' && c.path.includes('/threads/')).length;
  const scan = async () => { const before = reads(); await tickWorkFeedback(conn.resolved); return reads() - before; };
  answer = () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  assert.equal(await scan(), 1);
  now += 60_000; assert.equal(await scan(), 0, 'waits for Retry-After');
  now += 540_000; answer = () => new Response(null, { status: 401 });
  assert.equal(await scan(), 1);
  now += 9 * 60_000; assert.equal(await scan(), 0, 'a refused key is not retried every minute');
  now += 60_000; answer = () => new Response(null, { status: 403 });
  assert.equal(await scan(), 1);
  now += 9 * 60_000; assert.equal(await scan(), 0, 'a forbidden resource waits ten minutes');
  now += 60_000; answer = null;
  assert.ok(await scan() > 0);
  assert.equal(f.callbacks.filter(c => c.body.name === CREW_EVENT && c.body.data.kind === 'work_feedback').length, 1);
});
