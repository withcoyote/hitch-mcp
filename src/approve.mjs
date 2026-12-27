// The owner's approval page. It is meant to sit behind Cloudflare Access, and it checks the Access token itself:
// a request is the owner's only if it carries a token signed by the account's Access keys, issued for this
// application, unexpired, and for the owner's email. Without the three Access bindings it refuses everyone.
import { boundedText, unb64 } from './crypto.mjs';
import { readOnlyGrant, readOnlyInstall } from './access-mode.mjs';
import { clientProfile, noticeBlock, page, privacyNotice, profileReach, resolvedProfileLabel, signInAdmitted, signInBrowserHash, soleProfile } from './oauth.mjs';
import { allIdentityEnvironments, approveIdentity, identityId, profileKeyStatus, resolveProfile } from './identities.mjs';
import { escapeHtml } from './html.mjs';
import { ICONS, layout, verdict, riderIcon, cast } from './layout.mjs';
import { logEvent } from './gateway-log.mjs';

const KEYS_MS = 10 * 60_000, REFETCH_MS = 60_000, SKEW_MS = 60_000;
let cached = { domain: null, at: 0, tried: 0, keys: new Map() };
const bytes = part => unb64(part.replace(/-/g, '+').replace(/_/g, '/'));
const object = part => JSON.parse(new TextDecoder().decode(bytes(part)));

// Access publishes its signing keys per account. They rotate, so an unknown key id fetches them again,
// at most once a minute. Only a 200 answer that carries at least one key replaces the keys held: a refused,
// redirected or empty answer leaves them as they were. Keys are used for ten minutes from the start of the
// fetch that delivered them and no longer, so a failing refresh never extends them.
async function fetchKeys(domain) {
  const keys = new Map();
  try {
    const response = await fetch(domain + '/cdn-cgi/access/certs', { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    if (response.status !== 200) { await response.body?.cancel(); return keys; }
    for (const jwk of (await response.json()).keys ?? []) {
      if (jwk.kty === 'RSA') keys.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    return keys;
  } catch { return new Map(); }
}

// The keys held are shared between requests, and a request waits while they are fetched. So a request works
// only with a key set it took for its own team address: the one held when it arrived, or the one its fetch
// delivered. It never reads the shared copy again after waiting, except to take a newer set of the same team.
// Every request that needs a fetch makes its own, never waiting on one another request started, and a set is
// published only over an older one of the same team, so a slow answer cannot replace keys fetched after it.
async function accessKey(env, kid, now) {
  const domain = env.ACCESS_TEAM_DOMAIN;
  if (cached.domain !== domain) cached = { domain, at: 0, tried: 0, keys: new Map() };
  let held = cached;
  const fresh = set => set.domain === domain && set.keys.size > 0 && now - set.at <= KEYS_MS;
  if (!fresh(held) || (!held.keys.has(kid) && now - held.tried > REFETCH_MS)) {
    held.tried = now;
    const fetched = { domain, at: now, tried: now, keys: await fetchKeys(domain) };
    if (fetched.keys.size) {
      if (cached.domain === domain && cached.at < fetched.at) cached = fetched;
      held = cached.domain === domain && cached.at >= fetched.at ? cached : fetched;
    }
  }
  return fresh(held) ? held.keys.get(kid) : undefined;
}

export async function ownerExpiry(request, env, now) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.OWNER_EMAIL) return null;
  const token = request.headers.get('Cf-Access-Jwt-Assertion') ?? '', parts = token.split('.');
  if (token.length > 8192 || parts.length !== 3) return null;
  try {
    const header = object(parts[0]), claims = object(parts[1]);
    const started = now ?? Date.now();
    const key = header.alg === 'RS256' && await accessKey(env, header.kid, started);
    if (!key || !await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]))) return null;
    // exp is required; nbf and iat are checked when present. All must be numbers, with a minute's allowance for clocks.
    const from = [claims.nbf, claims.iat].filter(value => value !== undefined);
    const expiry = claims.exp * 1000;
    if (!Number.isFinite(claims.exp) || !Number.isFinite(expiry) || expiry <= (now ?? Date.now()) ||
        !from.every(value => Number.isFinite(value) && value * 1000 <= started + SKEW_MS)) return null;
    return claims.iss === env.ACCESS_TEAM_DOMAIN && [].concat(claims.aud).includes(env.ACCESS_AUD) &&
      typeof claims.email === 'string' && claims.email.toLowerCase() === env.OWNER_EMAIL.toLowerCase() ? expiry : null;
  } catch { return null; }
}

