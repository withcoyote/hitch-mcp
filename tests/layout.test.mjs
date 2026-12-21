// The pages' shared layout: one stylesheet allowed by its hash alone, fonts served by this Worker, and no script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { environment } from './d1.mjs';
import { call, signIn } from './helpers.mjs';
import { CONTENT_SECURITY_POLICY, STYLE, STYLE_HASH, layout } from '../src/layout.mjs';
import { FONTS } from '../src/fonts.mjs';

test('the stylesheet hash in the policy is the stylesheet\'s own, and the policy allows no script, image or outside font', () => {
  assert.equal(createHash('sha256').update(STYLE).digest('base64'), STYLE_HASH);
  assert.equal(CONTENT_SECURITY_POLICY, "default-src 'none'; form-action 'self'; style-src 'sha256-" + STYLE_HASH + "'; font-src 'self'");
  assert.equal(STYLE.includes('</'), false, 'nothing in the stylesheet can close its element');
  for (const url of STYLE.matchAll(/url\(([^)]*)\)/g)) assert.match(url[1], /^\/assets\/fonts\/[a-z0-9-]+\.[0-9a-f]{12}\.woff2$/);
});

test('a page carries the stylesheet exactly once, no script and no inline style attribute', async () => {
  const s = await signIn(environment());
  assert.equal(s.headers.get('Content-Security-Policy'), CONTENT_SECURITY_POLICY);
  assert.equal(s.html.split('<style>' + STYLE + '</style>').length, 2);
  assert.doesNotMatch(s.html, /<script|\son[a-z]+=|\sstyle=/i);
});

test('the layout escapes the title and the host it is given', async () => {
  const html = await layout({ title: 'A <b>"title"', body: '', host: '<i>host</i>' }).text();
  assert.match(html, /<title>A &lt;b&gt;&quot;title&quot;<\/title>/);
  assert.match(html, /&lt;i&gt;host&lt;\/i&gt;/);
  assert.doesNotMatch(html, /<b>|<i>host/);
});

test('each font the stylesheet names is served from its own address, kept for a year, and is a woff2 file', async () => {
  const named = [...STYLE.matchAll(/url\(\/assets\/fonts\/([^)]+)\)/g)].map(match => match[1]);
  assert.deepEqual(named.sort(), Object.keys(FONTS).sort());
  for (const name of named) {
    const response = await call(environment(), '/assets/fonts/' + name);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'font/woff2');
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2');
    assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0, 12), name.split('.')[1], 'the name carries the content hash');
  }
  assert.equal((await call(environment(), '/assets/fonts/other.woff2')).status, 404);
});

test('every human-facing page answers in the layout, under the same policy, whatever route and outcome', async () => {
  const env = environment();
  for (const [path, status] of [['/approve', 403], ['/owner-recovery', 403], ['/authorize/continue?request=none', 200],
    ['/authorize?response_type=code&client_id=nope&redirect_uri=x', 200]]) {
    const response = await call(env, path);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('Content-Security-Policy'), CONTENT_SECURITY_POLICY, path);
    const html = await response.text();
    assert.ok(html.includes('<style>' + STYLE + '</style>'), path);
    assert.match(html, /<div class="trace" data-s=flat>/, path + ' shows a stopped trace');
  }
});

test('every page names the product once in its header and says underneath whose it is and that Capy did not make it', async () => {
  const env = environment();
  for (const html of [(await signIn(env)).html, await (await call(env, '/approve')).text(), await layout({ title: 'T', body: '', owner: true, ownerLinks: true }).text()]) {
    const name = /<header class=top><span class=mark>(?:<svg.*?<\/svg>)?([A-Za-z]+)<\/span>/.exec(html)?.[1];
    assert.ok(name, 'the header carries the name');
    assert.equal(html.split('<span>' + name + ' for Capy, by Coyote. Not made or endorsed by Capy.</span></footer>').length, 2);
    assert.doesNotMatch(html, /Bridge \/ Capy/);
  }
});
