import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, setDatabaseClock } from './d1.mjs';
import { bodyOnRead, call, challengeFor, continueSignIn, ORIGIN, registerClient, rpc, signIn, tokens } from './helpers.mjs';

const TEAM = 'https://team.cloudflareaccess.com', AUD = 'a'.repeat(64), OWNER = 'owner@example.com';
const keyPair = () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const access = await keyPair(), stranger = await keyPair();
const published = { ...await crypto.subtle.exportKey('jwk', access.publicKey), kid: 'kid-1' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');

// A token as Cloudflare Access would issue it for the owner; each test changes what it is checking.
async function token(claims = {}, { alg = 'RS256', key = access.privateKey } = {}) {
  const seconds = Math.floor(Date.now() / 1000);
  const signed = part({ alg, kid: 'kid-1', typ: 'JWT' }) + '.' + part({ iss: TEAM, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 300, type: 'app', ...claims });
  return signed + '.' + (alg === 'RS256' ? Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(signed))).toString('base64url') : '');
}
const bridge = t => {
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(String(url), TEAM + '/cdn-cgi/access/certs'); return Response.json({ keys: [published] }); });
  return { ...environment(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER };
};
const headers = (jwt, origin) => ({ ...(jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {}), ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/x-www-form-urlencoded' });
const open = (env, jwt) => call(env, '/approve', { headers: headers(jwt) });
const submit = (env, jwt, code, origin = ORIGIN, identity, confirm) => call(env, '/approve', { method: 'POST', headers: headers(jwt, origin),
  body: new URLSearchParams({ code, ...(identity === undefined ? {} : { identity_id: identity }), ...(confirm === undefined ? {} : { confirm }) }) });
// The owner enters the code, is shown the stored request, and confirms that request with the page's own form.
const confirmValue = html => /name="confirm" value="([^"]+)"/.exec(html)?.[1];
async function confirmed(env, code, origin = ORIGIN, identity) {
  const shown = await submit(env, await token(), code, origin, identity);
  const value = confirmValue(await shown.clone().text());
  return value ? submit(env, await token(), code, origin, identity, value) : shown;
}
const approved = env => env.DB.raw.prepare('SELECT count(*) AS n FROM oauth_requests WHERE approved = 1').get().n;

test('the owner, signed in through Access, approves by typing the pairing code and ChatGPT\'s window continues', async t => {
  const env = bridge(t), s = await signIn(env);
  assert.match(s.html, /the owner opens https:\/\/bridge\.example\/approve there and enters this code/);
  const form = await open(env, await token());
  assert.equal(form.status, 200);
  const shown = await form.text();
  assert.match(shown, /<form method="post" action="\/approve">/);
  assert.match(shown, /<span class="name">Kiwi<\/span><span class="sub">Member · all projects available to this account<\/span>/);
  assert.doesNotMatch(shown, /<select/);
  // Nothing to choose on a single-profile install: the review carries its one profile.
  const review = await (await submit(env, await token(), s.pairing)).text();
  assert.match(review, /<input type="hidden" name="identity_id" value="legacy">/);
  assert.doesNotMatch(review, /<select/);
  // The owner sees the same notice above the form, before approving anything.
  assert.ok(shown.indexOf('Before you approve') > 0 && shown.indexOf('Before you approve') < shown.indexOf('<form'));
  const typed = s.pairing.slice(0, 4).toLowerCase() + '-' + s.pairing.slice(4) + ' ';
  const done = await confirmed(env, typed);
  assert.equal(done.status, 200);
  assert.match(await done.text(), /Approved/);
  const continued = await continueSignIn(env, s);
  assert.equal(continued.status, 302);
  assert.ok(new URL(continued.headers.get('Location')).searchParams.get('code'));
});

// What a browser puts in Origin when a page posts its own form to its own site depends on the page's referrer
// policy: under no-referrer it sends the word null, under same-origin the site's address (Fetch, "append a
// request Origin header"). The first live use of the page failed on exactly this.
const browserOrigin = page => ({ 'no-referrer': 'null', 'same-origin': ORIGIN })[page.headers.get('Referrer-Policy')];

