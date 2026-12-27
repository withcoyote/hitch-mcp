// A small OAuth 2.1 authorization server for one MCP resource.
// A sign-in is approved by pairing code, either on the owner's page behind Cloudflare Access (approve.mjs)
// or by a row update that only someone with access to the Cloudflare account can make.
import { readOnlyInstall } from './access-mode.mjs';
import { b64url, boundedText, randomToken, sha256, sha256hex } from './crypto.mjs';
import { allIdentityEnvironments, environmentForGrantIdentity, identityEnabled, identityId, resolveProfile } from './identities.mjs';
import { escapeHtml } from './html.mjs';
import { ICONS, layout } from './layout.mjs';

// Registration is open to anyone, so the client cap is spam protection, not a limit on real connections. A client
// holding an unexpired token is never evicted and a refresh token lasts thirty days, so the cap must leave room for
// every connector set up within that time; ten made /register refuse after about ten setups in a month.
export const MAX_CLIENTS = 50;
const MAX_PENDING = 5, UNUSED_CLIENT_MS = 10 * 60_000, MAX_BODY = 16384;
const UNUSED = 'id NOT IN (SELECT client_id FROM oauth_tokens) AND id NOT IN (SELECT client_id FROM oauth_requests)';
const REQUEST_MS = 10 * 60_000, CODE_MS = 60_000, ACCESS_MS = 60 * 60_000, REFRESH_MS = 30 * 24 * 60 * 60_000;
const PAIRING = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
// An authorization redirect carries a code or the request's state in its address: never stored, never passed on as a referrer.
const redirectTo = url => new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff' } });
const oauthError = (error, status = 400) => json({ error }, status);

const issuer = request => new URL(request.url).origin;
const resource = request => issuer(request) + '/mcp';

export function metadata(request) {
  const origin = issuer(request), path = new URL(request.url).pathname;
  if (path.startsWith('/.well-known/oauth-protected-resource')) {
    return json({ resource: resource(request), authorization_servers: [origin], scopes_supported: ['wake'], bearer_methods_supported: ['header'] });
  }
  return json({
    issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
    registration_endpoint: origin + '/register', response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['wake'],
    authorization_response_iss_parameter_supported: true,
  });
}

// Each named client app may receive an authorization code only at its own documented redirect addresses.
const CLIENT_REDIRECTS = {
  chatgpt: url => url.origin === 'https://chatgpt.com' &&
    (url.pathname === '/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(url.pathname)),
  claude: url => url.origin === 'https://claude.ai' && url.pathname === '/api/mcp/auth_callback',
};

// OAUTH_CLIENTS names the built-in client apps this Worker lets sign in. Without the setting that is ChatGPT
// alone; Claude is admitted only when named. A name that is not a known client means the setting cannot be
// trusted, so nothing is accepted.
function enabledClients(env) {
  const named = String(env?.OAUTH_CLIENTS ?? '').split(',').map(part => part.trim()).filter(Boolean);
  if (!named.length) return ['chatgpt'];
  return named.every(name => Object.hasOwn(CLIENT_REDIRECTS, name)) ? named : [];
}

// OAUTH_REDIRECT_URIS lists further redirect addresses the operator admits, for a standard MCP client that is
// neither built-in app. Each entry is one exact address: https on a named host and the default port, or http on a loopback
// IP literal (not the name localhost) for a desktop client. A loopback entry is written without a port and matches any port, because such a
// client listens on a port it picks at run time (RFC 8252 section 7.3). No wildcard, query, fragment or
// credentials. An entry that does not fit, or that names a built-in app's host, voids the whole setting.
const LOOPBACK = new Set(['127.0.0.1', '[::1]']);
const MAX_EXTRA = 8;
const loopback = url => url.protocol === 'http:' && LOOPBACK.has(url.hostname);
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const hosted = url => url.protocol === 'https:' && HOSTNAME.test(url.hostname);
const builtIn = url => ['chatgpt.com', 'claude.ai'].some(host => url.hostname === host || url.hostname.endsWith('.' + host));
const plain = (url, value) => url.href === value && !/[?#]/.test(value) && !url.username && !url.password;
function extraRedirects(env) {
  const listed = String(env?.OAUTH_REDIRECT_URIS ?? '').split(',').map(part => part.trim()).filter(Boolean);
  if (!listed.length) return [];
  if (listed.length > MAX_EXTRA) return null;
  const entries = [];
  for (const value of listed) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (value.length > 512 || !plain(url, value) || url.port || builtIn(url) || !(hosted(url) || loopback(url))) return null;
    entries.push(url);
  }
  return entries;
}
const matchesExtra = (url, entries) => entries.some(entry => entry.protocol === url.protocol && entry.hostname === url.hostname &&
  entry.pathname === url.pathname && (loopback(entry) ? url.port !== '0' : !url.port));

// The profile a redirect address belongs to: a built-in app's name, 'other' for an operator-listed address,
// or null when nothing admits it. A setting that cannot be trusted admits nothing at all.
function redirectProfile(value, env) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (typeof value !== 'string' || !plain(url, value)) return null;
  const clients = enabledClients(env), extra = extraRedirects(env);
  if (!clients.length || extra === null) return null;
  return clients.find(name => CLIENT_REDIRECTS[name](url)) ?? (matchesExtra(url, extra) ? 'other' : null);
}