export async function isOwner(request, env, now) {
  return await ownerExpiry(request, env, now) !== null;
}

const escape = escapeHtml;
const hidden = (name, value) => '<input type="hidden" name="' + name + '" value="' + escape(value) + '">';
const shownCode = code => code.slice(0, 4) + '-' + code.slice(4);
// Every owner page. Its forms post back here, and under no-referrer a browser would name its Origin as the word
// null, which the check below refuses; same-origin makes the browser name this site and still tells no other site anything.
function ownerPage(env, options) {
  const response = layout({ owner: true, ownerLinks: env.OWNERSHIP_ENABLED === 'true' ? 'recovery' : true, section: 'connections', ...options });
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}
const refused = () => page('Owner only', ['This page is only for the owner of this bridge, signed in through Cloudflare Access. ' +
  'If you are connecting an app, go back to its window and wait for approval there.'], null, 403);

const CLIENT_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', other: 'an app listed in OAUTH_REDIRECT_URIS' };
const kindName = profile => profile.actorKind === 'service' ? 'Service user' : 'Member';
// The app behind a sign-in or a connection, decided as everywhere else: from the redirect addresses its client
// registered, under the current settings. null when the settings no longer admit it.
const appKind = (env, uris) => { try { return clientProfile(JSON.parse(uris), env); } catch { return null; } };
const pending = (env, code, now) => env.DB.prepare('SELECT r.id, r.client_id, r.redirect_uri, r.created_at, r.requested_identity_id, r.browser_hash, c.redirect_uris FROM oauth_requests r ' +
  'LEFT JOIN oauth_clients c ON c.id = r.client_id WHERE r.pairing_code = ? AND r.approved = 0 AND r.code_hash IS NULL AND r.expires_at > ?').bind(code, now).first();
const waitingCount = async (env, now, except = '') => (await env.DB.prepare('SELECT count(*) AS n FROM oauth_requests WHERE approved = 0 AND code_hash IS NULL AND expires_at > ? AND id != ?')
  .bind(now, except).first())?.n ?? 0;
// The same test the sign-in itself must pass: the app's registration and this request's address are both still allowed.
const admitted = (env, row) => signInAdmitted(row.redirect_uris, row.redirect_uri, env);
// Whether this browser is the one that started the sign-in: it holds the sign-in's own host-only cookie. A stranger
// cannot put that cookie in the owner's browser, so a match means the owner came from the sign-in's own window.
const sameBrowser = async (request, row) => typeof row.browser_hash === 'string' && row.browser_hash === await signInBrowserHash(request);
const ago = (now, at) => { const minutes = Math.max(0, Math.floor((now - at) / 60_000)); return minutes ? minutes + ' min ago' : 'less than a minute ago'; };

// The owner's list of connections: every enabled profile, with the grants that still hold an unexpired token under
// it. A grant id is not a credential (its tokens are), but it is still never shown: it travels only as a hidden value
// of the page's own forms. A profile's key is never shown either; it stays in the Worker's settings.
const MAX_LISTED = 50;
const LIVE_GRANTS = 'SELECT t.grant_id, gi.identity_id, gi.approved_at, MAX(t.expires_at) AS expires_at, c.redirect_uris FROM oauth_tokens t ' +
  'JOIN oauth_grant_identities gi ON gi.grant_id = t.grant_id LEFT JOIN oauth_clients c ON c.id = t.client_id WHERE t.expires_at > ? ';
