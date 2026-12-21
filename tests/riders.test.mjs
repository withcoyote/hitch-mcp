// The owner's picture of who is connected: the capybara in the band carries one rider for each live connection, no two
// of them alike, piled up when there are many, and the one just approved drops in. It is drawn in the page from SVG and
// CSS alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { call, continueSignIn, exchangeCode, ORIGIN, signIn } from './helpers.mjs';
import { randomToken, sha256hex } from '../src/crypto.mjs';
import { CONTENT_SECURITY_POLICY, STYLE, cast, layout } from '../src/layout.mjs';

const TEAM = 'https://riders.cloudflareaccess.com', AUD = 'r'.repeat(64), OWNER = 'owner@example.com';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect', CLAUDE = 'https://claude.ai/api/mcp/auth_callback', OTHER = 'https://agents.example.org/oauth/callback';
const DAY = 86_400_000;
const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const published = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'riders-key' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt() {
  const seconds = Math.floor(Date.now() / 1000);
  const signed = part({ alg: 'RS256', kid: published.kid }) + '.' + part({ iss: TEAM, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 300 });
  return signed + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(signed))).toString('base64url');
}
function bridge(t, names = { heron: 'Heron', wren: 'Wren', otter: 'Otter' }) {
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(String(url), TEAM + '/cdn-cgi/access/certs'); return Response.json({ keys: [published] }); });
  const env = { ...environment(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER, OAUTH_CLIENTS: 'chatgpt,claude', OAUTH_REDIRECT_URIS: OTHER, SECOND_KEY: 'capy_second', THIRD_KEY: 'capy_third' };
  const keys = ['CAPY_API_KEY', 'SECOND_KEY', 'THIRD_KEY'];
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify(Object.fromEntries(Object.entries(names).map(([id, name], index) =>
    [id, { name, credential_binding: keys[index], actor_id: 'user_' + id, target: id, project_ids: '*', enabled: true }])));
  return env;
}
// A live connection: a client registered at one app's address, holding an unexpired token, approved for a profile.
async function connected(env, identity, redirect, approvedAt) {
  const grant = 'grant_' + randomToken(18), client = 'client_' + randomToken(18), at = Date.now();
  env.DB.raw.prepare('INSERT INTO oauth_clients (id,redirect_uris,created_at) VALUES (?,?,?)').run(client, JSON.stringify([redirect]), at);
  env.DB.raw.prepare('INSERT INTO oauth_tokens (hash,kind,client_id,grant_id,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(await sha256hex(randomToken()), 'access', client, grant, at, at + 3_600_000);
  env.DB.raw.prepare('INSERT INTO oauth_grant_identities (grant_id,identity_id,approved_at) VALUES (?,?,?)').run(grant, identity, approvedAt);
}
const ownerPage = async env => (await call(env, '/approve', { headers: { 'Cf-Access-Jwt-Assertion': await jwt() } })).text();
// The ten riders, in the order the page names their pictures: ra to rj.
const KINDS = ['bird', 'robot', 'frog', 'heron', 'pilgrim', 'turtle', 'cat', 'owl', 'rabbit', 'octopus'];
const kindOf = id => KINDS[id.charCodeAt(1) - 97];
// The band a page draws: its state, how many cells it grew upward, and its picture.
function band(html) {
  const found = /<div class="trace" data-s=(\w+)(?: data-up=(\d+))?><svg class="sc" viewBox="0 (-?\d+) 1000 (\d+)" [^>]*>(.*?)<\/svg><\/div>/s.exec(html);
  return found && { state: found[1], up: Number(found[2] ?? 0), top: Number(found[3]), height: Number(found[4]), picture: found[5] };
}
// The riders in it in the order they came aboard: who, where the picture starts, the tooltip, and whether it is dropping in.
const riders = html => [...band(html).picture.matchAll(/<use href="#(r[a-j])" x="(-?\d+)" y="(-?\d+)"( class="new")?><title>([^<]*)<\/title><\/use>/g)]
  .map(match => ({ kind: kindOf(match[1]), x: Number(match[2]), y: Number(match[3]), dropping: Boolean(match[4]), title: match[5] }));
const said = html => riders(html).map(({ kind, title, dropping }) => ({ kind, title, dropping }));
// The riders pictured beside the connections in the list, top to bottom.
const listed = html => [...html.matchAll(/<li class="row"><span>([^<]*)<span class="sub">.*?<\/span><\/span><\/span><svg class="ri" viewBox="0 0 \d+ \d+" shape-rendering="crispEdges" aria-hidden="true"><use href="#(r[a-j])" x="\d+" y="\d+"\/><\/svg><form /g)]
  .map(match => [kindOf(match[2]), match[1]]);
// A drawing as its cells, 'across,down' to colour, moved by x and y.
function cells(paths, x = 0, y = 0) {
  const filled = new Map();
  for (const path of paths.matchAll(/<path stroke="(#[0-9a-f]{6})" d="([^"]+)"\/>/g)) for (const run of path[2].matchAll(/M(\d+) (\d+)\.5h(\d+)/g))
    for (let across = Number(run[1]); across < Number(run[1]) + Number(run[3]); across++) filled.set((across + x) + ',' + (Number(run[2]) + y), path[1]);
  return filled;
}
// The pictures a page names, by kind.
const pictures = html => Object.fromEntries([...band(html).picture.matchAll(/<g id="(r[a-j])">((?:<path [^>]+\/>)+)<\/g>/g)].map(match => [kindOf(match[1]), cells(match[2])]));
// What is drawn where in the capybara's own picture: the capybara, then each rider where it rides.
function pile(html) {
  const drawn = pictures(html), capybara = cells(/<g class="fer[^"]*">((?:<path [^>]+\/>)+)/.exec(band(html).picture)[1]);
  return { capybara, aboard: riders(html).map(rider => ({ ...rider, cells: new Map([...drawn[rider.kind]].map(([cell, colour]) => {
    const [across, down] = cell.split(',').map(Number); return [(across + rider.x) + ',' + (down + rider.y), colour]; })) })) };
}
// One drawing stands on another when some cell of it is in, or straight above, a cell of the other.
const standsOn = (upper, lower) => [...upper.keys()].some(cell => { const [across, down] = cell.split(',').map(Number); return lower.has(cell) || lower.has(across + ',' + (down + 1)); });
const span = filled => { const at = [...filled.keys()].map(cell => cell.split(',').map(Number)), across = at.map(cell => cell[0]), down = at.map(cell => cell[1]);
  return { left: Math.min(...across), right: Math.max(...across), top: Math.min(...down), bottom: Math.max(...down) }; };
// The capybara's picture starts nine cells down the band, which is 40 cells tall before it grows.
const DOWN = 9, BAND = 40;
// A page with these kinds aboard, the first aboard longest.
const carrying = kinds => layout({ title: 'T', body: '', owner: true, riders: kinds.map(kind => ({ kind, title: kind, fresh: false })) }).text();

test('the owner\'s page draws one rider for each live connection: its profile and app alone choose who, the tooltip names them, the longest approved stands in front', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'wren', CHATGPT, now - 2 * DAY);
  await connected(env, 'heron', CLAUDE, now - 9 * DAY);
  await connected(env, 'otter', OTHER, now - DAY);
  const html = await ownerPage(env);
  // These profiles through these apps are always these riders. A change here changes who every deployed connection is drawn as.
  assert.deepEqual(said(html), [
    { kind: 'turtle', title: 'Heron through Claude', dropping: false },
    { kind: 'rabbit', title: 'Wren through ChatGPT', dropping: false },
    { kind: 'owl', title: 'Otter through an app listed in OAUTH_REDIRECT_URIS', dropping: false },
  ]);
  assert.deepEqual(said(await ownerPage(env)), said(html), 'the same on every visit');
  const { capybara, aboard } = pile(html), middles = aboard.map(rider => (span(rider.cells).left + span(rider.cells).right) / 2);
  assert.ok(middles[0] < middles[1] && middles[1] < middles[2], 'front to back along the back: the capybara faces left');
  for (const rider of aboard) assert.ok(standsOn(rider.cells, capybara), rider.kind + ' stands on the capybara');
  const { state, up, picture } = band(html);
  assert.equal(state, 'quiet');
  assert.equal(up, 0, 'three fit under the band\'s own sky');
  assert.deepEqual(Object.keys(pictures(html)).sort(), ['owl', 'rabbit', 'turtle'], 'only those aboard are drawn, each once');
  assert.match(picture, /<g class="fer">(?:<path [^>]+\/>)+<use /, 'nobody dropped in, so the capybara does not dip');
  // The list is by profile, in the order the profiles are configured. Each connection shows the rider it has in the band.
  assert.deepEqual(listed(html), [['turtle', 'Claude'], ['rabbit', 'ChatGPT'], ['owl', 'an app listed in OAUTH_REDIRECT_URIS']]);
  for (const id of ['rf', 'rh', 'ri']) assert.equal(html.split('id="' + id + '"').length, 2);
  // Beside its connection a rider is drawn two pixels a cell, in a box that holds the widest and the tallest of the ten.
  const box = /<svg class="ri" viewBox="0 0 (\d+) (\d+)"/.exec(html).slice(1).map(Number);
  assert.ok(STYLE.includes('.ri{flex:none;order:-1;width:' + box[0] * 2 + 'px;height:' + box[1] * 2 + 'px}'));
  for (const drawn of Object.values(pictures(await carrying(KINDS)))) assert.ok(span(drawn).right < box[0] && span(drawn).bottom < box[1]);
});

