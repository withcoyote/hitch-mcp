import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment, connection, fakeIdentityCapy, HARBOR, LAGOON, HOME } from './identity-fixtures.mjs';

const name = 'bridge_recent_messages', threadId = 'jam_thread';
const A = 'cursor_0000000001', B = 'cursor_0000000002', C = 'cursor_0000000003';
const message = (id, text, source = 'assistant') => ({ id, text, source, authorName: 'private', clientKey: 'private', createdAt: '2026-01-02T00:00:00Z' });
const page = (items, cursor = null, beforeCursor = null) => ({ items, cursor, beforeCursor });

async function setup(t) {
  const env = identityEnvironment(), api = fakeIdentityCapy(t);
  env.CAPY_WORK_OVERVIEW_ENABLED = 'true';
  const client = await connection(env, 'kiwi_crew');
  const input = { id: threadId, projectId: HARBOR, status: 'idle' };
  const pages = new Map([[null, page([message('old','old')], A)], [A, page([], B)], [B, page([message('current','now')])]]);
  const reads = [];
  api.intercept(({path,query}) => {
    if (path.endsWith('/messages')) {
      const params = new URLSearchParams(query);
      const key = params.get('after') ?? (params.has('before') ? 'before-' + params.get('before') : null);
      reads.push(key);
      const value = pages.get(key);
      return typeof value === 'function' ? value() : Response.json(value ?? {});
    }
    return Response.json(input);
  });
  const latest = async (args, c = client) => (await c.tool(name,{threadId,...args})).structuredContent;
  return { env, client, input, reads, pages, latest, api };
}

test('the next call reopens the last assistant page, follows new activity and keeps tool output separate', async t => {
  const { reads, pages, latest, api } = await setup(t);
  const first = await latest();
  assert.equal(first.state,'complete');
  assert.equal(first.lastPageAfter, B);
  assert.equal(first.items[0].text,'now');
  assert.deepEqual(reads,[null,A,B]);
  pages.set(B, page([message('current','edited')], C));
  pages.set(C, page([message('tool','running','tool'),message('blank','   ')]));
  const second = await latest();
  assert.equal(second.items[0].text,'edited');
  assert.equal(second.lastPageAfter, C);
  assert.equal(second.bookmarkUsed, true);
  assert.deepEqual(reads,[null,A,B,B,C]);
  pages.set(C, page([message('changed','new answer')]));
  assert.equal((await latest()).items[0].text,'new answer');
  assert.equal((await latest()).pagesRead,1);
  assert.equal(reads.at(-1),C);
  assert.ok(api.calls.every(row => row.method === 'GET'));
  assert.doesNotMatch(JSON.stringify(second), /private|clientKey|running/);
});

test('a recent window spans groups, keeps order, and is independent of the reply bookmark', async t => {
  const { reads, pages, latest } = await setup(t);
  await latest();
  pages.set(A,page([message('q','question','user'),message('a','answer')],B));
  const args = {mode:'recent',limit:3};
  const out = await latest(args);
  assert.deepEqual(out.items.map(m=>m.id),['q','a','current']);
  assert.deepEqual(reads.slice(-3),[null,A,B]);
  assert.equal((await latest(args)).pagesRead,2);
  assert.deepEqual(reads.slice(-2),[A,B]);
  assert.equal((await latest()).pagesRead,1);
  assert.equal((await latest({refresh:true})).bookmarkUsed,false);
});

test('read budgets support explicit continuation, including a backward fill at the end',async t=>{
  const { latest, pages, reads } = await setup(t);
  const r = await latest({maxPages:2});
  assert.equal(r.state,'incomplete');
  assert.equal(r.nextCursor,B);
  assert.deepEqual(r.items,[]);
  assert.equal((await latest({after:r.nextCursor})).items[0].text,'now');
  pages.set(B,page([message('new','last')],null,C));
  pages.set('before-'+C,page([message('one','old'),message('two','prior')]));
  const tail = await latest({mode:'recent',limit:2,after:B});
  assert.deepEqual(tail.items.map(m=>m.id),['two','new']);
  assert.deepEqual(reads.slice(-2),[B,'before-'+C]);
});

test('repeated cursors, malformed pages, stale positions and oversize text stay explicit',async t=>{
  const { pages, latest } = await setup(t);
  pages.set(A, page([message('x','not final')],A));
  assert.equal((await latest()).state,'unsettled');
  pages.set(A,{items:[]});
  assert.equal((await latest()).error.code,'unverifiable_answer');
  pages.set(A,page([message('x','long'.repeat(5000))]));
  const long = await latest();
  assert.equal(long.items[0].truncated,true);
  assert.ok(long.items[0].text.length <= 8000);
  pages.set(A,()=>new Response(null,{status:400}));
  assert.equal((await latest()).state,'refresh_required');
  pages.set(A, page([]));
  assert.equal((await latest()).bookmarkUsed,false);
});

test('bookmarks are private to a grant and a project, and do not store a reply after deletion', async t=>{
  const { latest, env, input, pages } = await setup(t);
  await latest();
  assert.equal((await latest({},await connection(env,'kiwi_crew'))).bookmarkUsed,false);
  input.projectId=LAGOON;
  assert.equal((await latest()).bookmarkUsed,false);
  pages.set(B,page([]));
  const gone=await latest();
  assert.equal(gone.state,'refresh_required');
  assert.deepEqual(gone.items,[]);
  input.projectId=HOME;
  assert.equal((await latest()).error.code,'project_not_permitted');
});

test('a move or a revoked connection during a read cannot disclose the transcript', async t=>{
  const { input, latest, pages, client, env } = await setup(t);
  pages.set(B,()=>{input.projectId=LAGOON;return Response.json(page([message('x','held back')]));});
  assert.equal((await latest()).error.code,'project_not_permitted');
  pages.set(B,async()=>{
    await env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').bind(client.grant).run();
    return Response.json(page([message('x','held back')]));
  });
  assert.equal((await latest()).error.code,'identity_unavailable');
});