const liveGrants = (env, now) => env.DB.prepare(LIVE_GRANTS + 'GROUP BY t.grant_id ORDER BY gi.approved_at DESC, t.grant_id LIMIT ?').bind(now, MAX_LISTED + 1).all();
const liveGrant = (env, grant, now) => env.DB.prepare(LIVE_GRANTS + 'AND t.grant_id = ? GROUP BY t.grant_id').bind(now, grant).first();
const day = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString().slice(0, 10) : 'an unknown date';
// What the owner is shown of a connection: its profile and app as the current settings name them, and its dates.
function described(env, row) {
  const profile = resolveProfile(env, row.identity_id);
  return { profile: profile ? resolvedProfileLabel(profile) : 'a connection profile that is no longer available (' + escape(row.identity_id) + ')',
    name: profile ? escape(profile.name) : escape(row.identity_id),
    app: escape(CLIENT_NAMES[appKind(env, row.redirect_uris)] ?? 'an app this bridge no longer admits'),
    approved: day(row.approved_at), until: day(row.expires_at) };
}
// The riders in the owner's picture, one for each listed connection, the one approved longest ago in front. A
// connection's profile and kind of app choose its rider (see cast), so a profile through the same app is the same
// rider on every page and whenever it connects again, unless one longer aboard has that rider. One approved within the
// last minute drops in. joining: a sign-in approved just now, which has no token yet and so is not among rows. Each
// connection's row in the list shows its rider, placed first in the row by the stylesheet.
const FRESH_MS = 60_000;
function riders(env, rows, now, joining = null) {
  const aboard = [...rows.slice(0, MAX_LISTED).sort((a, b) => a.approved_at - b.approved_at), ...(joining ? [joining] : [])];
  const apps = aboard.map(row => appKind(env, row.redirect_uris)), kinds = cast(aboard.map((row, place) => row.identity_id + ' ' + apps[place]));
  return aboard.map((row, place) => { const app = apps[place];
    return { kind: kinds[place], grant: row.grant_id, title: (resolveProfile(env, row.identity_id)?.name ?? row.identity_id) + ' through ' + (CLIENT_NAMES[app] ?? 'an app this bridge no longer admits'),
      fresh: row === joining || now - row.approved_at < FRESH_MS }; });
}
const connectionRow = (env, row, kind) => {
  const shown = described(env, row);
  const mode = readOnlyGrant(row.grant_id) ? 'read-only' : readOnlyInstall(env) ? 'writes paused' : 'writes enabled';
  return '<li class="row"><span>' + shown.app + ' · ' + mode + '<span class="sub"><span class="nw">Approved ' + shown.approved + '</span><span class="sep"> · </span><span class="nw">lasts until ' + shown.until +
    '</span></span></span>' + riderIcon(kind) + '<form method="post" action="/approve">' + hidden('revoke', row.grant_id) +
    '<button class="btn-ghost btn-sm">Revoke…</button></form></li>'; };
// aboard: the page's riders, which say which rider each listed connection is.
function connectionList(env, rows, aboard) {
  const listed = rows.slice(0, MAX_LISTED), kindOf = row => aboard.find(rider => rider.grant === row.grant_id).kind;
  const profiles = allIdentityEnvironments(env).map(profile => resolveProfile(env, identityId(profile))).filter(Boolean);
  const groups = profiles.map(profile => {
    const mine = listed.filter(row => row.identity_id === profile.id);
    return '<li><div class="row"><span><span class="name">' + escape(profile.name) + '</span><span class="sub">' + kindName(profile) + ' · ' +
      profileReach(profile) + '</span></span><span class="count">' + (mine.length ? mine.length + ' connected' : 'Not connected') + '</span></div>' +
      (mine.length ? '<ul class="sublist">' + mine.map(row => connectionRow(env, row, kindOf(row))).join('') + '</ul>' : '') + '</li>';
  });
  const orphans = listed.filter(row => !profiles.some(profile => profile.id === row.identity_id));
  if (orphans.length) groups.push('<li><div class="row"><span><span class="name">Profiles no longer available</span><span class="sub">' +
    orphans.map(row => described(env, row).profile).join(', ') + '</span></span><span class="count">' + orphans.length + ' connected</span></div><ul class="sublist">' +
    orphans.map(row => connectionRow(env, row, kindOf(row))).join('') + '</ul></li>');
  return '<h2>Connections</h2>' + (groups.length ? '<ul class="list">' + groups.join('') + '</ul>' : '<p class="hint">No connection profiles are currently configured and enabled.</p>') +
    (rows.length ? '' : '<p class="hint">No app is connected through this bridge right now.</p>') +
    (rows.length > MAX_LISTED ? '<p class="hint">More connections exist than this page lists. The ones approved longest ago are not shown.</p>' : '');
}

function keySetup(env) {
  const profiles = profileKeyStatus(env);
  if (!profiles.length) return '';
  return '<section id="key-setup"><h2>Key setup</h2><ul class="list">' +
    profiles.map(({ name, binding, configured }) => '<li><div class="row"><span class="name">' + escape(name) +
      '</span>' + (configured ? '<span class="tag t-good">Configured</span>' : '<span class="tag t-bad">Missing key</span>') +
      '</div><code class="sub">' + escape(binding) + '</code></li>').join('') +
    '</ul><p class="hint">In Cloudflare, open this Worker → Settings → Variables and Secrets. Add or edit a Secret with the name shown above, then deploy. Configured means present, not verified by Capy.</p></section>';
}

