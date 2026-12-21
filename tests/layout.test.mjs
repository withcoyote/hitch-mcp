// The pages' shared layout: one stylesheet allowed by its hash alone, fonts served by this Worker, and no script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { environment } from './d1.mjs';
import { call, signIn } from './helpers.mjs';
import { CONTENT_SECURITY_POLICY, STYLE, STYLE_HASH, layout } from '../src/layout.mjs';
import { FONTS } from '../src/fonts.mjs';

test('the stylesheet hash in the policy is the stylesheet\'s own, and the policy allows no script, no image from any address and no outside font', () => {
  assert.equal(createHash('sha256').update(STYLE).digest('base64'), STYLE_HASH);
  assert.equal(CONTENT_SECURITY_POLICY, "default-src 'none'; form-action 'self'; style-src 'sha256-" + STYLE_HASH + "'; font-src 'self'; img-src data:");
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
    const name = /<header class=top><span class=mark>(?:<svg.*?<\/svg>)?([A-Za-z ]+)<\/span>/.exec(html)?.[1];
    assert.equal(name, 'Hitch MCP', 'the header carries the name, which does not include Capy');
    assert.equal(html.split('<span>' + name + ', an unofficial MCP gateway for Capy, by Coyote. Not made or endorsed by Capy.</span></footer>').length, 2);
    assert.doesNotMatch(html, /Bridge \/ Capy/);
  }
});

// The band's picture as cells: every path is horizontal runs on half-cell rows (rain: vertical runs on half-cell columns).
const band = html => /<div class="trace" data-s=(\w+)><svg class="sc" viewBox="0 0 1000 40" shape-rendering="crispEdges" aria-hidden="true">(.*?)<\/svg><\/div>/s.exec(html);

test('the band is the river drawn in the page in whole cells: rain and the capybara while a page is live, an empty river when it stopped', async () => {
  const env = environment(), [, state, live] = band((await signIn(env)).html);
  assert.equal(state, 'live');
  assert.match(live, /<rect class="rain" [^>]*fill="url\(#rn\)"\/><g transform="translate\(\d+ \d+\)"><g class="fer">(?:<path [^>]+\/>)+<\/g>/, 'the rain falls behind the capybara');
  for (const path of live.matchAll(/<path stroke="([^"]+)" d="([^"]+)"\/>/g)) {
    assert.match(path[1], /^#[0-9a-f]{6}$/);
    assert.match(path[2], /^(?:(?:M\d+ \d+\.5h\d+)+|(?:M\d+\.5 \d+v\d+)+)$/, 'whole cells only');
  }
  const [, stopped, flat] = band(await (await call(env, '/approve')).text());
  assert.equal(stopped, 'flat');
  assert.doesNotMatch(flat, /class="fer"|class="rain"/);
  assert.match(flat, /<path /, 'the river is still drawn');
  const quiet = band(await layout({ title: 'T', body: '', owner: true }).text());
  assert.equal(quiet[1], 'quiet');
  assert.equal(quiet[2], live, 'a working page shows the same picture; only the stylesheet moves it');
});

test('the header carries the mark: whole cells on a sixteen-cell square, none drawn twice, its four corners cut', async () => {
  const html = (await signIn(environment())).html;
  const mark = /<header class=top><span class=mark><svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">((?:<path stroke="#[0-9a-f]{6}" d="[M0-9 .h]+"\/>)+)<\/svg>[A-Za-z ]+<\/span>/.exec(html)?.[1];
  assert.ok(mark, 'the mark sits before the name');
  const cells = new Set();
  for (const run of mark.matchAll(/M(\d+) (\d+)\.5h(\d+)/g)) for (let x = Number(run[1]); x < Number(run[1]) + Number(run[3]); x++) {
    assert.ok(x < 16 && Number(run[2]) < 16);
    assert.equal(cells.has(x + ',' + run[2]), false, 'no cell is drawn twice');
    cells.add(x + ',' + run[2]);
  }
  assert.ok(cells.size > 0);
  for (const corner of ['0,0', '15,0', '0,15', '15,15']) assert.equal(cells.has(corner), false);
  assert.match(mark, /stroke="#1e3557"/, 'on the navy tile');
  assert.match(mark, /stroke="#b8935f"/, 'the capybara in its fur');
  assert.match(mark, /stroke="#d8432b"/, 'with its one red rider');
});

test('the pictures move by whole cells, the rain and the bob fit the waiting page\'s reload, and all of it stops for reduced motion', () => {
  // The waiting page reloads every four seconds, so each loop must fit a whole number of times into four seconds.
  for (const [name, timing] of [['rain', 'steps\\(\\d+\\)'], ['bob', 'step-end']]) {
    const loop = new RegExp('\\.trace\\[data-s=live\\] \\.\\w+\\{animation:' + name + ' (\\d+)s ' + timing + ' infinite\\}').exec(STYLE);
    assert.ok(loop, name + ' moves in whole steps and loops');
    assert.equal(4 % Number(loop[1]), 0, name + ' fits the reload');
  }
  assert.match(STYLE, /@media \(prefers-reduced-motion:reduce\)\{\*,::before,::after\{animation:none!important;transition:none!important\}\}$/);
  assert.match(STYLE, /:root\{[^}]*--px:4px;[^}]*color-scheme:light\}/);
  assert.match(STYLE, /@media \(max-width:560px\)\{[^@]*:root\{--px:3px\}/, 'a cell is a whole number of pixels at every width');
});