test('with nobody connected the capybara swims alone', async t => {
  const html = await ownerPage(bridge(t));
  assert.deepEqual(riders(html), []);
  assert.match(band(html).picture, /<g class="fer">(?:<path [^>]+\/>)+<\/g>/);
  assert.doesNotMatch(band(html).picture, /<text|<title>/);
  assert.equal(band(html).up, 0);
  assert.deepEqual(listed(html), []);
});

test('the ten riders are ten different pictures in the band\'s own colours: no two share an outline or a set of colours', async () => {
  const html = await carrying(KINDS), drawn = pictures(html), river = new Set(cells(band(await carrying([])).picture).values());
  assert.deepEqual(Object.keys(drawn), KINDS);
  // Outlines are compared with the pictures standing on the same floor, middle over middle.
  const outline = filled => { const { left, right, bottom } = span(filled), middle = Math.floor((left + right) / 2);
    return new Set([...filled.keys()].map(cell => { const [across, down] = cell.split(',').map(Number); return (across - middle) + ',' + (down - bottom); })); };
  for (const [index, kind] of KINDS.entries()) {
    const { left, right, top, bottom } = span(drawn[kind]), colours = new Set(drawn[kind].values());
    assert.ok(right - left + 1 >= 7 && right - left + 1 <= 12 && bottom - top + 1 >= 7 && bottom - top + 1 <= 14, kind + ' is the size of the others');
    assert.ok(colours.has('#1c1b18'), kind + ' is outlined in the band\'s black');
    for (const other of KINDS.slice(index + 1)) {
      const mine = outline(drawn[kind]), theirs = outline(drawn[other]);
      const apart = [...mine].filter(cell => !theirs.has(cell)).length + [...theirs].filter(cell => !mine.has(cell)).length;
      assert.ok(apart >= 20, kind + ' and ' + other + ' differ in outline by ' + apart + ' cells');
      assert.notDeepEqual([...colours].sort(), [...new Set(drawn[other].values())].sort(), kind + ' and ' + other + ' are coloured differently');
    }
  }
  // Every colour of every rider is one of the illustration's sixteen, which no page's stylesheet or picture goes beyond.
  const palette = new Set(['#1c1b18', '#1e3557', '#4f7896', '#9dbccb', '#cfdcd9', '#f3ead7', '#d8432b', '#8f2a1e', '#b8935f', '#8a6a42', '#d2b27e', '#7d9db5', '#c5c8c2', '#8e9797', '#cdbc98']);
  for (const colour of river) assert.ok(palette.has(colour), colour);
  for (const kind of KINDS) for (const colour of drawn[kind].values()) assert.ok(palette.has(colour), kind + ' ' + colour);
});