// The owner's page: the pairing code box, then every profile and its connections. title and lead say what happened
// (an error keeps its own title); error: a problem with the code, shown on its field; code: what goes back in the box.
async function home(env, now, { title = 'Approve a connection', lead = 'Enter the pairing code from the app’s window. Next you see the app and choose which connection it gets. Approve only a connection you started yourself.',
  error = '', code = '', status = 200 } = {}) {
  const waiting = await waitingCount(env, now), rows = (await liveGrants(env, now)).results ?? [], aboard = riders(env, rows, now);
  const body = '<h1>' + escape(title) + '</h1><p class="lede">' + lead + '</p>' +
    '<span class="pill' + (waiting ? '' : ' quiet') + '"><span class="dot"></span>' + (waiting ? waiting + ' sign-in' + (waiting === 1 ? '' : 's') + ' waiting' : 'No sign-in is waiting') + '</span>' +
    // With several profiles the notice belongs on the review, where the connection is chosen and its reach is known.
    (allIdentityEnvironments(env).length > 1 ? '' : noticeBlock(privacyNotice(env, soleProfile(env)))) + '<form method="post" action="/approve"><label>Pairing code<input name="code" class="codein" placeholder="XXXX-XXXX" autocomplete="off" spellcheck="false" maxlength="20" required' +
    (code ? ' value="' + escape(code) + '"' : ' autofocus') + (error ? ' aria-invalid="true" aria-describedby="code-error"' : '') + '></label>' +
    (error ? '<p class="err" id="code-error">' + ICONS.warn + error + '</p>' : '') + '<div class="actions"><button>Review the sign-in</button></div></form>' + connectionList(env, rows, aboard);
  return ownerPage(env, { title, body: body + keySetup(env), status, wide: true, riders: aboard });
}

