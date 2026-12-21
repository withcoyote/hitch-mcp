// Call-site instrumentation for the activity log: thread messages and issue comments, once each, with only safe fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { fakeCapy, rpc, tokens } from './helpers.mjs';
import { identityEnvironment, connection, fakeIdentityCapy, HARBOR } from './identity-fixtures.mjs';
import { setActivityLogEnabled } from '../src/gateway-log.mjs';

async function bridge(t, settings = {}) {
  const env = { ...environment(), TARGET: 'kiwi', ...settings }, access = (await tokens(env)).body.access_token, { capy } = fakeCapy(t);
  const w = { env, access, capy, sent: [], answer: () => Response.json({ ok: true }),
    tool: async (name, args = {}) => (await rpc(env, access, 'tools/call', { name, arguments: args })).body };
  capy.reply = request => { w.sent.push(request); return w.answer(request); };
  return w;
}
const activityRows = env => env.DB.raw.prepare("SELECT identity_id, reason, status, detail FROM gateway_log WHERE kind = 'activity' ORDER BY id")
  .all().map(row => ({ actor: row.identity_id, action: row.reason, destination: row.detail, outcome: row.status }));
const capyRows = env => env.DB.raw.prepare("SELECT reason, detail FROM gateway_log WHERE kind = 'capy' ORDER BY id").all().map(row => ({ ...row }));
const toolError = response => response.result.isError && response.result.structuredContent?.error;
const resultError = result => result.isError && result.structuredContent?.error;

test('a synthetic thread message and issue comment each appear once with actor, action, destination and outcome, without bodies or credentials', async t => {
  const w = await bridge(t);
  const message = 'PRIVATE MESSAGE BODY ' + w.env.CAPY_API_KEY, comment = 'PRIVATE COMMENT BODY ' + w.env.CAPY_API_KEY;
  w.answer = ({ method, path }) => method === 'POST' && path.endsWith('/message') ? Response.json({ id: 'msg_1', deduped: false })
    : method === 'POST' && path.endsWith('/comments') ? Response.json({ id: 'icm_1', body: comment }) : Response.json({ ok: true });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: message, clientKey: 'key-1' })).result.isError, undefined);
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-12', body: comment })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), [
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'sent' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'commented' },
  ]);
  const log = JSON.stringify(w.env.DB.raw.prepare('SELECT * FROM gateway_log').all());
  for (const secret of ['PRIVATE', w.env.CAPY_API_KEY, 'key-1']) assert.equal(log.includes(secret), false, secret);
});

test('a 2xx answer without the new Capy id is recorded as uncertain, not sent or commented', async t => {
  const w = await bridge(t);
  w.answer = () => Response.json({ ok: true });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE MESSAGE', clientKey: 'key-1' })).result.isError, undefined, 'the tool still reports what Capy accepted');
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE COMMENT' })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), [
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'uncertain' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'uncertain' },
  ]);
  assert.equal(JSON.stringify(w.env.DB.raw.prepare('SELECT * FROM gateway_log').all()).includes('PRIVATE'), false);
});

test('refusals and uncertain failures stay visible with fixed labels, and existing Capy error entries are kept', async t => {
  const w = await bridge(t);
  w.answer = () => Response.json({ _tag: 'capy/Forbidden', message: 'PRIVATE capy detail' }, { status: 403 });
  const refused = await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE COMMENT' });
  assert.deepEqual(toolError(refused), { code: 'upstream_http_error', status: 403, tag: 'capy/Forbidden' });
  w.answer = () => Response.json({ message: 'PRIVATE unavailable' }, { status: 503 });
  const uncertain = await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE COMMENT' });
  assert.deepEqual(toolError(uncertain), { code: 'upstream_http_error', status: 503, writeMayHaveSucceeded: true });
  w.answer = () => new Response(new ReadableStream({ pull(controller) { controller.error(new Error('PRIVATE stream failure')); } }), { status: 200 });
  const broken = await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE MESSAGE', clientKey: 'k-broken' });
  assert.deepEqual(toolError(broken), { code: 'response_unreadable', writeMayHaveSucceeded: true });
  const conflict = await w.tool('capy_message_send', { threadId: 'jam_1', text: '[Tundra · assistant] PRIVATE', clientKey: 'k-conflict' });
  assert.deepEqual(toolError(conflict), { code: 'assistant_identity_conflict' });
  assert.deepEqual(activityRows(w.env), [
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'refused' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'uncertain' },
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'uncertain' },
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'refused' },
  ]);
  assert.deepEqual(capyRows(w.env), [
    { reason: 'upstream_http_error', detail: 'capy_issue_comment · HTTP 403' },
    { reason: 'upstream_http_error', detail: 'capy_issue_comment · HTTP 503' },
    { reason: 'response_unreadable', detail: 'capy_message_send' },
  ], 'existing Capy error rows stay for the diagnostic log');
  w.answer = () => new Response('{}', { status: 503 });
  const read = await w.tool('capy_issue_get', { code: 'FOR-12' });
  assert.equal(toolError(read).code, 'upstream_http_error');
  assert.deepEqual(capyRows(w.env).at(-1), { reason: 'upstream_http_error', detail: 'capy_issue_get · HTTP 503' }, 'a read leaves no activity row');
  assert.equal(activityRows(w.env).length, 4);
  const log = JSON.stringify(w.env.DB.raw.prepare('SELECT * FROM gateway_log').all());
  for (const text of ['PRIVATE', 'synthetic', 'unavailable']) assert.equal(log.includes(text), false, text);
});