test('who a connection is drawn as: fixed by the name it goes by, different from everyone longer aboard, and never changed by someone coming aboard', () => {
  assert.deepEqual(cast(['heron claude', 'wren chatgpt', 'otter other']), ['turtle', 'rabbit', 'owl']);
  assert.deepEqual(cast(['otter other']), ['owl'], 'a name alone has its first choice');
  // Three names whose first choice is the frog: the one longest aboard is the frog, and the others are someone else.
  for (const name of ['p14 claude', 'p16 claude', 'p21 claude']) assert.deepEqual(cast([name]), ['frog']);
  assert.deepEqual(cast(['p14 claude', 'p16 claude', 'p21 claude']), ['frog', 'heron', 'octopus']);
  assert.deepEqual(cast(['p21 claude', 'p16 claude', 'p14 claude'])[0], 'frog');
  // Connections that go by one name are still told apart, and the one that stays is the frog again once the first has gone.
  assert.deepEqual(cast(['p14 claude', 'p14 claude', 'p14 claude']), ['frog', 'robot', 'bird']);
  // Four hundred made-up names, the same on every run, ten to a party.
  const names = Array.from({ length: 400 }, (_, index) => 'profile' + index + ' claude'), first = new Set(names.map(name => cast([name])[0]));
  for (let from = 0; from < names.length; from += 10) {
    const party = names.slice(from, from + 10), all = cast(party);
    assert.equal(new Set(all).size, 10, 'ten aboard are the ten riders, each once');
    for (const kind of all) assert.ok(KINDS.includes(kind));
    for (let aboard = 1; aboard < 10; aboard++) assert.deepEqual(cast(party.slice(0, aboard)), all.slice(0, aboard), 'coming aboard changes nobody already there');
    assert.deepEqual(cast(party), all, 'the same every time');
    assert.equal(new Set(cast(Array(10).fill(party[0]))).size, 10, 'even ten that go by one name');
    // When the one aboard longest leaves, the rest are still all different.
    assert.equal(new Set(cast(party.slice(1))).size, 9);
  }
  assert.equal(first.size, 10, 'every rider is some name\'s first choice');
  // More than ten: the newest ten are the ten riders, and each of the others is its own first choice.
  const crowd = names.slice(0, 13), drawn = cast(crowd);
  assert.equal(new Set(drawn.slice(3)).size, 10);
  assert.deepEqual(drawn.slice(0, 3), crowd.slice(0, 3).map(name => cast([name])[0]));
});