test('the form the page serves can be submitted by a browser: its own post carries the bridge\'s address as Origin', async t => {
  const env = bridge(t), s = await signIn(env);
  const form = await open(env, await token());
  assert.equal(browserOrigin(form), ORIGIN, 'referrer policy ' + form.headers.get('Referrer-Policy'));
  const wrong = await submit(env, await token(), 'WRONG234', browserOrigin(form));
  assert.match(await wrong.text(), /No connection is waiting with that code/);
  assert.equal(browserOrigin(wrong), ORIGIN, 'the form shown again after a wrong code works too');
  const shown = await submit(env, await token(), s.pairing, browserOrigin(wrong));
  assert.equal(browserOrigin(shown), ORIGIN, 'the confirmation page can post its own form too');
  assert.match(await (await submit(env, await token(), s.pairing, browserOrigin(shown), undefined, confirmValue(await shown.text()))).text(), /Approved/);
  assert.equal((await submit(env, await token(), s.pairing, 'null')).status, 403, 'a post that names no origin is still refused');
  assert.equal(s.html.includes('Pairing code'), true);
  assert.equal((await continueSignIn(env, s)).headers.get('Referrer-Policy') ?? 'no-referrer', 'no-referrer', 'other pages keep sending no referrer');
});

test('entering a code only shows the stored request; nothing is approved until the owner confirms that request', async t => {
  const env = bridge(t), connector = 'https://chatgpt.com/connector/oauth/mallory_connector_1';
  await registerClient(env, connector);
  const clientId = (await (await registerClient(env, connector)).json()).client_id;
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: connector, state: 'st',
    code_challenge: challengeFor('v'.repeat(50)), code_challenge_method: 'S256', resource: ORIGIN + '/mcp' });
  const started = await (await call(env, '/authorize?' + query)).text();
  const pairing = /<span class="code">([A-Z2-9]{4})<i>-<\/i>([A-Z2-9]{4})<\/span>/.exec(started).slice(1).join('');
  const other = await signIn(env, 'w'.repeat(50));
  const row = env.DB.raw.prepare('SELECT id, created_at FROM oauth_requests WHERE pairing_code = ?').get(pairing);

  const shown = await submit(env, await token(), pairing);
  assert.equal(shown.status, 200);
  const html = await shown.text();
  assert.equal(approved(env), 0, 'entering the code approves nothing');
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
  assert.match(html, /<h1>Approve ChatGPT\?<\/h1>/);
  assert.match(html, /Do not approve a code that someone else sent you or asked you to approve/);
  assert.ok(html.includes(connector), 'the full callback address is shown');
  assert.match(html, /<dt>Connector<\/dt><dd><span class="mono">mallory_connector_1<\/span>/);
  assert.match(html, /<dt>App<\/dt><dd>ChatGPT<\/dd>/);
  assert.ok(html.includes(clientId), 'the client id is shown');
  assert.ok(html.includes(new Date(row.created_at).toISOString()), 'the start time is shown');
  assert.match(html, /1 other sign-in is also waiting/);
  assert.equal(confirmValue(html), row.id);
  assert.equal((await continueSignIn(env, other)).status, 200);

  for (const [label, confirm] of [['an empty confirmation', ''], ['a guessed request', 'x'.repeat(24)], ['another request\'s confirmation', other.request]]) {
    assert.match(await (await submit(env, await token(), pairing, ORIGIN, undefined, confirm)).text(), /<h1>Approve ChatGPT\?<\/h1>/, label);
    assert.equal(approved(env), 0, label);
  }
  assert.equal((await submit(env, await token(), pairing, 'https://evil.example', undefined, row.id)).status, 403, 'the confirmation is held to the same origin check');
  assert.equal(approved(env), 0);
  assert.match(await (await submit(env, await token(), pairing, ORIGIN, undefined, row.id)).text(), /Approved/);
  assert.equal(env.DB.raw.prepare('SELECT approved FROM oauth_requests WHERE id = ?').get(row.id).approved, 1);
  assert.equal(env.DB.raw.prepare('SELECT approved FROM oauth_requests WHERE id = ?').get(other.request).approved, 0, 'the other sign-in stays pending');
});