// The client app is derived from registered redirect addresses, never MCP clientInfo or a tool argument.
// A registration cannot mix apps: otherwise a Claude sign-in could acquire ChatGPT event capabilities.
export function clientProfile(uris, env) {
  if (!Array.isArray(uris) || !uris.length) return null;
  const profiles = new Set(uris.map(uri => redirectProfile(uri, env)));
  return profiles.size === 1 ? [...profiles][0] : null;
}

// The one rule every step that starts a sign-in, approves it or issues a code or token applies: the client's whole
// registration (stored JSON) is still admitted as one app, and the request's address is one of its registered addresses.
export function signInAdmitted(registered, redirect, env) {
  let uris;
  try { uris = JSON.parse(registered); } catch { return false; }
  return clientProfile(uris, env) !== null && uris.includes(redirect);
}

export async function clientProfileOfGrant(env, grant, now) {
  const clock = () => now ?? Date.now();
  const row = await env.DB.prepare('SELECT c.redirect_uris, gi.identity_id, t.expires_at FROM oauth_clients c JOIN oauth_tokens t ON t.client_id = c.id ' +
    'JOIN oauth_grant_identities gi ON gi.grant_id = t.grant_id WHERE t.grant_id = ? AND t.expires_at > ? ORDER BY t.expires_at DESC LIMIT 1').bind(grant, clock()).first();
  if (!row || row.expires_at <= clock() || !resolveProfile(env, row.identity_id)) return null;
  try { return clientProfile(JSON.parse(row.redirect_uris), env); } catch { return null; }
}

export async function register(request, env, now = Date.now()) {
  let body;
  try { body = JSON.parse(await boundedText(request, MAX_BODY)); } catch { return oauthError('invalid_client_metadata'); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !clientProfile(uris, env)) return oauthError('invalid_redirect_uri');
  // Registration is open to anyone. Expiry, any necessary eviction, and admission happen in one
  // transaction so concurrent requests cannot overfill the cap or evict more clients than needed.
  // A client holding an unexpired sign-in or token is never an eviction candidate. Only a client that never completed
  // a sign-in expires after ten minutes: apps keep their client id per connector, so one that has signed in stays
  // registered after its connections are revoked or expire, and goes only to make room, after every never-used one.
  const id = 'client_' + randomToken(18);
  const [, , , , , admitted] = await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM oauth_tokens WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM oauth_clients WHERE created_at <= ? AND id NOT IN (SELECT client_id FROM oauth_client_use) AND ' + UNUSED).bind(now - UNUSED_CLIENT_MS),
    env.DB.prepare('DELETE FROM oauth_clients WHERE id = (SELECT c.id FROM oauth_clients c LEFT JOIN oauth_client_use u ON u.client_id = c.id WHERE ' + UNUSED.replaceAll('id NOT IN', 'c.id NOT IN') +
      ' ORDER BY u.used_at IS NOT NULL, coalesce(u.used_at, c.created_at), c.rowid LIMIT 1) AND (SELECT count(*) FROM oauth_clients) >= ?').bind(MAX_CLIENTS),
    env.DB.prepare('DELETE FROM oauth_client_use WHERE client_id NOT IN (SELECT id FROM oauth_clients)'),
    env.DB.prepare('INSERT INTO oauth_clients (id, redirect_uris, created_at) SELECT ?, ?, ? WHERE (SELECT count(*) FROM oauth_clients) < ?')
      .bind(id, JSON.stringify(uris), now, MAX_CLIENTS),
  ]);
  if (!admitted.meta.changes) return oauthError('registration_limit_reached', 429);
  return json({ client_id: id, client_id_issued_at: Math.floor(now / 1000), redirect_uris: uris, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201);
}