test('ten riders have seats, the newest ten, and nobody aboard is drawn twice; the band counts the rest', async t => {
  const env = bridge(t), now = Date.now();
  for (let index = 0; index < 13; index++) await connected(env, ['heron', 'wren', 'otter'][index % 3], [CHATGPT, CLAUDE][index % 2], now - (20 - index) * DAY);
  const html = await ownerPage(env), seated = riders(html);
  assert.equal(seated.length, 10);
  assert.equal(new Set(seated.map(rider => rider.kind)).size, 10, 'each of the ten riders once');
  // Connections four to thirteen, the oldest of them first. The first three, approved longest ago, are only counted.
  assert.deepEqual(seated.map(rider => rider.title), Array.from({ length: 10 }, (_, place) => ['Heron', 'Wren', 'Otter'][(place + 3) % 3] + ' through ' + ['ChatGPT', 'Claude'][(place + 3) % 2]));
  assert.match(band(html).picture, /<text [^>]*>\+3<\/text>/);
  assert.equal(listed(html).length, 13, 'the list still shows every connection');
  for (const kind of new Set(listed(html).map(row => row[0]))) assert.ok(Object.hasOwn(pictures(html), kind), 'the page draws every rider its list shows');
  assert.doesNotMatch(band(await carrying(KINDS)).picture, /<text/, 'ten are not counted');
  assert.match(band(await carrying([...KINDS, 'bird'])).picture, /<text [^>]*>\+1<\/text>/);
});