test('refuses anyone who is not the owner signed in through this Access application', async t => {
  const env = bridge(t), s = await signIn(env);
  const good = await token();
  const cases = {
    'no token': null,
    'another person': await token({ email: 'someone@example.com' }),
    'a token without a person, as a service gets': await token({ email: undefined }),
    'a token for another application': await token({ aud: ['b'.repeat(64)] }),
    'a token from another account': await token({ iss: 'https://other.cloudflareaccess.com' }),
    'an expired token': await token({ exp: Math.floor(Date.now() / 1000) - 5 }),
    'a token that is not valid until later': await token({ nbf: Math.floor(Date.now() / 1000) + 3600, exp: Math.floor(Date.now() / 1000) + 7200 }),
    'a token dated in the future': await token({ iat: Math.floor(Date.now() / 1000) + 3600 }),
    'a token with no expiry': await token({ exp: undefined }),
    'a token whose times are not numbers': await token({ exp: '9999999999', nbf: 'now' }),
    'a token signed with another key': await token({}, { key: stranger.privateKey }),
    'an unsigned token': await token({}, { alg: 'none' }),
    'a tampered token': good.split('.')[0] + '.' + part({ iss: TEAM, aud: [AUD], email: OWNER, exp: 9999999999 }) + '.' + good.split('.')[2],
  };
  for (const [label, jwt] of Object.entries(cases)) {
    assert.equal((await open(env, jwt)).status, 403, label);
    assert.equal((await submit(env, jwt, s.pairing)).status, 403, label);
  }
  assert.equal(approved(env), 0);
});

test('refuses a form posted from another site, even with the owner\'s login', async t => {
  const env = bridge(t), s = await signIn(env);
  assert.equal((await submit(env, await token(), s.pairing, 'https://evil.example')).status, 403);
  assert.equal((await submit(env, await token(), s.pairing, null)).status, 403);
  assert.equal(approved(env), 0);
});

test('a wrong, expired or already used code approves nothing', async t => {
  const env = bridge(t), s = await signIn(env);
  const wrong = await submit(env, await token(), 'ZZZZ-ZZZZ');
  assert.match(await wrong.text(), /No connection is waiting with that code/);
  await env.DB.prepare('UPDATE oauth_requests SET expires_at = 1').run();
  assert.match(await (await submit(env, await token(), s.pairing)).text(), /No connection is waiting/);
  assert.equal(approved(env), 0);
  const again = await signIn(env, 'w'.repeat(50));
  assert.match(await (await confirmed(env, again.pairing)).text(), /Approved/);
  assert.match(await (await confirmed(env, again.pairing)).text(), /No connection is waiting/);
});

test('an owner login expiring while the pairing code arrives cannot view the sign-in', async t => {
  let now = Math.ceil(Date.now() / 1000) * 1000;
  t.mock.method(Date, 'now', () => now);
  const env = bridge(t), s = await signIn(env), jwt = await token({ exp: now / 1000 + 1 });
  const response = await call(env, '/approve', { method: 'POST', headers: headers(jwt, ORIGIN),
    ...bodyOnRead('code=' + s.pairing, () => { now += 1000; }) });
  assert.equal(response.status, 403);
  assert.equal((await response.text()).includes(s.clientId), false);
});

for (const what of ['owner login', 'pairing code']) for (const during of ['body read', 'approval write']) {
  test('confirmation cannot outlive the ' + what + ' during the ' + during, async t => {
    let now = Math.ceil(Date.now() / 1000) * 1000;
    t.mock.method(Date, 'now', () => now);
    const env = bridge(t), s = await signIn(env);
    setDatabaseClock(env.DB, () => now);
    const review = await submit(env, await token(), s.pairing);
    const confirm = confirmValue(await review.text());
    assert.equal(confirm, s.request);
    if (what === 'pairing code') now += 599_000;
    const jwt = await token({ exp: now / 1000 + (what === 'owner login' ? 1 : 300) });
    const batch = env.DB.batch;
    if (during === 'approval write') env.DB.batch = list => { now += 1000; return batch(list); };
    const form = new URLSearchParams({ code: s.pairing, identity_id: 'legacy', confirm });
    const response = await call(env, '/approve', { method: 'POST', headers: headers(jwt, ORIGIN),
      ...bodyOnRead(form.toString(), () => { if (during === 'body read') now += 1000; }) });
    assert.doesNotMatch(await response.text(), /<h1>Approved<\/h1>/);
    assert.equal(approved(env), 0);
    assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
    assert.equal((await continueSignIn(env, s)).headers.get('Location'), null);
  });
}