// A page of plain lines under one heading, in the shared layout. Each line is escaped HTML; a line that is itself a
// form, list or block goes in as it is, the first text line reads as the page's lead. options: layout's state, owner and so on.
export const page = (title, lines, refresh, status = 200, options = {}) => {
  let lead = true;
  const body = '<h1>' + html(title) + '</h1>' + lines.map(line => {
    if (/^<(form|div|ul|dl|details|h2)\b/.test(line)) return line;
    const paragraph = '<p' + (lead ? ' class="lede"' : '') + '>' + line + '</p>';
    lead = false;
    return paragraph;
  }).join('');
  return layout({ title, body, refresh, status, state: status >= 400 ? 'flat' : 'quiet', ...options });
};

// Shown on the sign-in page and on the owner's approval form, before anything is approved. PRIVACY_NOTICE_URL is
// the operator's own notice: an https address with no login in it. OPERATOR_CONTACT is how to reach the operator.
// A value that does not fit is treated as absent, and the page says no notice was published rather than hide it.
const html = escapeHtml;
// With a chosen or sole configured profile the notice states that profile's reach (asked: the sign-in's own request,
// which the owner may still change). With several profiles and none chosen yet it says the owner chooses the connection;
// a legacy install, with no profiles configured, speaks of the key itself.
export function privacyNotice(env, profile = null, asked = false) {
  let link = null;
  const address = env?.PRIVACY_NOTICE_URL, contact = env?.OPERATOR_CONTACT;
  if (typeof address === 'string' && address.length <= 500 && !/[\s\u0000-\u001f\u007f]/.test(address)) {
    try { const url = new URL(address); if (url.protocol === 'https:' && !url.username && !url.password) link = url.href; } catch { /* absent */ }
  }
  const named = typeof contact === 'string' && contact.length > 0 && contact.length <= 200 && !/[\u0000-\u001f\u007f]/.test(contact) ? contact.trim() : '';
  const access = readOnlyInstall(env) ? 'read Capy data only' : 'read and change Capy data';
  return 'Before you approve: this connector is run by its operator' + (named ? ' (' + html(named) + ')' : '') + ', not by Capy or by the app you are connecting. ' +
    'Starting this sign-in has already stored a pending request here (a pairing code and the app\'s sign-in details). It expires after ten minutes and is deleted at a later clean-up. ' +
    (profile ? (asked ? 'Approving the connection you asked for' : 'Approving') + ' lets that app ' + access + ' as <strong>' + html(profile.name) + '</strong>, in ' + reachOf(profile.projectIds) + '. '
      : env && choices(env).length > 1 ? 'Approving lets that app ' + access + ' as the connection the owner chooses, in the projects that connection can reach. '
      : 'Approving lets that app ' + access + ' with the operator\'s Capy API key, in every project that key can reach. ') +
    (link ? '<a href="' + html(link) + '" rel="noopener noreferrer">Read the operator\'s privacy notice</a> first.'
      : 'The operator has not published a privacy notice for this connector.');
}

// A connection profile as the owner's page shows it: its name and how far it reaches. Both take the profile as
// resolveProfile returns it.
const reachOf = projects => projects === '*' ? 'all projects available to this account' : projects.length + ' approved projects';
export const profileReach = profile => reachOf(profile.projectIds);
export const resolvedProfileLabel = profile => html(profile.name) + ' — ' + profileReach(profile);

// The sign-in asks which connection is wanted only where the operator configured several enabled profiles.
// A legacy or single-profile install shows no choice and stores none, exactly as before.
const choices = env => env.BRIDGE_IDENTITIES_JSON === undefined ? [] : allIdentityEnvironments(env);
// The one enabled configured profile every sign-in gets, so a notice can state its real reach; null otherwise.
export const soleProfile = env => { const profiles = choices(env); return profiles.length === 1 ? resolveProfile(env, identityId(profiles[0])) : null; };

// The privacy notice as a block of its own, its opening words set apart. The wording is privacyNotice's.
export const noticeBlock = text => '<div class="notice"><p>' + text.replace(/^Before you approve:/, '<strong>Before you approve:</strong>') + '</p></div>';
const APP_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude' };