// The pairing code alone tells the owner nothing about who started the sign-in, and anyone can start one, so the
// owner is shown the stored request before anything is approved, and the approval counts only for that request.
// The owner chooses the connection here, from the profiles the operator configured; the sign-in's own request, if
// it made one, is only preselected and labelled. selected: the profile to preselect. problem: why the page is shown again.
const ONLY_YOUR_OWN = 'Approve it only if you started it yourself from your own app. Do not approve a code that someone else sent you or asked you to approve, or a sign-in link someone sent you.';
async function review(request, env, row, code, selected, now, problem = '') {
  const profiles = allIdentityEnvironments(env);
  const others = await waitingCount(env, now, row.id), here = await sameBrowser(request, row);
  const kind = clientProfile([row.redirect_uri], env), app = CLIENT_NAMES[kind];
  const connector = /^https:\/\/chatgpt\.com\/connector\/oauth\/([A-Za-z0-9_-]+)$/.exec(row.redirect_uri)?.[1];
  const asked = row.requested_identity_id, askedProfile = asked ? resolveProfile(env, asked) : null;
  const several = profiles.length > 1, sole = several ? null : resolveProfile(env, identityId(profiles[0] ?? {}) ?? '');
  const title = kind === 'other' ? 'Approve this sign-in?' : 'Approve ' + app + '?';
  const choice = several
    ? '<label>Connect as<select name="identity_id" required>' + (selected ? '' : '<option value="" selected disabled>Choose a connection</option>') +
      profiles.map(profile => { const id = identityId(profile), resolved = resolveProfile(env, id);
        return '<option value="' + escape(id) + '"' + (id === selected ? ' selected' : '') + '>' + resolvedProfileLabel(resolved) + (id === asked ? ' (requested)' : '') + '</option>'; }).join('') +
      '</select></label>' +
      (askedProfile && selected === asked ? '<p class="hint">The sign-in asked for this profile. Check that it is the one you want this app to have before you approve.</p>' : '')
    : hidden('identity_id', sole ? sole.id : '');
  const body = '<h1>' + escape(title) + '</h1><p class="lede">' + (readOnlyInstall(env)
      ? 'Read-only access. This app can read the selected account’s Capy data. It cannot send messages, change issues, start work or interrupt agents.'
      : several ? 'Choose which Capy account this connection uses. It will be able to read and change Capy data as that account.'
      : sole ? 'It will be able to read and change Capy data as <strong>' + escape(sole.name) + '</strong>.' : '') + '</p>' +
    // The sign-in cookie proves only which browser opened /authorize, not who built that link: anyone can register a
    // client and send the owner a sign-in link, so the warning stays on every review and "this browser" is never a pass.
    '<div class="stack">' + verdict('warn', here ? 'Opened in this browser, ' + ago(now, row.created_at) : 'Started in another browser or device',
      (here ? 'This browser opened the sign-in, but that does not show who started it. ' : '') + ONLY_YOUR_OWN) +
    (others ? verdict('warn', others + ' other sign-in' + (others === 1 ? ' is' : 's are') + ' also waiting', 'If you started only one, someone else started the others.') : '') + '</div>' +
    '<dl class="facts"><dt>App</dt><dd>' + escape(app) + '</dd>' +
    (connector ? '<dt>Connector</dt><dd><span class="mono">' + escape(connector) + '</span><span class="sub">Check that it is the connector you created.</span></dd>'
      : '<dt>Callback</dt><dd><span class="mono">' + escape(row.redirect_uri) + '</span></dd>') +
    '<dt>Started</dt><dd>' + ago(now, row.created_at) + '</dd>' +
    (asked && !askedProfile ? '<dt>Requested</dt><dd>a profile that is no longer available</dd>' : '') +
    (sole ? '<dt>Connection</dt><dd>' + escape(sole.name) + '<span class="sub">' + profileReach(sole) + '</span></dd>' : '') + '</dl>' +
    '<form method="post" action="/approve">' + hidden('code', code) + hidden('confirm', row.id) + choice +
    (problem ? '<p class="err">' + ICONS.warn + problem + '</p>' : '') +
    '<div class="actions"><button>Approve</button><a class="btn btn-ghost" href="/approve">Don’t approve</a></div></form>' +
    (others ? '' : '<p class="hint">No other sign-in is waiting.</p>') +
    '<details><summary>Technical details</summary><dl class="facts"><dt>Callback</dt><dd><span class="mono">' + escape(row.redirect_uri) + '</span></dd>' +
    '<dt>Client id</dt><dd><span class="mono">' + escape(row.client_id) + '</span></dd><dt>Pairing code</dt><dd><span class="mono">' + escape(shownCode(code)) + '</span></dd>' +
    '<dt>Started</dt><dd><span class="mono">' + escape(new Date(row.created_at).toISOString()) + '</span></dd></dl></details>' +
    noticeBlock(privacyNotice(env, several ? resolveProfile(env, selected) : soleProfile(env)));
  return ownerPage(env, { title, body, status: problem ? 400 : 200 });
}

