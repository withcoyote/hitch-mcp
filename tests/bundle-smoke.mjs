// Run explicitly after the build. Exercise both exported handlers without importing src/.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { environment } from './d1.mjs';
import { ORIGIN, connect, executionContext, legacyRequest, mockOwner, readRpc, rpcRequest } from './worker-client.mjs';

test('compiled Worker handles OAuth, ChatGPT JSON, Claude SSE and an idle scheduled tick, with Zod in English only', async t => {
  const env = { ...environment(), OAUTH_CLIENTS: 'chatgpt,claude', CALLBACK_HOSTS: '' };
  t.after(() => env.DB.raw.close());
  const owner = await mockOwner(t, env);
  const { default: worker } = await import('../dist/worker.js');
  const { ctx, pending } = executionContext();
  const request = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, ctx);
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { service: 'capy-wake-bridge', status: 'ok', problems: [] });
  const denied = await request('/mcp', rpcRequest(null, 'tools/list'));
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('WWW-Authenticate'), /^Bearer /);
  assert.equal((await request('/approve')).status, 403);

  const chat = (await connect(request, env, owner)).body.access_token;
  const claude = (await connect(request, env, owner, 'https://claude.ai/api/mcp/auth_callback')).body.access_token;
  async function rpc(access, method, params) {
    const legacy = access === claude;
    const init = (legacy ? legacyRequest : rpcRequest)(access, method, params);
    const response = await request('/mcp', init);
    assert.equal(response.status, 200, method);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.match(response.headers.get('Content-Type'), legacy ? /^text\/event-stream/ : /^application\/json/);
    const body = await readRpc(response);
    assert.equal(body.id, 1);
    assert.equal(body.error, undefined);
    return body.result;
  }

  const server = { name: 'capy-wake-bridge', version: pkg.version, icons: [['/apple-touch-icon.png', '180x180'], ['/icon-192.png', '192x192'], ['/icon.png', '512x512']]
    .map(([path, size]) => ({ src: ORIGIN + path, mimeType: 'image/png', sizes: [size] })) };
  const icon = await request('/icon.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('Content-Type'), 'image/png');
  const discovery = await rpc(chat, 'server/discover');
  assert.deepEqual(discovery._meta['io.modelcontextprotocol/serverInfo'], server);
  assert.ok(discovery.capabilities.events);
  const session = await rpc(claude, 'initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  assert.deepEqual(session.serverInfo, server);
  assert.ok(!session.capabilities.events);
  const names = async access => (await rpc(access, 'tools/list')).tools.map(tool => tool.name);
  const tools = await names(chat);
  assert.ok(tools.includes('capy_projects_list') && tools.includes('bridge_thread_watch_add'));
  assert.deepEqual(await names(claude), tools.filter(name => !['bridge_thread_watch_add', 'bridge_thread_watch_remove'].includes(name)));

  assert.equal(pending.length, 0);
  await worker.scheduled({}, env, ctx);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  for (const access of [chat, claude]) {
    const { structuredContent: status } = await rpc(access, 'tools/call', { name: 'bridge_status', arguments: {} });
    assert.equal(status.target, env.TARGET);
    assert.equal(status.active_subscriptions, 0);
    assert.ok(Number.isFinite(Date.parse(status.last_tick)));
  }
  // build.mjs leaves Zod's other languages out. If a Zod or SDK update brings them back by another import, or that
  // stops working, the bundle grows by about a quarter and an Indonesian message is in it again.
  const malformed = await readRpc(await request('/mcp', rpcRequest(chat, 'tools/call', { name: 5 })));
  assert.equal(malformed.error.code, -32602);
  assert.match(malformed.error.message, /Invalid input: expected string, received number/, 'Zod still answers in English');
  env.OAUTH_CLIENTS = 'claude';
  assert.equal((await request('/mcp', rpcRequest(chat, 'tools/list'))).status, 401);
  const bytes = readFileSync(new URL('../dist/worker.js', import.meta.url));
  assert.equal(bytes.includes('Input tidak valid'), false, 'a non-English Zod locale is bundled');
  assert.ok(bytes.length < 900_000, 'dist/worker.js is ' + bytes.length + ' bytes');
  t.diagnostic('dist/worker.js · ' + bytes.length + ' bytes · SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
});