// The page the person connecting waits on. It reloads itself every four seconds and carries on once the owner
// approves. Where the owner's page exists, a button takes the owner there with the code; only the browser that
// started this sign-in is shown its review straight away (approve.mjs), so the link is no shortcut for anyone else.
function waiting(request, env, id, code, requested, redirect) {
  const app = APP_NAMES[clientProfile([redirect], env)] ?? 'An app';
  const body = '<h1>Waiting for the bridge owner</h1><p class="lede"><strong>' + app + '</strong> is asking to connect to Capy through this bridge' +
    (requested ? '. You asked to connect as <strong>' + html(requested.name) + '</strong>. The owner of this bridge sees this choice and decides which connection this sign-in gets.'
      : '. The owner of this bridge has to approve it first.') + '</p>' +
    noticeBlock(privacyNotice(env, requested ?? soleProfile(env), Boolean(requested))) +
    '<div class="codebox"><span class="label">Pairing code</span><span class="code">' + code.slice(0, 4) + '<i>-</i>' + code.slice(4) + '</span>' +
    '<span class="status"><span class="dot"></span>Listening for approval. This page continues by itself.</span></div>' +
    (env.ACCESS_AUD ? '<div class="actions"><a class="btn" href="/approve?code=' + code + '">I’m the owner, review and approve' + ICONS.arrow + '</a></div>' +
      '<p class="hint">To approve from another device, the owner opens ' + html(issuer(request)) + '/approve there and enters this code. ' +
      'The code stops working after ten minutes.</p>'
      : '<p class="hint">Give this code to the owner of this bridge. It stops working after ten minutes.</p>');
  return layout({ title: 'Waiting for the bridge owner', body, state: 'live', refresh: '/authorize/continue?request=' + id, host: new URL(request.url).host });
}

const SIGN_IN_COOKIE = /(?:^|;\s*)__Host-bridge_signin=([A-Za-z0-9_-]{20,100})/;
// The hash of the sign-in cookie this request carries, as stored with the sign-in it started.
export const signInBrowserHash = request => sha256hex(SIGN_IN_COOKIE.exec(request.headers.get('Cookie') ?? '')?.[1] ?? '');

export async function authorize(request, env, now = Date.now()) {
  const q = new URL(request.url).searchParams;
  const client = await env.DB.prepare('SELECT redirect_uris FROM oauth_clients WHERE id = ?').bind(q.get('client_id') ?? '').first();
  const redirect = q.get('redirect_uri') ?? '';
  // A request with an unknown client or redirect address is never redirected anywhere. The address is checked
  // against the setting again, so a client registered before its app was switched off cannot start a sign-in.
  if (!client || !signInAdmitted(client.redirect_uris, redirect, env)) return page('Sign-in request not recognised', ['This sign-in request did not come from a registered app.'], null, 200, { state: 'flat' });
  const fail = error => redirectTo(redirect + '?' + new URLSearchParams({ error, iss: issuer(request), ...(q.get('state') ? { state: q.get('state') } : {}) }));
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type');
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? '')) return fail('invalid_request');
  if (q.get('resource') && ![resource(request), issuer(request), issuer(request) + '/'].includes(q.get('resource'))) return fail('invalid_target');
  if ((q.get('state') ?? '').length > 2048) return fail('invalid_request');
  const profiles = choices(env);
  let requested = null;
  // With several profiles a client may name the one it wants. That is only a request, stored with the sign-in and
  // preselected for the owner, who chooses the connection; a name that fits no enabled profile is not stored.
  if (profiles.length > 1) {
    const asked = q.getAll('profile');
    const chosen = asked.length === 1 && profiles.find(profile => identityId(profile) === asked[0]);
    requested = (chosen && resolveProfile(env, asked[0])) || null;
  }
  const id = (readOnlyInstall(env) ? 'read_' : '') + randomToken(18), browser = randomToken(32);
  const code = [...crypto.getRandomValues(new Uint8Array(8))].map(b => PAIRING[b % 32]).join('');
  const browserHash = await sha256hex(browser);
  // An approved, unexpired request never makes room for another request. The insert checks the cap
  // within the same transaction and rechecks the client, which may have been unused at the first read.
  const [, , admitted] = await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM oauth_requests WHERE id = (SELECT id FROM oauth_requests WHERE approved = 0 ORDER BY created_at, rowid LIMIT 1) ' +
      'AND (SELECT count(*) FROM oauth_requests) >= ? AND EXISTS (SELECT 1 FROM oauth_clients WHERE id = ?)').bind(MAX_PENDING, q.get('client_id')),
    env.DB.prepare('INSERT INTO oauth_requests (id, browser_hash, pairing_code, client_id, redirect_uri, state, code_challenge, created_at, expires_at, requested_identity_id) ' +
      'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM oauth_requests) < ? AND EXISTS (SELECT 1 FROM oauth_clients WHERE id = ?)')
      .bind(id, browserHash, code, q.get('client_id'), redirect, q.get('state'), q.get('code_challenge'), now, now + REQUEST_MS, requested?.id ?? null,
        MAX_PENDING, q.get('client_id')),
  ]);
  if (!admitted.meta.changes) return fail('temporarily_unavailable');
  const response = waiting(request, env, id, code, requested, redirect);
  // The cookie ties the approval to the browser that started it; the pairing code alone redeems nothing. The __Host-
  // prefix keeps it to this exact host, so a sibling subdomain cannot set or shadow it.
  response.headers.append('Set-Cookie', '__Host-bridge_signin=' + browser + '; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax');
  return response;
}