test('three stand along the back, the fourth on the brow, and the rest climb onto those below without moving anyone', async t => {
  const env = bridge(t), now = Date.now();
  let before = [];
  for (let count = 1; count <= 10; count++) {
    await connected(env, ['heron', 'wren', 'otter'][count % 3], CLAUDE, now - (30 - count) * DAY);
    const html = await ownerPage(env), { capybara, aboard } = pile(html), { up, top, height } = band(html);
    assert.equal(aboard.length, count);
    assert.equal(new Set(aboard.map(rider => rider.kind)).size, count, 'nobody is drawn twice');
    if (count > 3) assert.deepEqual(aboard.slice(0, count - 1).map(({ kind, x, y }) => [kind, x, y]), before, 'from the fourth on, nobody already aboard moves');
    before = aboard.map(({ kind, x, y }) => [kind, x, y]);
    const newest = aboard.at(-1), below = aboard.slice(0, -1).filter(rider => standsOn(newest.cells, rider.cells) && span(rider.cells).top > span(newest.cells).top);
    if (count <= 4) assert.ok(standsOn(newest.cells, capybara), 'the first four stand on the capybara');
    else assert.equal(below.length >= 1 && !standsOn(newest.cells, capybara), true, 'rider ' + count + ' stands on a rider, above it, and not on the capybara');
    if (count === 4) assert.ok(span(newest.cells).right < Math.min(...aboard.slice(0, 3).map(rider => span(rider.cells).left)) + 4, 'the fourth is in front of the three, on the brow');
    // The band is as tall as the pile needs, in steps of eight cells, and its picture starts where its top is.
    const sky = Math.max(0, ...aboard.map(rider => -(span(rider.cells).top + DOWN)));
    assert.equal(up, Math.ceil(sky / 8) * 8);
    assert.deepEqual([top, height], [0 - up, BAND + up]);
  }
});

test('however the ten are piled, each stands on the capybara or on a rider, nothing leaves the top of the band, and the pile is no wider than the capybara', async () => {
  const river = cells(/<g class="fer">((?:<path [^>]+\/>)+)/.exec(band(await carrying([])).picture)[1]), wide = span(river);
  let tallest = 0;
  // The two columns that reach three riders hold places 1, 5 and 9 and places 2, 6 and 10 of the ten. Every three riders in every order in each.
  for (const column of [[1, 4, 8], [0, 5, 9]]) for (const a of KINDS) for (const b of KINDS) for (const c of KINDS) {
    if (a === b || a === c || b === c) continue;
    const rest = KINDS.filter(kind => ![a, b, c].includes(kind)), order = [];
    [a, b, c].forEach((kind, level) => { order[column[level]] = kind; });
    for (let place = 0; place < 10; place++) order[place] ??= rest.shift();
    const html = await carrying(order), { capybara, aboard } = pile(html), { up, top, height } = band(html);
    assert.deepEqual(aboard.map(rider => rider.kind), order);
    assert.ok([0, 8, 16, 24].includes(up), 'a height the stylesheet has: ' + up);
    assert.deepEqual([top, height], [0 - up, BAND + up]);
    for (const [place, rider] of aboard.entries()) {
      const { left, right, top: highest } = span(rider.cells);
      assert.ok(highest + DOWN >= -up, rider.kind + ' is whole inside the band');
      assert.ok(left >= wide.left && right <= wide.right, rider.kind + ' is over the capybara, so a phone shows it whenever it shows the capybara');
      assert.ok(place < 4 ? standsOn(rider.cells, capybara) : aboard.slice(0, place).some(lower => standsOn(rider.cells, lower.cells)), rider.kind + ' stands on something');
    }
    tallest = Math.max(tallest, up);
  }
  assert.equal(tallest, 24, 'the tallest pile needs the tallest band');
  // The stylesheet grows the band by exactly those steps, upward: the river is measured from the band's bottom edge.
  const rule = /\.trace\{([^}]*)\}/.exec(STYLE)[1];
  assert.match(rule, /height:calc\(var\(--px\)\*\(40 \+ var\(--up,0\)\)\);/);
  for (const step of [8, 16, 24]) assert.ok(STYLE.includes('.trace[data-up="' + step + '"]{--up:' + step + '}'), 'a height for ' + step);
  assert.equal([...rule.matchAll(/\) 0 (?:100%|calc\(100% - var\(--px\)\*\d+\))\/calc/g)].length, 3, 'each line of the river keeps its distance from the bottom');
  assert.match(rule, /linear-gradient\(0deg,/);
  assert.match(STYLE, /@media \(max-width:560px\)\{[^@]*:root\{--px:3px\}/, 'a phone draws the same band three pixels a cell');
});