test('without the Access settings the page refuses everyone and the waiting page does not point to it', async t => {
  const env = { ...bridge(t), ACCESS_AUD: undefined }, s = await signIn(env);
  assert.equal((await open(env, await token())).status, 403);
  assert.equal((await submit(env, await token(), s.pairing)).status, 403);
  assert.equal(s.html.includes('/approve'), false);
  assert.equal(approved(env), 0);
});

const identities = env => {
  env.CAPY_KIWI_API_KEY = 'kiwi_test';
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({
    legacy: { name: 'Tundra', credential_binding: 'CAPY_API_KEY', actor_id: env.ACTOR_ID, target: env.TARGET, project_ids: '*', enabled: true },
    kiwi: { name: 'Kiwi & friends <test>', credential_binding: 'CAPY_KIWI_API_KEY', actor_id: 'user_kiwi', target: 'kiwi',
      project_ids: ['project_01EXAMPLE00000000000000001', 'project_01EXAMPLE00000000000000002'], enabled: true },
  });
  return env;
};

test('one enabled configured profile is shown directly and rechecked at final confirmation', async t => {
  const env = identities(bridge(t)), s = await signIn(env), entries = JSON.parse(env.BRIDGE_IDENTITIES_JSON);
  entries.legacy.enabled = false;
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify(entries);
  const html = await (await open(env, await token())).text();
  assert.doesNotMatch(html, /<select|Tundra|kiwi_test/);
  assert.match(html, /<span class="name">Kiwi &amp; friends &lt;test&gt;<\/span><span class="sub">Member · 2 approved projects<\/span>/);
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'legacy')).status, 400, 'a disabled profile cannot be submitted');
  // With one enabled profile there is nothing to choose: the review carries that profile and no list.
  const reviewed = await (await submit(env, await token(), s.pairing)).text();
  assert.match(reviewed, /<input type="hidden" name="identity_id" value="kiwi">/);
  assert.doesNotMatch(reviewed, /<select|Tundra|kiwi_test/);
  assert.equal(confirmValue(reviewed), s.request);
  assert.equal(approved(env), 0);
  delete env.CAPY_KIWI_API_KEY;
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'kiwi', s.request)).status, 400);
  assert.equal(approved(env), 0);
  env.CAPY_KIWI_API_KEY = 'kiwi_test';
  assert.match(await (await submit(env, await token(), s.pairing, ORIGIN, 'kiwi', s.request)).text(), /Approved/);
  assert.equal(approved(env), 1);
});

test('only the protected owner page lists profiles and requires an explicit selection when several are enabled and the sign-in asked for none', async t => {
  const env = identities(bridge(t)), s = await signIn(env);
  // A request stored before the sign-in page offered a choice, or by an operator's own workflow, names no profile.
  env.DB.raw.prepare('UPDATE oauth_requests SET requested_identity_id = NULL WHERE id = ?').run(s.request);
  const form = await open(env, await token()), html = await form.text();
  assert.match(html, /<span class="name">Kiwi &amp; friends &lt;test&gt;<\/span><span class="sub">Member · 2 approved projects<\/span>/);
  assert.match(html, /<span class="name">Tundra<\/span><span class="sub">Member · all projects available to this account<\/span>/);
  assert.equal(html.includes('kiwi_test'), false);
  assert.equal(s.html.includes('identity_id'), false, 'the untrusted requesting browser cannot select an account');
  // The review asks the owner to choose, with nothing preselected, and an approval without a choice approves nothing.
  const review = await (await submit(env, await token(), s.pairing)).text();
  assert.match(review, /<select name="identity_id" required><option value="" selected disabled>Choose a connection<\/option>/);
  assert.match(review, /<option value="kiwi">Kiwi &amp; friends &lt;test&gt; — 2 approved projects<\/option>/);
  assert.equal(review.includes('kiwi_test'), false);
  const unchosen = await submit(env, await token(), s.pairing, ORIGIN, undefined, confirmValue(review));
  assert.equal(unchosen.status, 400);
  assert.match(await unchosen.text(), /Choose the connection this app gets/);
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'missing')).status, 400);
  assert.equal(approved(env), 0);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
  const result = await confirmed(env, s.pairing, ORIGIN, 'kiwi');
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Kiwi &amp; friends &lt;test&gt;/);
  assert.equal(env.DB.raw.prepare('SELECT identity_id FROM oauth_grant_identities WHERE grant_id=?').get(s.request).identity_id, 'kiwi');
  await confirmed(env, s.pairing, ORIGIN, 'legacy');
  assert.equal(env.DB.raw.prepare('SELECT identity_id FROM oauth_grant_identities WHERE grant_id=?').get(s.request).identity_id, 'kiwi', 'another form submission cannot reassociate an approved grant');
});