export async function continueAuthorization(request, env, now) {
  const clock = () => now ?? Date.now();
  const id = new URL(request.url).searchParams.get('request') ?? '';
  const browserHash = await signInBrowserHash(request);
  const row = await env.DB.prepare('SELECT r.*, gi.identity_id, c.redirect_uris FROM oauth_requests r LEFT JOIN oauth_grant_identities gi ON gi.grant_id = r.id ' +
    'LEFT JOIN oauth_clients c ON c.id = r.client_id WHERE r.id = ? AND r.browser_hash = ? AND r.expires_at > ?').bind(id, browserHash, clock()).first();
  if (!row || row.expires_at <= clock()) return page('Sign-in expired', ['Start the connection again from the app you were connecting.'], null, 200, { state: 'flat' });
  // The setting is checked again here and at the token endpoint: a client app or address removed after a
  // sign-in started gets no code and no token, whatever was approved in the meantime.
  if (!signInAdmitted(row.redirect_uris, row.redirect_uri, env)) return page('Sign-in request not recognised', ['This sign-in request did not come from a registered app.'], null, 200, { state: 'flat' });
  if (row.code_hash) return page('Sign-in already completed', ['You can close this page.'], null, 200, { state: 'steady' });
  if (!row.approved) return waiting(request, env, id, row.pairing_code, row.requested_identity_id ? resolveProfile(env, row.requested_identity_id) : null, row.redirect_uri);
  const code = randomToken(32);
  const codeHash = await sha256hex(code);
  if (!resolveProfile(env, row.identity_id)) return page('Connection profile unavailable', ['The bridge owner must enable this approved connection profile before sign-in can continue.'], null, 200, { state: 'flat' });
  const at = clock();
  // Only one caller can turn an approval into a code.
  const claimed = await env.DB.prepare('UPDATE oauth_requests SET code_hash = ?, expires_at = ? WHERE id = ? AND approved = 1 AND code_hash IS NULL AND expires_at > ? ' +
    'AND EXISTS (SELECT 1 FROM oauth_grant_identities gi WHERE gi.grant_id = oauth_requests.id AND gi.identity_id = ?)')
    .bind(codeHash, at + CODE_MS, id, at, row.identity_id).run();
  if (!claimed.meta.changes) return page('Sign-in already completed', ['You can close this page.'], null, 200, { state: 'steady' });
  return redirectTo(row.redirect_uri + '?' + new URLSearchParams({ code, iss: issuer(request), ...(row.state ? { state: row.state } : {}) }));
}

const TOKEN_COLUMNS = 'INSERT INTO oauth_tokens (hash, kind, client_id, grant_id, created_at, expires_at) ';

