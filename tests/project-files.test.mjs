// Project-limited connections upload files for one project and may attach them only inside that project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment, connection, fakeIdentityCapy, HARBOR, LAGOON, HOME } from './identity-fixtures.mjs';

const EXPIRES = '2026-12-21T12:00:00.000Z', url = n => 'https://bucket.r2.cloudflarestorage.com/up/' + n + '?sig=abc';

test('a project-limited connection uploads for its project and attaches through issue, comment and thread paths without duplicates', async t => {
  const env = identityEnvironment(false), f = fakeIdentityCapy(t), kiwi = await connection(env, 'kiwi_crew'), full = await connection(env, 'legacy');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  f.threads.set('thread_lagoon', { projectId: LAGOON, messages: [] });
  f.threads.set('thread_home', { projectId: HOME, messages: [] });
  f.comments.set('HBR-1', { id: 'issue_harbor', projectId: HARBOR, comments: [] });
  f.comments.set('LAG-1', { id: 'issue_lagoon', projectId: LAGOON, comments: [] });
  f.comments.set('HOM-1', { id: 'issue_home', projectId: HOME, comments: [] });
  const posts = { comments: [], issues: [], updates: [], messages: [] }, keys = new Map();
  let next = 0;
  const targets = count => Array.from({ length: count }, () => ({ fileId: 'file_' + (++next), url: url(next), expiresAt: EXPIRES }));
  f.intercept(call => {
    if (call.path === '/api/v1/files' && call.method === 'POST') return Response.json({ targets: targets(call.body.files.length) });
    const comment = /^\/api\/v1\/issues\/([^/]+)\/comments$/.exec(call.path);
    if (comment && call.method === 'POST') {
      posts.comments.push({ code: comment[1], body: call.body, auth: call.auth });
      return Response.json({ id: 'icm_file_' + posts.comments.length, body: call.body.body });
    }
    if (call.path === '/api/v1/issues' && call.method === 'POST') {
      posts.issues.push(call.body);
      return Response.json({ id: 'issue_new', code: 'HBR-2', projectId: call.body.projectId });
    }
    if (call.path === '/api/v1/issues/HBR-1' && call.method === 'PATCH') {
      posts.updates.push(call.body);
      return Response.json({ id: 'issue_harbor', code: 'HBR-1', projectId: HARBOR });
    }
    if (call.path === '/api/v1/threads/thread_harbor/message' && call.method === 'POST') {
      const prior = keys.get(call.body.clientKey);
      if (prior) return Response.json({ id: prior, deduped: true });
      const id = 'msg_' + (posts.messages.length + 1);
      keys.set(call.body.clientKey, id);
      posts.messages.push({ body: call.body, auth: call.auth });
      return Response.json({ id, deduped: false });
    }
    return null;
  });
  const uploads = () => f.calls.filter(call => call.path === '/api/v1/files'), writes = () => posts.comments.length + posts.issues.length + posts.updates.length + posts.messages.length;

  const tools = await kiwi.catalog(), fullTools = await full.catalog();
  for (const name of ['capy_file_upload', 'capy_files_prepare_upload']) {
    const limited = tools.find(tool => tool.name === name), unrestricted = fullTools.find(tool => tool.name === name);
    assert.ok(limited.inputSchema.required.includes('projectId'), name);
    assert.match(limited.inputSchema.properties.projectId.description, /project/i, name);
    assert.match(limited.description, /projectId/, name);
    assert.ok(!('projectId' in unrestricted.inputSchema.properties), name);
    assert.doesNotMatch(unrestricted.description, /projectId/, name);
  }

  const file = { fileId: 'file_1', name: 'handoff.md' };
  const uploaded = await kiwi.tool('capy_file_upload', { name: 'handoff.md', mediaType: 'text/markdown', text: '# Handoff', projectId: HARBOR });
  assert.equal(uploaded.isError, undefined, JSON.stringify(uploaded));
  assert.deepEqual(uploaded.structuredContent, { fileId: 'file_1', name: 'handoff.md', sizeBytes: 9, uploaded: true });
  assert.deepEqual(uploads()[0].body, { files: [{ name: 'handoff.md', mediaType: 'text/markdown', sizeBytes: 9 }] }, 'projectId is gateway-only and is never sent to Capy');
  assert.equal(uploads()[0].auth, 'Bearer test_kiwi_crew');
  assert.deepEqual({ ...env.DB.raw.prepare('SELECT identity_id, project_id FROM bridge_file_scopes WHERE file_id=?').get('file_1') }, { identity_id: 'kiwi_crew', project_id: HARBOR });
  const put = f.callbacks.find(call => call.url === url(1));
  assert.ok(put);
  assert.equal(Buffer.from(put.body).toString(), '# Handoff');
  assert.deepEqual(put.headers, { 'Content-Type': 'text/markdown' });

  const comment = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Handoff attached.', files: [file] });
  assert.equal(comment.isError, undefined, JSON.stringify(comment));
  assert.equal(comment.structuredContent.id, 'icm_file_1');
  assert.deepEqual(posts.comments[0], { code: 'HBR-1', body: { body: 'Handoff attached.', files: [file] }, auth: 'Bearer test_kiwi_crew' });

  const created = await kiwi.tool('capy_issue_create', { projectId: HARBOR, title: 'Handoff', files: [file] });
  assert.equal(created.isError, undefined, JSON.stringify(created));
  assert.equal(created.structuredContent.code, 'HBR-2');
  assert.deepEqual(posts.issues[0], { projectId: HARBOR, title: 'Handoff', files: [file] });

  const updated = await kiwi.tool('capy_issue_update', { code: 'HBR-1', description: 'Attached.', files: [file] });
  assert.equal(updated.isError, undefined, JSON.stringify(updated));
  assert.deepEqual(posts.updates[0], { description: 'Attached.', files: [file] });

  const send = { threadId: 'thread_harbor', text: 'Handoff attached.', clientKey: 'handoff-send-1', files: [file] };
  const sent = await kiwi.tool('capy_message_send', send);
  assert.equal(sent.isError, undefined, JSON.stringify(sent));
  assert.deepEqual(sent.structuredContent, { id: 'msg_1', deduped: false });
  assert.deepEqual(posts.messages[0], { body: { text: 'Handoff attached.', files: [file], clientKey: 'handoff-send-1', delivery: 'queue' }, auth: 'Bearer test_kiwi_crew' });
  const retried = await kiwi.tool('capy_message_send', send);
  assert.equal(retried.isError, undefined, JSON.stringify(retried));
  assert.deepEqual(retried.structuredContent, { id: 'msg_1', deduped: true });
  assert.equal(posts.messages.length, 1, 'a retry with the same clientKey adds no second message');
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM gateway_log WHERE kind='activity' AND reason='message_send' AND status='sent'").get().n, 1, 'a deduplicated retry adds no second receipt');

  const prepared = await kiwi.tool('capy_files_prepare_upload', { projectId: HARBOR, files: [
    { name: 'one.bin', mediaType: 'application/octet-stream', sizeBytes: 2_000_000 },
    { name: 'two.bin', mediaType: 'application/octet-stream', sizeBytes: 3_000_000 }] });
  assert.equal(prepared.isError, undefined, JSON.stringify(prepared));
  assert.deepEqual(prepared.structuredContent, { targets: [{ fileId: 'file_2', url: url(2), expiresAt: EXPIRES }, { fileId: 'file_3', url: url(3), expiresAt: EXPIRES }] });
  assert.deepEqual(uploads()[1].body, { files: [
    { name: 'one.bin', mediaType: 'application/octet-stream', sizeBytes: 2_000_000 },
    { name: 'two.bin', mediaType: 'application/octet-stream', sizeBytes: 3_000_000 }] }, 'upload declarations reach Capy without projectId');
  const preparedFiles = [{ fileId: 'file_2', name: 'one.bin' }, { fileId: 'file_3', name: 'two.bin' }];
  const preparedComment = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Big files', files: preparedFiles });
  assert.equal(preparedComment.isError, undefined, JSON.stringify(preparedComment));
  assert.deepEqual(posts.comments[1].body, { body: 'Big files', files: preparedFiles });

  const before = writes();
  const crossComment = await kiwi.tool('capy_issue_comment', { code: 'LAG-1', body: 'Wrong project', files: [file] });
  assert.deepEqual(crossComment.structuredContent.error, { code: 'files_not_project_scoped' });
  const crossUpdate = await kiwi.tool('capy_issue_update', { code: 'LAG-1', description: 'Wrong project', files: [file] });
  assert.deepEqual(crossUpdate.structuredContent.error, { code: 'files_not_project_scoped' });
  const crossCreate = await kiwi.tool('capy_issue_create', { projectId: LAGOON, title: 'Wrong project', files: [file] });
  assert.deepEqual(crossCreate.structuredContent.error, { code: 'files_not_project_scoped' });
  const crossMessage = await kiwi.tool('capy_message_send', { threadId: 'thread_lagoon', text: 'Wrong project', clientKey: 'cross-1', files: [file] });
  assert.deepEqual(crossMessage.structuredContent.error, { code: 'files_not_project_scoped' });
  const homeComment = await kiwi.tool('capy_issue_comment', { code: 'HOM-1', body: 'Home', files: [file] });
  assert.deepEqual(homeComment.structuredContent.error, { code: 'project_not_permitted' });
  const homeMessage = await kiwi.tool('capy_message_send', { threadId: 'thread_home', text: 'Home', clientKey: 'home-1', files: [file] });
  assert.deepEqual(homeMessage.structuredContent.error, { code: 'project_not_permitted' });
  const unbound = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Unbound', files: [{ fileId: 'file_unbound', name: 'x.txt' }] });
  assert.deepEqual(unbound.structuredContent.error, { code: 'files_not_project_scoped' });
  env.DB.raw.prepare('INSERT INTO bridge_file_scopes (file_id, identity_id, project_id, created_at) VALUES (?,?,?,?)').run('file_other', 'tundra_crew', HARBOR, Date.now());
  const otherProfile = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Other profile', files: [{ fileId: 'file_other', name: 'x.txt' }] });
  assert.deepEqual(otherProfile.structuredContent.error, { code: 'files_not_project_scoped' });
  assert.equal(writes(), before, 'cross-project, out-of-scope and unbound attachments send nothing');

  const lagoonUpload = await kiwi.tool('capy_file_upload', { name: 'lagoon.txt', mediaType: 'text/plain', text: 'lagoon', projectId: LAGOON });
  assert.equal(lagoonUpload.isError, undefined, JSON.stringify(lagoonUpload));
  const lagoonFile = { fileId: lagoonUpload.structuredContent.fileId, name: 'lagoon.txt' };
  const lagoonComment = await kiwi.tool('capy_issue_comment', { code: 'LAG-1', body: 'Lagoon file', files: [lagoonFile] });
  assert.equal(lagoonComment.isError, undefined, JSON.stringify(lagoonComment));
  assert.equal((await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Moved file', files: [lagoonFile] })).structuredContent.error.code, 'files_not_project_scoped');

  const uploadCount = uploads().length;
  assert.equal((await kiwi.tool('capy_file_upload', { name: 'x.txt', mediaType: 'text/plain', text: 'x', projectId: HOME })).structuredContent.error.code, 'project_not_permitted');
  assert.equal((await kiwi.tool('capy_file_upload', { name: 'x.txt', mediaType: 'text/plain', text: 'x' })).structuredContent.error.code, 'invalid_arguments');
  assert.equal((await kiwi.tool('capy_files_prepare_upload', { files: [{ name: 'x.zip', mediaType: 'application/zip', sizeBytes: 10 }] })).structuredContent.error.code, 'invalid_arguments');
  assert.equal((await kiwi.tool('capy_files_prepare_upload', { projectId: HOME, files: [{ name: 'x.zip', mediaType: 'application/zip', sizeBytes: 10 }] })).structuredContent.error.code, 'project_not_permitted');
  assert.equal(uploads().length, uploadCount, 'refused uploads ask nothing of Capy');
});

test('owned sends and comments with files post once, and a refused cross-project retry reserves nothing', async t => {
  const env = identityEnvironment(true), f = fakeIdentityCapy(t), kiwi = await connection(env, 'kiwi_crew');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  f.comments.set('HBR-1', { id: 'issue_harbor', projectId: HARBOR, comments: [] });
  let next = 0;
  const posts = { messages: [], comments: [] };
  f.intercept(call => {
    if (call.path === '/api/v1/files' && call.method === 'POST') return Response.json({ targets: [{ fileId: 'file_' + (++next), url: url(next), expiresAt: EXPIRES }] });
    if (call.path === '/api/v1/threads/thread_harbor/message' && call.method === 'POST') { posts.messages.push(call.body); return Response.json({ id: 'msg_owned', deduped: false }); }
    if (call.path === '/api/v1/issues/HBR-1/comments' && call.method === 'POST') { posts.comments.push(call.body); return Response.json({ id: 'icm_owned' }); }
    return null;
  });
  const { worker_id, worker_token } = await kiwi.worker('Build');
  await kiwi.tool('bridge_owner_claim', { worker_id, worker_token, resource_kind: 'thread', resource_id: 'thread_harbor' });
  const harbor = await kiwi.tool('capy_file_upload', { name: 'handoff.md', mediaType: 'text/markdown', text: 'x', projectId: HARBOR });
  assert.equal(harbor.isError, undefined, JSON.stringify(harbor));
  const file = { fileId: harbor.structuredContent.fileId, name: 'handoff.md' }, proof = { worker_id, worker_token, epoch: 1 };
  const send = { threadId: 'thread_harbor', text: 'Owned handoff.', clientKey: 'owned-file-send', files: [file], bridge_owner: { ...proof, request_id: 'owned-file-send' } };
  const first = await kiwi.tool('capy_message_send', send);
  assert.equal(first.isError, undefined, JSON.stringify(first));
  assert.equal(first.structuredContent.bridge_ownership.state, 'applied');
  assert.deepEqual(posts.messages[0].files, [file]);
  assert.equal('bridge_owner' in posts.messages[0], false);
  const again = await kiwi.tool('capy_message_send', send);
  assert.equal(again.structuredContent.duplicate, true);
  assert.equal(posts.messages.length, 1, 'an owned replay with files does not post again');

  await kiwi.tool('bridge_owner_claim', { worker_id, worker_token, resource_kind: 'issue', resource_id: 'HBR-1' });
  const lagoon = await kiwi.tool('capy_file_upload', { name: 'lagoon.txt', mediaType: 'text/plain', text: 'x', projectId: LAGOON });
  assert.equal(lagoon.isError, undefined, JSON.stringify(lagoon));
  const refused = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Wrong project', files: [{ fileId: lagoon.structuredContent.fileId, name: 'lagoon.txt' }],
    bridge_owner: { ...proof, request_id: 'owned-file-comment' } });
  assert.deepEqual(refused.structuredContent.error, { code: 'files_not_project_scoped' });
  assert.equal(posts.comments.length, 0);
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM ownership_operations WHERE request_id='owned-file-comment'").get().n, 0, 'a file refusal before dispatch reserves no ownership operation');
  const comment = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Owned comment.', files: [file], bridge_owner: { ...proof, request_id: 'owned-file-comment' } });
  assert.equal(comment.isError, undefined, JSON.stringify(comment));
  assert.equal(comment.structuredContent.bridge_ownership.state, 'applied');
  const commentAgain = await kiwi.tool('capy_issue_comment', { code: 'HBR-1', body: 'Owned comment.', files: [file], bridge_owner: { ...proof, request_id: 'owned-file-comment' } });
  assert.equal(commentAgain.structuredContent.duplicate, true);
  assert.equal(posts.comments.length, 1, 'the corrected request posts once and its replay adds nothing');
});