// Same clock as approveIdentity's fence: the database's own time, so a slow write cannot outlive the owner's login.
const SQL_NOW = "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// Revoking follows the approval's pattern: the first post only shows the connection, and the confirmation counts
// only for the connection shown (its grant and the profile it was approved for). Revoking deletes the grant's
// tokens and spent-refresh markers in one transaction. The grant's profile mapping stays: every check of a grant
// requires a live token, so the grant fails closed, and approveIdentity's clean-up removes the mapping later.
async function revocation(request, env, now, fields, ownerUntil) {
  const clock = () => now ?? Date.now();
  const gone = async () => {
    const response = await home(env, clock(), { title: 'That connection is not live', lead: 'It may have been revoked already, or its sign-in expired. Nothing was revoked.' });
    return ownerUntil > clock() ? response : refused();
  };
  const grants = fields.getAll('revoke'), grant = grants[0] ?? '';
  if (grants.length !== 1 || !grant.length || grant.length > 200) return gone();
  const row = await liveGrant(env, grant, clock());
  if (ownerUntil <= clock()) return refused();
  if (!row) return gone();
  const shown = described(env, row);
  const confirming = fields.getAll('confirm').length === 1 && fields.get('confirm') === grant &&
    fields.getAll('identity_id').length === 1 && fields.get('identity_id') === row.identity_id;
  if (!confirming) {
    const response = ownerPage(env, { title: 'Revoke this connection?', body: '<h1>Revoke this connection?</h1><p class="lede">The app loses its sign-in now and cannot renew it. ' +
      'To use this bridge again it has to sign in again, and you have to approve it.</p>' +
      '<dl class="facts"><dt>Connection profile</dt><dd>' + shown.profile + '</dd><dt>Client app</dt><dd>' + shown.app + '</dd><dt>Approved</dt><dd>' + shown.approved + '</dd>' +
      '<dt>Sign-in lasts until</dt><dd>' + shown.until + ', unless the app renews it</dd></dl>' +
      '<form method="post" action="/approve">' + hidden('revoke', grant) + hidden('identity_id', row.identity_id) + hidden('confirm', grant) +
      '<div class="actions"><button class="btn-danger">Revoke this connection</button><a class="btn btn-ghost" href="/approve">Keep it</a></div></form>' });
    return ownerUntil > clock() ? response : refused();
  }
  // Recheck the owner after the body and the lookup, immediately before the write; the write fences it again.
  if (!await isOwner(request, env, now)) return refused();
  const at = clock();
  const fence = 'grant_id = ? AND EXISTS (SELECT 1 FROM oauth_grant_identities gi WHERE gi.grant_id = ? AND gi.identity_id = ?) ' +
    `AND EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = ? AND t.expires_at > MAX(?, ${SQL_NOW})) AND ? > MAX(?, ${SQL_NOW})`;
  const values = [grant, grant, row.identity_id, grant, at, ownerUntil, at];
  const [, removed] = await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_spent_refresh WHERE ' + fence).bind(...values),
    env.DB.prepare('DELETE FROM oauth_tokens WHERE ' + fence).bind(...values),
  ]);
  if (!removed.meta.changes) return gone();
  console.log(JSON.stringify({ event: 'connection_revoked', identity: row.identity_id, client: appKind(env, row.redirect_uris) }));
  await logEvent(env, { kind: 'signin', status: 'revoked', reason: appKind(env, row.redirect_uris), identity: row.identity_id, detail: 'revoked by the owner' });
  return ownerPage(env, { title: 'Connection revoked', state: 'flat', body: '<h1>Connection revoked</h1><p class="lede"><strong>' + shown.name + '</strong> through <strong>' + shown.app +
    '</strong> is no longer connected. The app has to sign in again, with your approval, to use this bridge.</p><div class="actions"><a class="link" href="/approve">Back to the owner page</a></div>' });
}