// Each exchange is one D1 transaction. A failed transaction leaves the previous credential usable.
// The batch's row count says whether it won, so no post-commit read is required to answer. Refreshes also
// retain the spent token's hash until its original expiry. A same-client replay revokes that grant's
// descendants, including when a concurrent exchange loses after another exchange has already committed.
export async function token(request, env, now) {
  const clock = () => now ?? Date.now();
  const text = await boundedText(request, MAX_BODY);
  if (text === null) return oauthError('invalid_request', 413);
  const form = new URLSearchParams(text), clientId = form.get('client_id') ?? '';
  // Tokens are minted only for a request that names a live credential.
  const mint = async () => {
    const access = randomToken(32), refresh = randomToken(32);
    return { accessHash: await sha256hex(access), refreshHash: await sha256hex(refresh),
      tokens: json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: 'wake' }, 200, { Pragma: 'no-cache' }) };
  };
  // No sweep here: this endpoint is public, so a write on every call would let anyone add database load. Every token
  // query checks expires_at against the current time, so an expired row is never honoured, and the scheduled run
  // (tick with expireOAuth) and /register delete expired rows.

  if (form.get('grant_type') === 'authorization_code') {
    const codeHash = await sha256hex(form.get('code') ?? ''), verifier = form.get('code_verifier') ?? '';
    const row = await env.DB.prepare('SELECT r.*, gi.identity_id, c.redirect_uris FROM oauth_requests r LEFT JOIN oauth_grant_identities gi ON gi.grant_id = r.id ' +
      'LEFT JOIN oauth_clients c ON c.id = r.client_id WHERE r.code_hash = ?').bind(codeHash).first();
    const valid = row && row.approved === 1 && row.expires_at > clock() && row.client_id === clientId && row.redirect_uri === form.get('redirect_uri') &&
      /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && b64url(await sha256(verifier)) === row.code_challenge && resolveProfile(env, row.identity_id) &&
      signInAdmitted(row.redirect_uris, row.redirect_uri, env);
    const spend = env.DB.prepare('DELETE FROM oauth_requests WHERE code_hash = ?').bind(codeHash);
    // A code presented with the wrong details is spent as well, so it cannot be tried again. An unknown code has nothing to spend.
    if (!valid) { if (row) await spend.run(); return oauthError('invalid_grant'); }
    const { accessHash, refreshHash, tokens } = await mint();
    const fromCode = TOKEN_COLUMNS + 'SELECT ?, ?, client_id, id, ?, ? FROM oauth_requests WHERE code_hash = ? AND approved = 1 AND expires_at > ? ' +
      'AND EXISTS (SELECT 1 FROM oauth_grant_identities gi WHERE gi.grant_id = oauth_requests.id AND gi.identity_id = ?)';
    const at = clock();
    const [written] = await env.DB.batch([
      env.DB.prepare(fromCode).bind(accessHash, 'access', at, at + ACCESS_MS, codeHash, at, row.identity_id),
      env.DB.prepare(fromCode).bind(refreshHash, 'refresh', at, at + REFRESH_MS, codeHash, at, row.identity_id),
      env.DB.prepare('INSERT INTO oauth_client_use (client_id, used_at) SELECT client_id, ? FROM oauth_tokens WHERE hash = ? ' +
        'ON CONFLICT(client_id) DO UPDATE SET used_at = excluded.used_at').bind(at, refreshHash),
      spend,
    ]);
    return written.meta.changes === 1 ? tokens : oauthError('invalid_grant');
  }

  if (form.get('grant_type') === 'refresh_token') {
    const oldHash = await sha256hex(form.get('refresh_token') ?? '');
    // A client whose app or address is not admitted right now gets no new tokens. Its refresh token is left
    // as it is, neither spent nor revoked: switching a client off is a pause, and revoking a grant is separate.
    // One read finds the client, the live refresh token and any spent marker. A token is spent and marked in one
    // transaction, so a credential that is in neither place was never issued to this client and needs no write batch.
    const at = clock();
    const registered = await env.DB.prepare("SELECT c.redirect_uris, t.hash AS live, gi.identity_id, " +
      'EXISTS (SELECT 1 FROM oauth_spent_refresh s WHERE s.hash = ? AND s.client_id = c.id) AS spent FROM oauth_clients c ' +
      "LEFT JOIN oauth_tokens t ON t.hash = ? AND t.kind = 'refresh' AND t.client_id = c.id AND t.expires_at > ? " +
      'LEFT JOIN oauth_grant_identities gi ON gi.grant_id = t.grant_id WHERE c.id = ?').bind(oldHash, oldHash, at, clientId).first();
    let admitted = null;
    try { admitted = registered && clientProfile(JSON.parse(registered.redirect_uris), env); } catch { admitted = null; }
    if (!admitted || (!registered.live && !registered.spent)) return oauthError('invalid_grant');
    const identity = registered.identity_id && resolveProfile(env, registered.identity_id) ? registered.identity_id : '';
    const { accessHash, refreshHash, tokens } = await mint();
    const liveRefresh = "hash = ? AND kind = 'refresh' AND client_id = ? AND expires_at > ? " +
      'AND EXISTS (SELECT 1 FROM oauth_grant_identities gi WHERE gi.grant_id = oauth_tokens.grant_id AND gi.identity_id = ?)';
    const fromRefresh = TOKEN_COLUMNS + 'SELECT ?, ?, client_id, grant_id, ?, ? FROM oauth_tokens WHERE ' + liveRefresh;
    const won = 'EXISTS (SELECT 1 FROM oauth_tokens WHERE hash = ?)';
    const [, , written] = await env.DB.batch([
      env.DB.prepare('DELETE FROM oauth_spent_refresh WHERE expires_at <= ?').bind(at),
      // This check belongs inside the transaction: a separate preflight misses a replay that lost a race.
      // Wrong-client, random, and expired credentials match no marker and cannot revoke another family.
      env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id IN (SELECT grant_id FROM oauth_spent_refresh WHERE hash = ? AND client_id = ? AND expires_at > ?)')
        .bind(oldHash, clientId, at),
      env.DB.prepare(fromRefresh).bind(accessHash, 'access', at, at + ACCESS_MS, oldHash, clientId, at, identity),
      env.DB.prepare(fromRefresh).bind(refreshHash, 'refresh', at, at + REFRESH_MS, oldHash, clientId, at, identity),
      env.DB.prepare('INSERT INTO oauth_spent_refresh (hash, client_id, grant_id, expires_at) ' +
        'SELECT hash, client_id, grant_id, expires_at FROM oauth_tokens WHERE ' + liveRefresh + ' AND ' + won)
        .bind(oldHash, clientId, at, identity, accessHash),
      // Only the winner retires previous access tokens; an actual replay revoked the entire family above.
      env.DB.prepare("DELETE FROM oauth_tokens WHERE grant_id = (SELECT grant_id FROM oauth_tokens WHERE hash = ?) AND kind = 'access' AND hash != ?")
        .bind(accessHash, accessHash),
      env.DB.prepare('DELETE FROM oauth_tokens WHERE hash = ? AND ' + won).bind(oldHash, accessHash),
    ]);
    return written.meta.changes === 1 ? tokens : oauthError('invalid_grant');
  }
  return oauthError('unsupported_grant_type');
}

