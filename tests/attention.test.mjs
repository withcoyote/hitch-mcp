import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment, connection, fakeIdentityCapy, HARBOR, HOME } from './identity-fixtures.mjs';

const captain = { id: 'jam_captain', projectId: HARBOR, name: 'Example', status: 'waiting', archived: false,
  needsYou: false, owed: false, crewNeedsYou: 0, crewCount: 1, hasUnreads: true, description: 'private' };
const crew = { id: 'jam_crew', projectId: HARBOR, title: 'Fix search', status: 'idle', archived: false,
  needsYou: false, owed: false, captain: { jamId: captain.id }, usage: 'private' };
const name = 'bridge_attention_inbox';

async function setup(t) {
  const env = identityEnvironment(), api = fakeIdentityCapy(t);
  env.CAPY_WORK_OVERVIEW_ENABLED = 'true';
  const c = await connection(env, 'kiwi_crew');
  const data = { page: { items: [captain], cursor: null }, roster: { items: [crew] } };
  api.intercept(({path}) => {
    if (path === '/api/v1/captains') return Response.json(data.page);
    if (path.endsWith('/crew')) return Response.json(data.roster);
    if (path === '/api/v1/captains/' + captain.id) return Response.json(data.page.items[0]);
  });
  return { env, c, api, data, inbox: async args => (await c.tool(name, args)).structuredContent };
}

test('waiting and unread alone need one list call, with no crew or conversation reads', async t => {
  const { c, api, env, inbox } = await setup(t);
  const first = await inbox();
  assert.equal(first.complete, true);
  assert.deepEqual(first.items, []);
  assert.equal(first.crewListsRead, 0);
  assert.equal(first.captainsChecked, 1);
  assert.equal(first.coverage, 'captain_flags');
  assert.deepEqual(api.calls.map(r => [r.path,r.query,r.method]), [['/api/v1/captains','?limit=50','GET']]);
  env.CAPY_WORK_OVERVIEW_ENABLED = 'TRUE';
  assert.equal((await c.catalog()).some(t => t.name === name), false);
});

test('report direct questions, owed replies and failed threads, checking flagged crews only', async t => {
  const { api, data, inbox } = await setup(t);
  data.page.items = [{ ...captain, ask: { kind: 'conversation', text: 'Approve?', key: 'private' }, crewNeedsYou: 1, crewCount: 3 },
    { ...captain, id: 'other', owed: true }, { ...captain, id: 'hidden', projectId: HOME, crewNeedsYou: 1 }];
  data.roster.items = [{ ...crew, needsYou: true, ask: { kind: 'environment', text: 'private' } },
    { ...crew, id: 'failed', status: 'failed' }, { ...crew, id: 'quiet' }];
  const out = await inbox();
  assert.equal(out.complete, true);
  assert.equal(out.captainsChecked, 2);
  assert.deepEqual(out.items.map(row => row.id).sort(), ['failed',crew.id,captain.id,'other'].sort());
  assert.equal(out.items.find(row => row.id === captain.id).ask.text, 'Approve?');
  assert.equal(out.items.find(row => row.id === crew.id).ask.kind, 'environment');
  assert.equal(out.items.find(row => row.id === 'other').owed, true);
  assert.doesNotMatch(JSON.stringify(out), /private|hidden/);
  assert.deepEqual(api.calls.map(r => r.path), ['/api/v1/captains','/api/v1/captains/jam_captain/crew']);
});

test('a full check can surface a failed crew member without a request flag', async t => {
  const { data, inbox } = await setup(t);
  data.roster.items = [{ ...crew, status: 'failed' }];
  const out = await inbox({ includeAllCrews: true });
  assert.equal(out.coverage, 'crew_rosters');
  assert.equal(out.items[0].status, 'failed');
  assert.equal(out.complete, true);
});

test('an empty filtered page continues, repeated cursors stop, and project filters fail closed', async t => {
  const { data, inbox, api } = await setup(t);
  data.page = { items: [{ ...captain, projectId: HOME }], cursor: '123:page' };
  const out = await inbox();
  assert.deepEqual(out.items, []);
  assert.equal(out.complete, false);
  assert.equal(out.nextCursor, data.page.cursor);
  assert.equal((await inbox({ cursor: out.nextCursor })).error.code, 'unverifiable_answer');
  assert.equal((await inbox({ projectId: HOME })).error.code,'project_not_permitted');
  assert.equal(api.calls.length, 2);
});

test('missing signals, count drift and cross-project roster rows cannot produce an all-clear', async t => {
  const { data, inbox } = await setup(t);
  data.page.items = [{ ...captain, needsYou: undefined, crewNeedsYou: undefined }];
  data.roster.items = [{ ...crew, id: 'secret', projectId: HOME }];
  const out = await inbox();
  assert.equal(out.complete, false);
  assert.doesNotMatch(JSON.stringify(out), /secret/);
  assert.ok(out.unresolved.some(r => r.captainId === captain.id));
  data.page.items = [{ ...captain, crewNeedsYou: 1 }];
  data.roster.items = [crew];
  assert.equal((await inbox()).complete, false);
  data.roster.items = [{ ...crew, needsYou: true, captain: { jamId: 'wrong' } }];
  assert.equal((await inbox()).complete, false);
});

test('a missing crew signal remains visible even if the roster was quiet', async t => {
  const { data, inbox } = await setup(t);
  data.page.items = [{ ...captain, crewNeedsYou: undefined }];
  const r = await inbox();
  assert.equal(r.complete, false);
  assert.equal(r.crewListsRead, 1);
  assert.deepEqual(r.unresolved, [{ captainId: captain.id, reason: 'missing_flags' }]);
  data.page.items = [{ bad: true }];
  assert.equal((await inbox()).error.code, 'unverifiable_answer');
});

test('keep known signals if one roster is unavailable, and withhold device request text', async t => {
  const { data, inbox, api } = await setup(t);
  data.page.items = [{ ...captain, crewNeedsYou: 1, ask: { kind: 'conversation', requestKind: 'device_execution', text: 'private path' } },
    { ...captain, id: 'other', status: 'failed' }];
  api.intercept(({path}) => path.endsWith('/crew') ? new Response('private', { status: 403 }) : Response.json(data.page));
  const r = await inbox();
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 2);
  assert.equal(r.unresolved[0].reason, 'roster_unavailable');
  assert.doesNotMatch(JSON.stringify(r), /private/);
});

test('the inbox caps crew requests and supports a specific Captain follow-up', async t => {
  const { data, api, inbox } = await setup(t);
  data.page.items = Array.from({ length: 12 }, (_, i) => ({ ...captain, id: 'cap_' + i, crewNeedsYou: 1 }));
  const out = await inbox();
  assert.equal(out.complete, false);
  assert.equal(out.crewListsRead, 8);
  assert.equal(api.calls.length, 9);
  assert.ok(out.unresolved.some(r => r.captainId === 'cap_11' && r.reason === 'crew_budget'));
  data.page.items = [captain];
  assert.equal((await inbox({ captainId: captain.id })).crewListsRead, 1);
  assert.equal((await inbox({ captainId: captain.id, cursor: '123:page' })).error.code, 'invalid_arguments');
});