test('nothing on a page is loaded for its pictures: no image, script or animation element, and every reference is to the page itself', async () => {
  const env = environment();
  for (const html of [(await signIn(env)).html, await (await call(env, '/approve')).text(), await layout({ title: 'T', body: '', owner: true, ownerLinks: true }).text()]) {
    assert.doesNotMatch(html, /<image|<img\b|<picture\b|xlink|<script|<animate|<set\b|<foreignObject|background(?:-image)?:url|srcset/i);
    for (const reference of html.matchAll(/(?:href|fill)="(?:url\()?([^")]+)\)?"/g)) assert.match(reference[1], /^(?:#[a-z]+|\/[a-z/-]*(?:\?[^"]*)?|none|data:image\/png;base64,[A-Za-z0-9+/=]+)$/, reference[0]);
  }
});

// A PNG as its rows of colours: only the plain kind the icons are written as (8-bit palette, unfiltered rows).
function png(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n');
  const chunks = {};
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) chunks[bytes.subarray(at + 4, at + 8).toString('latin1')] = bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at));
  const width = chunks.IHDR.readUInt32BE(0), height = chunks.IHDR.readUInt32BE(4), raw = inflateSync(chunks.IDAT);
  assert.deepEqual([...chunks.IHDR.subarray(8)], [8, 3, 0, 0, 0], 'eight bits, palette, not interlaced');
  assert.deepEqual([...chunks.tRNS], [0], 'only the first colour is transparent');
  return Array.from({ length: height }, (_, y) => { assert.equal(raw[y * (width + 1)], 0); return Array.from({ length: width }, (_, x) => {
    const index = raw[y * (width + 1) + 1 + x]; return index ? '#' + chunks.PLTE.subarray(index * 3, index * 3 + 3).toString('hex') : null; }); });
}