test('a sign-in from an app this bridge no longer admits cannot be reviewed or approved', async t => {
  const env = bridge(t), claude = 'https://claude.ai/api/mcp/auth_callback';
  env.OAUTH_CLIENTS = 'chatgpt,claude';
  const clientId = (await (await registerClient(env, claude)).json()).client_id;
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: claude, state: 'st',
    code_challenge: challengeFor('v'.repeat(50)), code_challenge_method: 'S256', resource: ORIGIN + '/mcp' });
  const pairing = /<span class="code">([A-Z2-9]{4})<i>-<\/i>([A-Z2-9]{4})<\/span>/.exec(await (await call(env, '/authorize?' + query)).text()).slice(1).join('');
  const row = env.DB.raw.prepare('SELECT id FROM oauth_requests WHERE pairing_code = ?').get(pairing);
  const shown = await submit(env, await token(), pairing);
  assert.match(await shown.text(), /<dt>App<\/dt><dd>Claude<\/dd>/);

  env.OAUTH_CLIENTS = 'chatgpt';
  for (const confirm of [undefined, row.id]) {
    const response = await submit(env, await token(), pairing, ORIGIN, undefined, confirm);
    assert.equal(response.status, 409);
    const html = await response.text();
    assert.match(html, /no longer admits that app/);
    assert.equal(html.includes('name="confirm"'), false, 'no confirmation is offered');
    assert.equal(approved(env), 0);
    assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
  }
  env.OAUTH_CLIENTS = 'chatgpt,claude';
  assert.match(await (await submit(env, await token(), pairing, ORIGIN, undefined, row.id)).text(), /Approved/);
});

test('profile arguments cannot bypass owner authentication or the same-origin approval requirement', async t => {
  const env = identities(bridge(t)), s = await signIn(env);
  assert.equal((await submit(env, await token({ email: 'stranger@example.com' }), s.pairing, ORIGIN, 'legacy')).status, 403);
  assert.equal((await submit(env, await token(), s.pairing, 'https://evil.example', 'legacy')).status, 403);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
});

test('owner approval cannot select a disabled profile or one without its credential', async t => {
  const env = identities(bridge(t)), s = await signIn(env);
  const entries = JSON.parse(env.BRIDGE_IDENTITIES_JSON);
  entries.kiwi.enabled = false; env.BRIDGE_IDENTITIES_JSON = JSON.stringify(entries);
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'kiwi')).status, 400);
  entries.kiwi.enabled = true; env.BRIDGE_IDENTITIES_JSON = JSON.stringify(entries);
  delete env.CAPY_KIWI_API_KEY;
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'kiwi')).status, 400);
  assert.equal(approved(env), 0);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM oauth_grant_identities').get().n, 0);
});