test('a compacted page can be backfilled and a backward cycle cannot look complete', async t => {
  const { latest, pages, reads } = await setup(t);
  await latest();
  pages.set(B, page([], null, A));
  pages.set('before-' + A, page([message('one', 'current answer')], B, null));
  const filled = await latest();
  assert.deepEqual(reads.slice(-2), [B, 'before-' + A]);
  assert.equal(filled.items[0].text, 'current answer');
  assert.equal(filled.lastPageAfter, B);
  assert.equal((await latest()).bookmarkUsed, false);
  pages.set('before-' + A, page([message('two', 'wrong')], B, A));
  const cycle = await latest({ after: B });
  assert.equal(cycle.state, 'unsettled');
  assert.deepEqual(cycle.items, []);
});

test('expired bookmarks start at the first page and read the current final group', async t => {
  const { latest, pages, reads } = await setup(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await latest();
  t.mock.method(Date, 'now', () => now + 601000);
  pages.set(null, page(Array.from({ length: 61 }, (_, i) => message('r' + i, String(i)))));
  const fresh = await latest();
  assert.equal(fresh.bookmarkUsed, false);
  assert.equal(fresh.items[0].text, '60');
  assert.equal(fresh.lastPageAfter, null);
  assert.equal(reads.at(-1), null);
});

test('unexpected cursor and scope arguments make no transcript request',async t=>{
  const { latest, reads }=await setup(t);
  for (const options of [{maxPages:0},{maxPages:17},{threadId:'../other'},{mode:'recent',limit:51},{after:'x'},{projectId:HOME}])
    assert.ok((await latest(options)).error);
  assert.deepEqual(reads,[]);
});

test('a fresh Worker can reuse a position across days, but never an answer or a different grant', async t=>{
  const { env, client, latest, pages, reads } = await setup(t);
  env.CAPY_CATCH_UP_ENABLED='true';
  const first=await latest();
  assert.equal(first.positionStorage,'d1');
  const {recentMessages}=await import('../src/thread-reads.mjs?new-isolate');
  const {resolveIdentityEnvironment}=await import('../src/identities.mjs');
  const cold=async c=>(await recentMessages.run(await resolveIdentityEnvironment(env,c.grant),{threadId},c.grant)).structuredContent;
  pages.set(B,page([message('new','fresh result')]));
  const again=await cold(client);
  assert.equal(again.items[0].text,'fresh result');
  assert.equal(again.bookmarkUsed,true);
  assert.equal(again.pagesRead,1);
  assert.equal(reads.at(-1),B);
  const stored=env.DB.raw.prepare('SELECT * FROM hitch_read_positions').all();
  assert.equal(stored.length,1);
  assert.equal(stored[0].position,B);
  assert.ok(stored[0].expires_at >= Date.now()+6*86400000);
  for(const secret of [client.grant,client.resolved.CAPY_API_KEY,threadId,HARBOR,'fresh result','private'])
    assert.equal(JSON.stringify(stored).includes(secret),false);
  assert.equal((await cold(await connection(env,'kiwi_crew'))).bookmarkUsed,false);
  env.DB.raw.exec('UPDATE hitch_read_positions SET expires_at = 1');
  assert.equal((await cold(client)).bookmarkUsed,false);
  assert.equal((await latest({refresh:true})).bookmarkUsed,false);
});

test('durable bookmarks are discarded on a rejected cursor, and storage failure does not hide a current read',async t=>{
  const { env, latest, pages }=await setup(t);
  env.CAPY_CATCH_UP_ENABLED='true';
  await latest();
  pages.set(B,()=>new Response(null,{status:400}));
  assert.equal((await latest()).state,'refresh_required');
  pages.set(B,page([message('after','new page')]));
  assert.equal((await latest()).bookmarkUsed,false);
  env.DB.raw.exec('DROP TABLE hitch_read_positions');
  const recovered=await latest();
  assert.equal(recovered.positionStorage,'unavailable');
  assert.equal(recovered.bookmarkUsed,false);
  assert.equal(recovered.items[0].text,'new page');
});

test('an authorization change before the final check does not save a new cursor',async t=>{
  const { env, input, latest, pages }=await setup(t);
  env.CAPY_CATCH_UP_ENABLED='true';
  pages.set(B,()=>{input.projectId=LAGOON;return Response.json(page([message('id','private')]));});
  assert.equal((await latest()).error.code,'project_not_permitted');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM hitch_read_positions').get().n,0);
});

test('a long read can resume on another Worker without exposing a partial answer', async t=>{
  const {env,latest,pages,reads}=await setup(t);
  env.CAPY_CATCH_UP_ENABLED='true';
  const first=await latest({maxPages:1});
  assert.equal(first.state,'incomplete');
  assert.equal(first.positionStorage,'d1');
  assert.deepEqual(first.items,[]);
  const second=await latest({maxPages:1});
  assert.equal(second.nextCursor,B);
  assert.equal(second.bookmarkUsed,true);
  assert.deepEqual(second.items,[]);
  const end=await latest({maxPages:1});
  assert.equal(end.state,'complete');
  assert.equal(end.items[0].id,'current');
  assert.deepEqual(reads,[null,A,B]);

  // An unrelated, caller-supplied starting point cannot overwrite a verified bookmark.
  pages.set(C,page([message('unrelated','newer?')],A));
  assert.equal((await latest({after:C,maxPages:1})).state,'incomplete');
  assert.equal((await latest()).items[0].id,'current');
  assert.equal(reads.at(-1),B);
});