test('a profile\'s name is escaped in its tooltip', async t => {
  const env = bridge(t, { heron: 'Kiwi & <b>friends</b> "crew"', wren: 'Wren' });
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const html = await ownerPage(env);
  assert.deepEqual(riders(html).map(rider => rider.title), ['Kiwi &amp; &lt;b&gt;friends&lt;/b&gt; &quot;crew&quot; through Claude']);
  assert.doesNotMatch(band(html).picture, /<b>|friends<\/b>/);
});

test('after an approval the riders already aboard stay as they were and the one just approved drops in, with or without the sign-in\'s own browser, as the rider it then stays', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'heron', CLAUDE, now - 3 * DAY);
  const aboard = [{ kind: 'turtle', title: 'Heron through Claude', dropping: false }];
  for (const sameBrowser of [false, true]) {
    const s = await signIn(env, undefined, CHATGPT);
    const headers = { 'Cf-Access-Jwt-Assertion': await jwt(), Origin: ORIGIN, ...(sameBrowser ? { Cookie: s.cookie } : {}) };
    const review = await (await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing }) })).text();
    assert.deepEqual(riders(review), [], 'the review shows no riders');
    assert.doesNotMatch(review, /<defs>/);
    const done = await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing, identity_id: 'wren', confirm: /name="confirm" value="([^"]+)"/.exec(review)[1] }) });
    const html = await done.text();
    assert.match(html, /<h1>Approved<\/h1>/);
    assert.equal(/<meta http-equiv="refresh"/.test(html), sameBrowser);
    assert.equal(band(html).state, 'steady');
    const dropped = said(html).at(-1);
    assert.deepEqual(said(html), [...aboard, { kind: dropped.kind, title: 'Wren through ChatGPT', dropping: true }]);
    // Wren through ChatGPT is the rabbit. The second one to connect that way cannot be, while the first is aboard.
    assert.equal(dropped.kind === 'rabbit', !sameBrowser);
    assert.equal(aboard.some(rider => rider.kind === dropped.kind), false, 'it is nobody already aboard');
    assert.match(band(html).picture, /<g class="fer hit">/, 'the capybara dips as the rider lands');
    assert.equal(done.headers.get('Content-Security-Policy'), CONTENT_SECURITY_POLICY);
    assert.doesNotMatch(html, /<script|\son[a-z]+=|\sstyle=|<image|<animate|<set\b/i, 'no script, inline style or SVG animation element');
    // The app finishes signing in. The connection is then drawn as the rider that dropped in.
    const code = new URL((await continueSignIn(env, s)).headers.get('Location')).searchParams.get('code');
    assert.equal((await exchangeCode(env, s, code)).status, 200);
    aboard.push({ kind: dropped.kind, title: 'Wren through ChatGPT', dropping: false });
    assert.deepEqual(said(await ownerPage(env)).map(rider => ({ ...rider, dropping: false })), aboard);
  }
});