test('an approved request with no immutable identity binding never produces an authorization code', async t => {
  const env = identities(bridge(t)), s = await signIn(env);
  env.DB.raw.prepare('UPDATE oauth_requests SET approved=1 WHERE id=?').run(s.request);
  const response = await call(env, '/authorize/continue?request=' + s.request + '&identity_id=legacy', { headers: { Cookie: s.cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Location'), null);
  assert.match(await response.text(), /Connection profile unavailable/);
  assert.equal(env.DB.raw.prepare('SELECT code_hash FROM oauth_requests WHERE id=?').get(s.request).code_hash, null);
});

const grantOf = (env, request) => env.DB.raw.prepare('SELECT identity_id FROM oauth_grant_identities WHERE grant_id=?').get(request)?.identity_id;

test('the owner can enter only the code: the review shows and approves the connection the sign-in asked for', async t => {
  const env = identities(bridge(t)), s = await signIn(env, undefined, undefined, undefined, 'kiwi');
  assert.match(s.html, /You asked to connect as <strong>Kiwi &amp; friends &lt;test&gt;<\/strong>/);
  const shown = await submit(env, await token(), s.pairing);
  assert.equal(shown.status, 200);
  const html = await shown.text();
  assert.match(html, /<option value="kiwi" selected>Kiwi &amp; friends &lt;test&gt; — 2 approved projects \(requested\)<\/option>/, 'the requested profile is preselected and labelled');
  assert.match(html, /The sign-in asked for this profile\. Check that it is the one you want this app to have/);
  assert.match(html, /Approving lets that app read and change Capy data as <strong>Kiwi &amp; friends &lt;test&gt;<\/strong>, in 2 approved projects\./);
  assert.doesNotMatch(html, /every project that key can reach/);
  assert.doesNotMatch(html, /not the connection the sign-in asked for/);
  assert.equal(approved(env), 0, 'reviewing approves nothing');
  const done = await submit(env, await token(), s.pairing, ORIGIN, 'kiwi', confirmValue(html));
  assert.match(await done.text(), /Approved/);
  assert.equal(grantOf(env, s.request), 'kiwi');
});

test('the owner can give a sign-in another connection than the one it asked for', async t => {
  const env = identities(bridge(t)), s = await signIn(env, undefined, undefined, undefined, 'kiwi');
  const shown = await submit(env, await token(), s.pairing, ORIGIN, 'legacy');
  const html = await shown.text();
  assert.match(html, /<option value="kiwi">Kiwi &amp; friends &lt;test&gt; — 2 approved projects \(requested\)<\/option>/);
  assert.match(html, /<option value="legacy" selected>Tundra — all projects available to this account<\/option>/);
  assert.doesNotMatch(html, /The sign-in asked for this profile/, 'the owner chose this profile');
  assert.equal(approved(env), 0);
  assert.match(await (await submit(env, await token(), s.pairing, ORIGIN, 'legacy', confirmValue(html))).text(), /Approved/);
  assert.equal(grantOf(env, s.request), 'legacy', 'the owner decides, not the requester');
});

test('a requested connection that is no longer available needs the owner to choose one', async t => {
  const env = identities(bridge(t)), s = await signIn(env, undefined, undefined, undefined, 'kiwi');
  delete env.CAPY_KIWI_API_KEY;
  const response = await submit(env, await token(), s.pairing);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /The connection this sign-in asked for is not available now/);
  assert.equal(approved(env), 0);
  assert.match(await (await confirmed(env, s.pairing, ORIGIN, 'legacy')).text(), /Approved/);
  assert.equal(grantOf(env, s.request), 'legacy');
});

test('a single-profile install shows no requested connection, warning or second form on the review', async t => {
  const env = bridge(t), s = await signIn(env);
  const html = await (await submit(env, await token(), s.pairing)).text();
  assert.doesNotMatch(html, /\(requested\)|not the connection the sign-in asked for|Choose a different connection|<select/);
  assert.match(html, /<dt>Connection<\/dt><dd>Kiwi<span class="sub">all projects available to this account<\/span><\/dd>/);
  assert.doesNotMatch(html, /The sign-in asked for this profile/);
  assert.match(html, /in every project that key can reach/, 'the single-profile notice is unchanged');
});

test('with one configured profile limited to some projects the owner\'s form and review state that profile\'s reach', async t => {
  const env = { ...bridge(t), WILLOW_KEY: 'capy_willow_test', BRIDGE_IDENTITIES_JSON: JSON.stringify({ willow: { name: 'Willow',
    credential_binding: 'WILLOW_KEY', actor_id: 'user_willow', target: 'kiwi', project_ids: ['project_harbor'], enabled: true } }) };
  const s = await signIn(env);
  for (const html of [await (await open(env, await token())).text(), await (await submit(env, await token(), s.pairing)).text()]) {
    assert.match(html, /Approving lets that app read and change Capy data as <strong>Willow<\/strong>, in 1 approved projects\./);
    assert.doesNotMatch(html, /every project that key can reach/);
  }
});

test('with several profiles and the default choice, a wrong or expired code says that no connection is waiting', async t => {
  const env = identities(bridge(t)), s = await signIn(env, undefined, undefined, undefined, 'kiwi');
  for (const code of ['WRONG234', '']) {
    const response = await submit(env, await token(), code);
    assert.equal(response.status, 200, code);
    const html = await response.text();
    assert.match(html, /No connection is waiting with that code/, code);
    assert.doesNotMatch(html, /Connection profile unavailable/, code);
  }
  env.DB.raw.prepare('UPDATE oauth_requests SET expires_at = 0 WHERE id = ?').run(s.request);
  assert.match(await (await submit(env, await token(), s.pairing)).text(), /No connection is waiting with that code/);
  assert.equal(approved(env), 0);
});

test('a requested connection disabled between the review and the confirmation is not approved', async t => {
  const env = identities(bridge(t)), s = await signIn(env, undefined, undefined, undefined, 'kiwi');
  const html = await (await submit(env, await token(), s.pairing)).text();
  assert.match(html, /<option value="kiwi" selected>/);
  const entries = JSON.parse(env.BRIDGE_IDENTITIES_JSON);
  entries.kiwi.enabled = false;
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify(entries);
  const response = await submit(env, await token(), s.pairing, ORIGIN, 'kiwi', confirmValue(html));
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Connection profile unavailable/);
  assert.equal(approved(env), 0);
  assert.equal(grantOf(env, s.request), undefined);
  // With only the code, the review says the requested connection is gone and asks the owner to choose.
  const again = await submit(env, await token(), s.pairing);
  assert.equal(again.status, 400);
  assert.match(await again.text(), /The connection this sign-in asked for is not available now/);
});

// The rest of revoking is covered in approve-revoke.test.mjs, which runs without the Worker. This checks the route itself.
test('a connection the owner revokes on the page can no longer call /mcp', async t => {
  const env = bridge(t), s = await tokens(env), access = s.body.access_token;
  assert.equal((await rpc(env, access, 'tools/list')).status, 200);
  const listed = await (await open(env, await token())).text();
  assert.equal(/name="revoke" value="([^"]+)"/.exec(listed)[1], s.request);
  const review = await call(env, '/approve', { method: 'POST', headers: headers(await token(), ORIGIN), body: new URLSearchParams({ revoke: s.request }) });
  assert.match(await review.text(), /Revoke this connection\?/);
  assert.equal((await rpc(env, access, 'tools/list')).status, 200, 'reviewing revokes nothing');
  const done = await call(env, '/approve', { method: 'POST', headers: headers(await token(), ORIGIN),
    body: new URLSearchParams({ revoke: s.request, identity_id: 'legacy', confirm: s.request }) });
  assert.match(await done.text(), /Connection revoked/);
  assert.equal((await rpc(env, access, 'tools/list')).status, 401);
});

