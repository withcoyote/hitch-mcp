import test from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json' with { type: 'json' };
import { environment } from './d1.mjs';
import { call, legacyRpc, REDIRECT, registerClient, rpc, tokens } from './helpers.mjs';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
test('client apps are opt-in and registration never mixes their redirects', async () => {
  const env = environment();
  assert.equal((await registerClient(env, CLAUDE)).status, 400);
  env.OAUTH_CLIENTS = 'chatgpt,claude';
  assert.equal((await registerClient(env, CLAUDE, REDIRECT)).status, 400);
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_clients').get().n, 0);
  for (const uri of [CLAUDE + '?x=1', CLAUDE + '#x', 'https://user@claude.ai/api/mcp/auth_callback',
    'https://claude.ai:8443/api/mcp/auth_callback', 'https://claude.ai.evil.example/api/mcp/auth_callback',
    'http://localhost:3000/callback', 'http://claude.ai/api/mcp/auth_callback']) {
    assert.equal((await registerClient(env, uri)).status, 400, uri);
  }
  assert.equal((await registerClient(env, CLAUDE)).status, 201);
  env.OAUTH_CLIENTS = 'chatgpt,typo';
  assert.equal((await registerClient(env, REDIRECT)).status, 400);
});

test('Claude uses OAuth and ordinary tools in both protocol eras, with no OpenAI events', async () => {
  const env = { ...environment(), OAUTH_CLIENTS: 'chatgpt,claude', DOT_ROUTING_ENABLED: 'true' };
  const access = (await tokens(env, 'claude-test-verifier-'.repeat(3), CLAUDE, 'test')).body.access_token;
  const initialized = await legacyRpc(env, access, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ChatGPT', version: 'spoofed-label' } });
  assert.equal(initialized.status, 200);
  assert.deepEqual(initialized.body.result.capabilities.tools, { listChanged: false });
  assert.deepEqual(initialized.body.result.serverInfo, { name: 'capy-wake-bridge', version: pkg.version, icons: ['/apple-touch-icon.png', '/icon-192.png', '/icon.png']
    .map((path, i) => ({ src: 'https://bridge.example' + path, mimeType: 'image/png', sizes: [['180x180', '192x192', '512x512'][i]] })) });
  assert.equal(initialized.body.result.capabilities.events, undefined);
  const oldTools = await legacyRpc(env, access, 'tools/list');
  assert.ok(oldTools.body.result.tools.some(tool => tool.name === 'capy_thread_get'));
  const newTools = await rpc(env, access, 'tools/list');
  assert.deepEqual(newTools.body.result.tools.map(tool => tool.name), oldTools.body.result.tools.map(tool => tool.name));
  const result = await legacyRpc(env, access, 'tools/call', { name: 'bridge_worker_list', arguments: {} });
  assert.deepEqual(result.body.result.structuredContent, { workers: [] });
  assert.ok((await legacyRpc(env, access, 'events/list')).body.error);
  assert.ok((await rpc(env, access, 'events/list')).body.error);
});

test('a mixed legacy batch keeps a redacted transport summary alongside dispatched tool logs', async t => {
  const env = { ...environment(), OAUTH_CLIENTS: 'claude' };
  const access = (await tokens(env, 'v'.repeat(50), CLAUDE)).body.access_token;
  const logs = [];
  t.mock.method(console, 'log', line => logs.push(JSON.parse(line)));
  const response = await call(env, '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + access,
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify([
    { jsonrpc: '2.0', id: 'private_id', method: 'tools/call', params: { name: 'bridge_thread_watch_list' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'private_name', arguments: { input: 'private_text' } } },
  ]) });
  const replies = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.ok(replies.some(reply => reply.result));
  assert.ok(replies.some(reply => reply.error?.code === -32602));
  assert.deepEqual(logs.sort((a, b) => a.event.localeCompare(b.event)), [
    { event: 'mcp', method: 'batch', status: 200, content_type: 'stream' },
    { event: 'tool', tool: 'bridge_thread_watch_list', ok: true },
  ]);
});

test('MCP rejects untrusted browser Origins and keeps ChatGPT protocol policy', async () => {
  const env = environment(), access = (await tokens(env)).body.access_token;
  for (const origin of ['null', 'http://chatgpt.com', 'https://chatgpt.com:444', 'https://claude.ai', 'https://evil.example']) {
    assert.equal((await legacyRpc(env, access, 'tools/list', {}, origin)).status, 403, origin);
  }
  const incompatible = await legacyRpc(env, access, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Claude', version: 'spoofed-label' } });
  assert.ok(incompatible.body.error, 'caller-controlled name must not enable another client protocol profile');
  assert.equal((await rpc(env, access, 'tools/list')).status, 200);
});

test('empty and malformed MCP bodies retain each client’s SDK parse errors', async () => {
  const env = { ...environment(), OAUTH_CLIENTS: 'chatgpt,claude' };
  for (const [redirect, message] of [[REDIRECT, 'Parse error: the request body is not valid JSON'], [CLAUDE, 'Parse error: Invalid JSON']]) {
    const access = (await tokens(env, 'v'.repeat(50), redirect)).body.access_token;
    const headers = { Authorization: 'Bearer ' + access, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    for (const body of ['', '{"jsonrpc":']) {
      const response = await call(env, '/mcp', { method: 'POST', headers, body });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
      assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: null, error: { code: -32700, message } });
    }
  }
});

test('MCP retains the raw and replacement-decoded UTF-8 limits, including the exact boundary', async () => {
  const env = environment(), access = (await tokens(env)).body.access_token, max = 1_500_000;
  const version = '2026-07-28';
  const headers = { Authorization: 'Bearer ' + access, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
    'mcp-protocol-version': version, 'mcp-method': 'tools/list' };
  const [start, end] = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: {
    'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'test/padding': '#' } } }).split('#').map(text => Buffer.from(text));
  const send = (size, malformed) => {
    const padding = size - start.length - end.length;
    // Each invalid byte becomes one replacement character occupying three UTF-8 bytes.
    const invalid = malformed ? Math.floor(padding / 3) : 0;
    const body = Buffer.concat([start, Buffer.alloc(invalid, 0xff), Buffer.alloc(padding - 3 * invalid, 65), end]);
    return call(env, '/mcp', { method: 'POST', headers, body });
  };
  for (const malformed of [false, true]) {
    const exact = await send(max, malformed);
    assert.equal(exact.status, 200);
    assert.ok((await exact.json()).result);
    const over = await send(max + 1, malformed);
    assert.equal(over.status, 413);
    assert.deepEqual((await over.json()).error, malformed
      ? { code: -32000, message: 'Payload Too Large: Request body must not exceed 1500000 bytes' }
      : { code: -32600, message: 'Request too large' });
  }
});