// Check the bearer before accepting a body, then recheck the same access row after it
// arrives. A live refresh token alone cannot authorize a tool call.
export async function grantOf(request, env, now) {
  const clock = () => now ?? Date.now();
  const bearer = /^Bearer ([A-Za-z0-9_-]{20,200})$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!bearer) return null;
  const hash = await sha256hex(bearer);
  const lookup = () => env.DB.prepare(`SELECT t.grant_id, t.client_id, gi.identity_id, t.expires_at, c.redirect_uris
    FROM oauth_tokens t JOIN oauth_clients c ON c.id = t.client_id
    JOIN oauth_grant_identities gi ON gi.grant_id = t.grant_id
    WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ?`).bind(hash, clock()).first();
  const row = await lookup();
  if (!row || !(row.expires_at > clock()) || typeof row.grant_id !== 'string' || !row.grant_id.length || row.grant_id.length > 200) return null;
  const identity = environmentForGrantIdentity(env, row.identity_id);
  if (!identity) return null;
  let uris;
  try { uris = JSON.parse(row.redirect_uris); } catch { return null; }
  const client = clientProfile(uris, env);
  if (!client) return null;
  const recheck = async () => {
    const live = await lookup();
    return live?.grant_id === row.grant_id && live.client_id === row.client_id && live.identity_id === row.identity_id &&
      live.redirect_uris === row.redirect_uris && Math.min(row.expires_at, live.expires_at) > clock() &&
      identityEnabled(identity) && clientProfile(uris, env) === client;
  };
  return { grant: row.grant_id, identity, client, recheck };
}

export const unauthorized = request => json({ error: 'unauthorized' }, 401,
  { 'WWW-Authenticate': 'Bearer resource_metadata="' + issuer(request) + '/.well-known/oauth-protected-resource", scope="wake"' });