// Approving in place: the waiting page links the owner to the review of its own sign-in, in the same window.
const openLink = (env, jwt, code, cookie) => call(env, '/approve?code=' + encodeURIComponent(code), { headers: { ...headers(jwt), ...(cookie ? { Cookie: cookie } : {}) } });

test('the waiting page links the owner to this code only where the owner page exists', async t => {
  const env = bridge(t), s = await signIn(env);
  assert.match(s.html, new RegExp('<a class="btn" href="/approve\\?code=' + s.pairing + '">I’m the owner, review and approve'));
  const plain = await signIn(environment());
  assert.doesNotMatch(plain.html, /\/approve/);
  assert.match(plain.html, /Give this code to the owner of this bridge/);
});

test('the browser that started a sign-in goes from the link straight to its review; any other browser only gets the code filled in', async t => {
  const env = bridge(t), s = await signIn(env), other = await signIn(env, 'w'.repeat(50));
  const own = await openLink(env, await token(), s.pairing, s.cookie);
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('Referrer-Policy'), 'same-origin');
  const html = await own.text();
  assert.match(html, /<h1>Approve ChatGPT\?<\/h1>/);
  assert.match(html, /Opened in this browser, less than a minute ago/);
  assert.match(html, /Do not approve a code that someone else sent you or asked you to approve, or a sign-in link someone sent you/);
  assert.equal(confirmValue(html), s.request);
  assert.doesNotMatch(html, /Started in another browser or device/);
  for (const [label, cookie] of [['no cookie', undefined], ['another sign-in\'s cookie', other.cookie], ['a made-up cookie', '__Host-bridge_signin=' + 'a'.repeat(43)]]) {
    const shown = await (await openLink(env, await token(), s.pairing, cookie)).text();
    assert.equal(confirmValue(shown), undefined, label);
    assert.match(shown, new RegExp('name="code" class="codein"[^>]* value="' + s.pairing.slice(0, 4) + '-' + s.pairing.slice(4) + '"'), label);
  }
  // Typed in another browser, the review says so.
  assert.match(await (await submit(env, await token(), s.pairing)).text(), /Started in another browser or device/);
  assert.equal(approved(env), 0, 'opening links and reviews approves nothing');
  assert.equal((await openLink(env, null, s.pairing, s.cookie)).status, 403, 'the link is still behind the owner\'s Access login');
});