test('the owner toggle stops optional successes while failures stay recorded, and turning it on resumes', async t => {
  const w = await bridge(t);
  await setActivityLogEnabled(w.env, false);
  w.answer = ({ method, path }) => method === 'POST' && path.endsWith('/message') ? Response.json({ id: 'msg_1', deduped: false })
    : method === 'POST' && path.endsWith('/comments') ? Response.json({ id: 'icm_1' }) : Response.json({ ok: true });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE', clientKey: 'quiet-1' })).result.isError, undefined);
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE' })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), [], 'optional successes are not recorded while activity is off');
  w.answer = () => Response.json({ message: 'PRIVATE unavailable' }, { status: 503 });
  assert.equal(toolError(await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE', clientKey: 'quiet-2' })).writeMayHaveSucceeded, true);
  w.answer = () => Response.json({ _tag: 'capy/Forbidden', message: 'PRIVATE detail' }, { status: 403 });
  assert.equal(toolError(await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE' })).code, 'upstream_http_error');
  assert.deepEqual(activityRows(w.env), [
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'uncertain' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'refused' },
  ], 'failures are recorded even when optional activity is off');
  await setActivityLogEnabled(w.env, true);
  w.answer = ({ method, path }) => method === 'POST' && path.endsWith('/message') ? Response.json({ id: 'msg_2', deduped: false }) : Response.json({ id: 'icm_2' });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_2', text: 'PRIVATE', clientKey: 'loud-1' })).result.isError, undefined);
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-13', body: 'PRIVATE' })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env).slice(-2), [
    { actor: 'legacy', action: 'message_send', destination: 'jam_2', outcome: 'sent' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-13', outcome: 'commented' },
  ]);
});

test('a deduplicated send retry adds no second receipt, while new messages and comments are each recorded once', async t => {
  const w = await bridge(t);
  let deduped = false;
  w.answer = () => Response.json({ id: 'msg_1', deduped });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE', clientKey: 'key-1' })).result.isError, undefined);
  deduped = true;
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE', clientKey: 'key-1' })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), [{ actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'sent' }]);
  w.answer = () => Response.json({ id: 'msg_2', deduped: false });
  assert.equal((await w.tool('capy_message_send', { threadId: 'jam_1', text: 'PRIVATE new', clientKey: 'key-2' })).result.isError, undefined);
  let comment = 'icm_1';
  w.answer = () => Response.json({ id: comment });
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE one' })).result.isError, undefined);
  comment = 'icm_2';
  assert.equal((await w.tool('capy_issue_comment', { code: 'FOR-12', body: 'PRIVATE two' })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), [
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'sent' },
    { actor: 'legacy', action: 'message_send', destination: 'jam_1', outcome: 'sent' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'commented' },
    { actor: 'legacy', action: 'issue_comment', destination: 'FOR-12', outcome: 'commented' },
  ], 'two messages and two comments are each recorded once; the deduplicated retry is not recorded');
});

test('replayed owned sends and comments leave the first receipt only; an uncertain replay stays one uncertain receipt', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  f.threads.set('thread_held', { projectId: HARBOR, messages: [] });
  f.comments.set('HBR-1', { id: 'issue_harbor', projectId: HARBOR, comments: [] });
  const { worker_id, worker_token } = await crew.worker('Build');
  for (const [kind, id] of [['thread', 'thread_harbor'], ['thread', 'thread_held'], ['issue', 'HBR-1']])
    await crew.tool('bridge_owner_claim', { worker_id, worker_token, resource_kind: kind, resource_id: id });
  let posts = 0;
  f.intercept(call => {
    if (call.method === 'POST' && call.path === '/api/v1/threads/thread_harbor/message') { posts++; return Response.json({ id: 'msg_owned', deduped: false }); }
    if (call.method === 'POST' && call.path === '/api/v1/issues/HBR-1/comments') { posts++; return Response.json({ id: 'icm_owned' }); }
    if (call.method === 'POST' && call.path === '/api/v1/threads/thread_held/message') { posts++; return new Response('{}', { status: 503 }); }
    return null;
  });
  const send = { threadId: 'thread_harbor', text: 'PRIVATE owned', clientKey: 'owned-send', bridge_owner: { worker_id, worker_token, epoch: 1, request_id: 'owned-send' } };
  const first = await crew.tool('capy_message_send', send);
  assert.equal(first.isError, undefined, JSON.stringify(first));
  const again = await crew.tool('capy_message_send', send);
  assert.equal(again.structuredContent.duplicate, true);
  const comment = { code: 'HBR-1', body: 'PRIVATE owned comment', bridge_owner: { worker_id, worker_token, epoch: 1, request_id: 'owned-comment' } };
  const said = await crew.tool('capy_issue_comment', comment);
  assert.equal(said.isError, undefined, JSON.stringify(said));
  const saidAgain = await crew.tool('capy_issue_comment', comment);
  assert.equal(saidAgain.structuredContent.duplicate, true);
  assert.equal(posts, 2, 'neither replay reached Capy');
  const uncertainSend = { threadId: 'thread_held', text: 'PRIVATE held', clientKey: 'held-1', bridge_owner: { worker_id, worker_token, epoch: 1, request_id: 'held-1' } };
  const held = await crew.tool('capy_message_send', uncertainSend);
  assert.equal(held.structuredContent.bridge_ownership.state, 'uncertain');
  assert.equal(held.structuredContent.error.writeMayHaveSucceeded, true);
  const heldAgain = await crew.tool('capy_message_send', uncertainSend);
  assert.equal(heldAgain.structuredContent.error.code, 'ownership_operation_pending');
  assert.equal(heldAgain.structuredContent.error.writeMayHaveSucceeded, true);
  assert.equal(posts, 3, 'the pending replay reached nothing');
  assert.deepEqual(activityRows(env), [
    { actor: 'tundra_crew', action: 'message_send', destination: 'thread_harbor', outcome: 'sent' },
    { actor: 'tundra_crew', action: 'issue_comment', destination: 'HBR-1', outcome: 'commented' },
    { actor: 'tundra_crew', action: 'message_send', destination: 'thread_held', outcome: 'uncertain' },
  ]);
});

