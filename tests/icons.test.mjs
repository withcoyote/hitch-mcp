// The app icon: public routes on this Worker and the icons MCP clients are told about in serverInfo.
import test from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json' with { type: 'json' };
import { environment } from './d1.mjs';
import { call, ORIGIN, rpc, tokens } from './helpers.mjs';
import { layout } from '../src/layout.mjs';

const ICONS = [
  { src: ORIGIN + '/apple-touch-icon.png', mimeType: 'image/png', sizes: ['180x180'] },
  { src: ORIGIN + '/icon-192.png', mimeType: 'image/png', sizes: ['192x192'] },
  { src: ORIGIN + '/icon.png', mimeType: 'image/png', sizes: ['512x512'] },
];

test('the icons are served without sign-in, kept for a week, drawable from other sites, and are the images they claim', async () => {
  const env = environment();
  for (const { src, sizes: [size] } of ICONS) {
    const response = await call(env, new URL(src).pathname);
    assert.equal(response.status, 200, src);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=604800');
    assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), size);
  }
  const ico = await call(env, '/favicon.ico');
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get('Content-Type'), 'image/x-icon');
  assert.equal(ico.headers.get('Cache-Control'), 'public, max-age=604800');
  const bytes = Buffer.from(await ico.arrayBuffer());
  assert.deepEqual([bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt16LE(4)], [0, 1, 2], 'an icon file holding two images');
  assert.deepEqual([bytes[6], bytes[22]], [16, 32]);
  // Its two images are the pages' own tab icons, byte for byte, so the tab and the favicon are the same capybara.
  const html = await (await layout({ title: 'T', body: '' })).text();
  const tabs = [...html.matchAll(/<link rel="icon" type="image\/png" sizes="(\d+)x\1" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/g)].map(icon => icon[2]);
  const entries = [0, 1].map(i => bytes.subarray(bytes.readUInt32LE(6 + 16 * i + 12), bytes.readUInt32LE(6 + 16 * i + 12) + bytes.readUInt32LE(6 + 16 * i + 8)).toString('base64'));
  assert.deepEqual(entries, tabs);
  assert.equal((await call(env, '/icon.png', { method: 'POST' })).status, 405);
  assert.equal((await call(env, '/icon-512.png')).status, 404);
});

test('serverInfo lists the icons at the connected origin in server/discover and on every modern result (client-profiles covers initialize)', async () => {
  const env = { ...environment(), OAUTH_CLIENTS: 'chatgpt' };
  const access = (await tokens(env)).body.access_token;
  const discovery = await rpc(env, access, 'server/discover');
  assert.equal(discovery.status, 200);
  assert.deepEqual(discovery.body.result._meta['io.modelcontextprotocol/serverInfo'], { name: 'capy-wake-bridge', version: pkg.version, icons: ICONS });
  const listed = await rpc(env, access, 'tools/list');
  assert.deepEqual(listed.body.result._meta['io.modelcontextprotocol/serverInfo'].icons, ICONS, 'every modern result names the server');
});