test('a sign-in link someone else built, opened in the owner\'s browser, still carries the warning and no reassurance', async t => {
  // Registration is open, so an attacker can register their own connector, build the /authorize link and send it to
  // the owner. The owner's browser then holds the sign-in cookie, which proves only that this browser opened the link.
  const env = bridge(t), connector = 'https://chatgpt.com/connector/oauth/attackerConnector1';
  const s = await signIn(env, 'v'.repeat(50), connector);
  const html = await (await openLink(env, await token(), s.pairing, s.cookie)).text();
  assert.equal(confirmValue(html), s.request, 'the link still goes straight to the review');
  assert.match(html, /Do not approve a code that someone else sent you or asked you to approve, or a sign-in link someone sent you/);
  assert.match(html, /that does not show who started it/);
  assert.doesNotMatch(html, /Started in this browser|class="verify v-ok"|in the window you came from/);
  assert.match(html, /<dt>Connector<\/dt><dd><span class="mono">attackerConnector1<\/span><span class="sub">Check that it is the connector you created/);
  assert.equal(approved(env), 0);
});

test('a link with an unknown or expired code shows the owner page with the problem on the code field', async t => {
  const env = bridge(t), s = await signIn(env);
  env.DB.raw.prepare('UPDATE oauth_requests SET expires_at = 1 WHERE id = ?').run(s.request);
  const response = await openLink(env, await token(), s.pairing, s.cookie);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /No sign-in is waiting with that code/);
  assert.equal(confirmValue(html), undefined);
  const garbage = await (await openLink(env, await token(), '"><script>', s.cookie)).text();
  assert.doesNotMatch(garbage, /<script>|aria-invalid="true"/);
});

test('approved in the browser that started it, the page carries the sign-in on; approved elsewhere it does not', async t => {
  const env = bridge(t), s = await signIn(env), other = await signIn(env, 'w'.repeat(50));
  const review = await (await openLink(env, await token(), s.pairing, s.cookie)).text();
  const done = await call(env, '/approve', { method: 'POST', headers: { ...headers(await token(), ORIGIN), Cookie: s.cookie },
    body: new URLSearchParams({ code: s.pairing, confirm: confirmValue(review) }) });
  const html = await done.text();
  assert.match(html, /<h1>Approved<\/h1>/);
  assert.match(html, new RegExp('<meta http-equiv="refresh" content="2;url=/authorize/continue\\?request=' + s.request + '">'));
  const continued = await call(env, '/authorize/continue?request=' + s.request, { headers: { Cookie: s.cookie } });
  assert.equal(continued.status, 302);
  assert.ok(new URL(continued.headers.get('Location')).searchParams.get('code'));
  const elsewhere = await (await confirmed(env, other.pairing)).text();
  assert.match(elsewhere, /<h1>Approved<\/h1>/);
  assert.doesNotMatch(elsewhere, /http-equiv="refresh"|authorize\/continue/);
});

test('owner and client see read-only terms before approval and a change of mode requires a fresh sign-in', async t => {
  const env = { ...bridge(t), HITCH_READ_ONLY: 'true' };
  const s = await signIn(env);
  const review = await (await submit(env, await token(), s.pairing)).text();
  assert.match(review, /Read-only access/);
  assert.match(review, /cannot send messages/);
  assert.doesNotMatch(review + s.html, /read and change/);
  env.HITCH_READ_ONLY = 'false';
  assert.equal((await submit(env, await token(), s.pairing, ORIGIN, 'legacy', confirmValue(review))).status, 409);
  assert.equal(approved(env), 0);
  await tokens(env);
  env.HITCH_READ_ONLY = 'true';
  await tokens(env);
  const paused = await (await open(env, await token())).text();
  assert.match(paused, / · read-only/);
  assert.match(paused, / · writes paused/);
  env.HITCH_READ_ONLY = 'false';
  const resumed = await (await open(env, await token())).text();
  assert.match(resumed, / · read-only/);
  assert.match(resumed, / · writes enabled/);
});