test('receipts name the acting profile, not the caller\'s text or credentials', async t => {
  const env = identityEnvironment(false), f = fakeIdentityCapy(t);
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  f.comments.set('HBR-1', { id: 'issue_harbor', projectId: HARBOR, comments: [] });
  const tundra = await connection(env, 'tundra_crew'), kiwi = await connection(env, 'kiwi_crew');
  f.intercept(call => {
    if (call.method === 'POST' && call.path === '/api/v1/threads/thread_harbor/message') return Response.json({ id: 'msg_actor', deduped: false });
    if (call.method === 'POST' && call.path === '/api/v1/issues/HBR-1/comments') return Response.json({ id: 'icm_actor' });
    return null;
  });
  const privateText = 'PRIVATE ' + env.TUNDRA_CREW_KEY + ' ' + env.KIWI_CREW_KEY;
  assert.equal((await tundra.tool('capy_message_send', { threadId: 'thread_harbor', text: privateText, clientKey: 'actor-1' })).isError, undefined);
  assert.equal((await kiwi.tool('capy_message_send', { threadId: 'thread_harbor', text: privateText, clientKey: 'actor-2' })).isError, undefined);
  const commented = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: privateText });
  assert.equal(commented.isError, undefined, JSON.stringify(commented));
  assert.deepEqual(activityRows(env), [
    { actor: 'tundra_crew', action: 'message_send', destination: 'thread_harbor', outcome: 'sent' },
    { actor: 'kiwi_crew', action: 'message_send', destination: 'thread_harbor', outcome: 'sent' },
    { actor: 'kiwi_crew', action: 'issue_comment', destination: 'HBR-1', outcome: 'commented' },
  ]);
  const log = JSON.stringify(env.DB.raw.prepare('SELECT * FROM gateway_log').all());
  for (const value of ['PRIVATE', env.TUNDRA_CREW_KEY, env.KIWI_CREW_KEY, 'actor-1', 'actor-2']) assert.equal(log.includes(value), false, value);
});

test('a write Capy accepted but the bridge did not hand back is recorded as uncertain, not success', async t => {
  const env = identityEnvironment(false), f = fakeIdentityCapy(t), kiwi = await connection(env, 'kiwi_crew');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  f.intercept(call => call.method === 'POST' && call.path === '/api/v1/threads/thread_harbor/message'
    ? Response.json({ id: 'msg_home', projectId: 'project_home', deduped: false }) : null);
  const sent = await kiwi.tool('capy_message_send', { threadId: 'thread_harbor', text: 'PRIVATE', clientKey: 'home-1' });
  assert.deepEqual(resultError(sent), { code: 'project_not_permitted', writeMayHaveSucceeded: true });
  assert.deepEqual(activityRows(env), [{ actor: 'kiwi_crew', action: 'message_send', destination: 'thread_harbor', outcome: 'uncertain' }]);
});

test('writes outside thread messages and issue comments leave no activity receipt', async t => {
  const w = await bridge(t);
  w.answer = () => Response.json({ ok: true });
  assert.equal((await w.tool('capy_thread_rename', { threadId: 'jam_1', title: 'PRIVATE RENAME' })).result.isError, undefined);
  assert.equal((await w.tool('capy_threads_pin', { threadIds: ['jam_1'] })).result.isError, undefined);
  assert.deepEqual(activityRows(w.env), []);
});