export async function approve(request, env, now) {
  const clock = () => now ?? Date.now();
  const ownerUntil = await ownerExpiry(request, env, now);
  if (ownerUntil === null) return refused();
  if (request.method === 'GET') {
    // The waiting page's own button brings the owner here with the code. Only the browser that started that sign-in
    // goes straight to its review; any other browser gets the code in the box and reviews it as if typed.
    const linked = (new URL(request.url).searchParams.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const row = linked.length === 8 && await pending(env, linked, clock());
    const response = row && admitted(env, row) && await sameBrowser(request, row)
      ? await review(request, env, row, linked, row.requested_identity_id && resolveProfile(env, row.requested_identity_id) ? row.requested_identity_id : '', clock())
      : await home(env, clock(), linked.length === 8 && !row ? { code: shownCode(linked), error: 'No sign-in is waiting with that code. It may have expired; a code stops working after ten minutes.' }
        : { code: linked.length === 8 ? shownCode(linked) : '' });
    return ownerUntil > clock() ? response : refused();
  }
  // A form posted from another site would carry the owner's login with it, so only this page's own form counts.
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    console.log(JSON.stringify({ event: 'approval', refused: 'origin' }));
    await logEvent(env, { kind: 'signin', status: 'refused', reason: 'other_origin', identity: null, detail: 'an owner form posted from another site' });
    return refused();
  }
  const body = await boundedText(request, 2048);
  if (ownerUntil <= clock()) return refused();
  if (body === null) return home(env, clock(), { title: 'Approval request too large', lead: 'Enter the pairing code again.', status: 413 });
  const fields = new URLSearchParams(body);
  if (fields.has('revoke')) return revocation(request, env, now, fields, ownerUntil);
  const code = (fields.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const several = allIdentityEnvironments(env).length > 1;
  // Only the owner's own form chooses a profile. A legacy or single-profile install has nothing to choose, and an
  // operator's own scripted approval may leave the field out. With several profiles the review page preselects the
  // one the sign-in asked for, if any, but an approval still has to name one.
  const sole = several ? '' : env.BRIDGE_IDENTITIES_JSON === undefined ? 'legacy' : identityId(allIdentityEnvironments(env)[0] ?? {}) ?? '';
  const chosen = fields.getAll('identity_id').length <= 1 ? fields.get('identity_id') || sole : null;
  const unavailable = () => home(env, clock(), { title: 'Connection profile unavailable', lead: 'Choose a configured, enabled connection profile.', status: 400 });
  if (chosen === null || (chosen && !resolveProfile(env, chosen))) return unavailable();
  // The waiting request comes first, so a mistyped or expired code says so rather than report a profile problem.
  const row = code.length === 8 && await pending(env, code, clock());
  if (ownerUntil <= clock()) return refused();
  if (!row) return home(env, clock(), { title: 'No connection is waiting with that code', lead: 'Check the code in the app window. A code stops working after ten minutes.',
    code: fields.get('code') ?? '', error: 'No sign-in is waiting with that code.' });
  // Recheck the owner after the body and pending-request lookup, immediately before approval.
  const confirming = fields.getAll('confirm').length === 1 && fields.get('confirm') === row.id;
  if (confirming && !await isOwner(request, env, now)) return refused();
  if (!admitted(env, row)) return home(env, clock(), { title: 'This bridge no longer admits that app', lead: 'The app or address behind this code is not in this bridge\'s settings any more, so the sign-in cannot be approved. Nothing was approved.', status: 409 });
  if (readOnlyInstall(env) !== readOnlyGrant(row.id)) return home(env, clock(), { title: 'Connection permissions changed',
    lead: 'Start the sign-in again to review the current permissions. Nothing was approved.', status: 409 });
  const asked = row.requested_identity_id && resolveProfile(env, row.requested_identity_id) ? row.requested_identity_id : '';
  // A confirmation counts only for the very request the owner was shown, and only with a connection the owner chose.
  if (!confirming || !chosen) {
    const problem = !fields.get('identity_id') && row.requested_identity_id && !asked ? 'The connection this sign-in asked for is not available now. Choose a configured, enabled connection profile.'
      : confirming ? 'Choose the connection this app gets.' : '';
    const response = await review(request, env, row, code, chosen || asked, clock(), problem);
    return ownerUntil > clock() ? response : refused();
  }
  const profile = resolveProfile(env, chosen);
  const here = await sameBrowser(request, row);
  const approved = await approveIdentity(env, code, chosen, clock(), row.id, ownerUntil);
  // A fixed shape: the outcome, the profile approved and the kind of app. Never a code, request, address or email.
  console.log(JSON.stringify({ event: 'approval', approved, identity: chosen, client: appKind(env, row.redirect_uris) }));
  if (approved) await logEvent(env, { kind: 'signin', status: 'approved', reason: appKind(env, row.redirect_uris), identity: chosen,
    detail: (here ? 'approved in the browser that started it' : 'approved from another browser or device') });
  if (!approved) return home(env, clock(), { title: 'No connection is waiting with that code', lead: 'Check the code in the app window. A code stops working after ten minutes.' });
  const app = escape(CLIENT_NAMES[clientProfile([row.redirect_uri], env)] ?? 'The app');
  // The picture shows the connections already live and the one just approved dropping in to join them. The approval
  // is already written, so a list that cannot be read only leaves the others out of the picture.
  const live = await liveGrants(env, clock()).then(listed => listed.results ?? [], () => []);
  const riding = riders(env, live, Infinity, { identity_id: chosen, redirect_uris: JSON.stringify([row.redirect_uri]) });
  // In the browser that started the sign-in, this page carries on with it, so the owner never has to switch windows.
  return ownerPage(env, here
    ? { title: 'Approved', state: 'steady', riders: riding, refresh: '/authorize/continue?request=' + encodeURIComponent(row.id), refreshSeconds: 2,
      body: '<h1>Approved</h1><p class="lede">This connection uses <strong>' + escape(profile.name) + '</strong>. Taking you back to ' + app + '…</p>' +
        '<div class="actions"><a class="btn btn-ghost" href="/authorize/continue?request=' + escape(encodeURIComponent(row.id)) + '">Continue to ' + app + ICONS.arrow + '</a></div>' }
    : { title: 'Approved', state: 'steady', riders: riding, body: '<h1>Approved</h1><p class="lede">This connection uses <strong>' + escape(profile.name) +
        '</strong>. The app window continues by itself within a few seconds. You can close this page.</p><div class="actions"><a class="link" href="/approve">Back to the owner page</a></div>' });
}