test('the tab icon is the mark written into the page itself: the header\'s drawing at 16 pixels and its larger drawing at 32, and no element loads an image', async () => {
  const env = environment();
  for (const html of [(await signIn(env)).html, await (await call(env, '/approve')).text(), await layout({ title: 'T', body: '', owner: true, riders: [{ kind: 'bird', title: 'A', fresh: true }] }).text()]) {
    const icons = [...html.matchAll(/<link rel="icon" type="image\/png" sizes="(\d+)x\1" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/g)];
    assert.deepEqual(icons.map(icon => icon[1]), ['16', '32']);
    assert.equal(html.split('data:').length, 3, 'nothing else in the page is a data: address');
    assert.ok(html.indexOf('<link rel="icon"') < html.indexOf('</head>'));
    const [small, large] = icons.map(icon => png(Buffer.from(icon[2], 'base64')));
    // The 16-pixel icon is the header's mark, cell for cell.
    const mark = /<span class=mark><svg viewBox="0 0 16 16"[^>]*>(.*?)<\/svg>/.exec(html)[1], cells = Array.from({ length: 16 }, () => Array(16).fill(null));
    for (const path of mark.matchAll(/<path stroke="(#[0-9a-f]{6})" d="([^"]+)"\/>/g)) for (const run of path[2].matchAll(/M(\d+) (\d+)\.5h(\d+)/g))
      for (let x = Number(run[1]); x < Number(run[1]) + Number(run[3]); x++) cells[Number(run[2])][x] = path[1];
    assert.deepEqual(small, cells);
    // The 32-pixel icon is its own drawing: the same sky, capybara and red rider.
    assert.equal(large.length, 32);
    assert.ok(large.every(row => row.length === 32));
    for (const colour of ['#1e3557', '#b8935f', '#d8432b']) assert.ok(small.flat().includes(colour) && large.flat().includes(colour), colour);
    for (const [x, y] of [[0, 0], [31, 0], [0, 31], [31, 31]]) assert.equal(large[y][x], null, 'its corners are cut like the small one\'s');
    assert.doesNotMatch(html, /<img\b|<image\b|<picture\b|background(?:-image)?:url|srcset/i);
  }
});

test('owner pages link directly to Connections, Logs and Recovery in the header, mark the current page and keep the footer to the byline', async () => {
  const headerOf = async options => /<header class=top>.*?<\/header>/.exec(await layout({ title: 'T', body: '', ...options }).text())?.[0];
  const connections = await headerOf({ owner: true, ownerLinks: true, section: 'connections' });
  assert.match(connections, /<nav class="nav" aria-label="Owner pages"><a href="\/approve" aria-current="page">Connections<\/a><a href="\/owner\/logs">Logs<\/a><\/nav>/);
  assert.doesNotMatch(connections, /owner-recovery/);
  const logs = await headerOf({ owner: true, ownerLinks: 'recovery', section: 'logs' });
  assert.match(logs, /<nav class="nav" aria-label="Owner pages"><a href="\/approve">Connections<\/a><a href="\/owner\/logs" aria-current="page">Logs<\/a><a href="\/owner-recovery">Recovery<\/a><\/nav>/);
  const recovery = await headerOf({ owner: true, ownerLinks: 'recovery', section: 'recovery' });
  assert.match(recovery, /<a href="\/owner-recovery" aria-current="page">Recovery<\/a>/);
  const plain = await layout({ title: 'T', body: '', owner: true }).text();
  assert.doesNotMatch(plain, /<nav /);
  assert.match(plain, /<footer class="foot"><span>Hitch MCP, an unofficial MCP gateway for Capy, by Coyote\. Not made or endorsed by Capy\.<\/span><\/footer>/);
  assert.match(STYLE, /\.nav\{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid var\(--line\);border-radius:12px/);
  assert.match(STYLE, /\.nav a\[aria-current=page\]\{[^}]*background:var\(--field\)/);
  assert.match(STYLE, /@media \(max-width:720px\)\{\.ctx-more\{display:none\}\}/);
  assert.match(STYLE, /@media \(max-width:560px\)\{[^@]*\.nav\{order:3;display:flex;width:100%\}[^@]*\.nav a\{flex:1;justify-content:center;min-height:44px/);
});

test('the reload address is escaped like every other attribute value', async () => {
  const html = await layout({ title: 'T', body: '', refresh: '/authorize/continue?request=a&b="><script>x</script>', refreshSeconds: '2"><x' }).text();
  assert.match(html, /<meta http-equiv="refresh" content="0;url=\/authorize\/continue\?request=a&amp;b=&quot;&gt;&lt;script&gt;x&lt;\/script&gt;">/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(await layout({ title: 'T', body: '', refresh: '/authorize/continue?request=r1', refreshSeconds: 2 }).text(),
    /<meta http-equiv="refresh" content="2;url=\/authorize\/continue\?request=r1">/);
});