test('an approval still answers Approved when the list of connections cannot be read for the picture', async t => {
  const env = bridge(t);
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const s = await signIn(env, undefined, CHATGPT), headers = { 'Cf-Access-Jwt-Assertion': await jwt(), Origin: ORIGIN };
  const review = await (await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing }) })).text();
  const prepare = env.DB.prepare;
  let failed = 0;
  // From here the query behind the list fails, as a database error after the approval was written would.
  env.DB.prepare = sql => { if (/^SELECT t\.grant_id, gi\.identity_id/.test(sql)) { failed++; return { bind: () => ({ all: async () => { throw new Error('unavailable'); } }) }; } return prepare(sql); };
  const done = await call(env, '/approve', { method: 'POST', headers, body: new URLSearchParams({ code: s.pairing, identity_id: 'wren', confirm: /name="confirm" value="([^"]+)"/.exec(review)[1] }) });
  assert.equal(done.status, 200);
  assert.equal(failed, 1);
  const html = await done.text();
  assert.match(html, /<h1>Approved<\/h1>/);
  assert.deepEqual(riders(html).map(rider => [rider.title, rider.dropping]), [['Wren through ChatGPT', true]], 'the new rider alone');
  assert.equal(env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_requests WHERE approved = 1').get().n, 1);
});

test('a connection approved within the last minute drops in on the owner\'s page; an older one is already aboard', async t => {
  const env = bridge(t), now = Date.now();
  await connected(env, 'heron', CLAUDE, now - 61_000);
  await connected(env, 'otter', CHATGPT, now - 5_000);
  assert.deepEqual(riders(await ownerPage(env)).map(rider => [rider.title, rider.dropping]), [['Heron through Claude', false], ['Otter through ChatGPT', true]]);
});

test('pages that are not the owner\'s list or an approval draw no riders: the person connecting learns nothing about other connections', async t => {
  const env = bridge(t);
  await connected(env, 'heron', CLAUDE, Date.now() - DAY);
  const waiting = (await signIn(env, undefined, CHATGPT)).html;
  for (const html of [waiting, await (await call(env, '/approve')).text(), await (await call(env, '/owner/logs', { headers: { 'Cf-Access-Jwt-Assertion': await jwt() } })).text()]) {
    assert.ok(band(html), 'the band is still there');
    assert.equal(band(html).up, 0);
    assert.deepEqual(riders(html), []);
    assert.doesNotMatch(html, /<defs>|href="#r|class="ri"|Heron through/);
  }
});

test('the drop is CSS alone, starts unseen, only falls, is over before the page moves on, and stops when reduced motion is asked for', () => {
  const timing = name => { const found = new RegExp('\\.sc \\.\\w+\\{animation:' + name + ' ([\\d.]+)s step-end ([\\d.]+)s').exec(STYLE); assert.ok(found, name); return Number(found[1]) + Number(found[2]); };
  const drop = /@keyframes drop\{((?:\d+%\{transform:translateY\(-\d+px\)\})+)\}/.exec(STYLE)[1];
  const falls = [...drop.matchAll(/(\d+)%\{transform:translateY\(-(\d+)px\)\}/g)].map(frame => [Number(frame[1]), Number(frame[2])]);
  assert.ok(falls[0][0] === 0 && falls[0][1] >= BAND + 24, 'it starts above the band at its tallest, 40 cells and 24 more, so unseen wherever it lands');
  for (let frame = 1; frame < falls.length; frame++) assert.ok(falls[frame][0] > falls[frame - 1][0] && falls[frame][1] < falls[frame - 1][1], 'each step is lower than the last');
  assert.ok(falls.at(-1)[0] < 100, 'no closing frame: it ends where the page draws it');
  assert.ok(Math.max(timing('drop'), timing('dip')) < 2, 'all of it is over before the same-browser page moves on after two seconds');
  assert.match(STYLE, /\.ri\{flex:none;order:-1;/, 'the list shows a connection\'s rider first in its row');
  assert.match(STYLE, /@media \(prefers-reduced-motion:reduce\)\{\*,::before,::after\{animation:none!important;transition:none!important\}\}$/);
});
