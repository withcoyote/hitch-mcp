// The owner's approval page. It is meant to sit behind Cloudflare Access, and it checks the Access token itself:
// a request is the owner's only if it carries a token signed by the account's Access keys, issued for this
// application, unexpired, and for the owner's email. Without the three Access bindings it refuses everyone.
import { boundedText, unb64 } from './crypto.mjs';
import { clientProfile, page, privacyNotice, profileLabel, resolvedProfileLabel, signInAdmitted, soleProfile } from './oauth.mjs';
import { allIdentityEnvironments, approveIdentity, identityId, resolveProfile } from './identities.mjs';
import { escapeHtml } from './html.mjs';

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

async function ownerExpiry(request, env, now) {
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
// With several profiles the owner may leave the choice to the one the sign-in asked for; the next page shows
// which that is before anything is approved. A sign-in that asked for none still needs the owner's choice.
const profileSelect = (profiles, selected = '') => '<select name="identity_id">' +
  (selected ? '' : '<option value="" selected>Use the connection the sign-in asked for</option>') +
  profiles.map(profile => '<option value="' + escape(identityId(profile)) + '"' + (identityId(profile) === selected ? ' selected' : '') + '>' +
    profileLabel(profile) + '</option>').join('') + '</select>';
function approvalForm(env) {
  const profiles = allIdentityEnvironments(env);
  if (!profiles.length) return '<p>No connection profiles are currently configured and enabled.</p>';
  const choice = profiles.length === 1
    ? 'Connection profile <strong>' + profileLabel(profiles[0]) + '</strong>' + hidden('identity_id', identityId(profiles[0]))
    : '<label>Connection profile ' + profileSelect(profiles) + '</label>';
  return '<form method="post" action="/approve"><label>Pairing code <input name="code" autocomplete="off" autofocus required></label> ' +
    choice + ' <button>Review the sign-in</button></form>';
}
// A page with the form on it. Under the no-referrer policy the other pages carry, a browser posts a form with
// the word null as its Origin, and the check below would refuse the page's own form. same-origin makes the
// browser name this site when the form goes back to it, and still tells no other site anything.
// after: lines shown below the approval form, such as the owner's list of connections.
function form(env, title, lines, status = 200, after = []) {
  const response = page(title, [...lines, privacyNotice(env, soleProfile(env)), approvalForm(env), ...after], null, status);
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}
const refused = () => page('Not available', ['This page is only for the owner of this bridge, signed in through Cloudflare Access.'], null, 403);

const CLIENT_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', other: 'an app listed in OAUTH_REDIRECT_URIS' };
// The app behind a sign-in or a connection, decided as everywhere else: from the redirect addresses its client
// registered, under the current settings. null when the settings no longer admit it.
const appKind = (env, uris) => { try { return clientProfile(JSON.parse(uris), env); } catch { return null; } };
const pending = (env, code, now) => env.DB.prepare('SELECT r.id, r.client_id, r.redirect_uri, r.created_at, r.requested_identity_id, c.redirect_uris FROM oauth_requests r ' +
  'LEFT JOIN oauth_clients c ON c.id = r.client_id WHERE r.pairing_code = ? AND r.approved = 0 AND r.code_hash IS NULL AND r.expires_at > ?').bind(code, now).first();
// The same test the sign-in itself must pass: the app's registration and this request's address are both still allowed.
const admitted = (env, row) => signInAdmitted(row.redirect_uris, row.redirect_uri, env);

// The pairing code alone tells the owner nothing about who started the sign-in, and anyone can start one.
// So the first post only shows the stored request; nothing is approved until the owner confirms that request.
// fromRequest: the owner left the choice empty, so the profile shown is the one the sign-in itself asked for.
async function review(env, row, code, id, profile, now, fromRequest) {
  const profiles = allIdentityEnvironments(env);
  const others = (await env.DB.prepare('SELECT count(*) AS n FROM oauth_requests WHERE approved = 0 AND code_hash IS NULL AND expires_at > ? AND id != ?')
    .bind(now, row.id).first())?.n ?? 0;
  const app = CLIENT_NAMES[clientProfile([row.redirect_uri], env)];
  const connector = /^https:\/\/chatgpt\.com\/connector\/oauth\/([A-Za-z0-9_-]+)$/.exec(row.redirect_uri)?.[1];
  const minutes = Math.max(0, Math.floor((now - row.created_at) / 60_000));
  const response = page('Check this sign-in before you approve it', [
    '<strong>Warning:</strong> if someone else sent you this code or asked you to approve it, do not approve it. That is how a stranger ' +
      'gets a connection that uses your Capy account. Approve only a sign-in you started yourself, from an app and address you recognise.',
    'Pairing code: <strong>' + escape(code.slice(0, 4) + '-' + code.slice(4)) + '</strong>',
    'Client app: <strong>' + escape(app) + '</strong>',
    'Callback address the approval is sent to: <strong>' + escape(row.redirect_uri) + '</strong>' +
      (connector ? '<br>ChatGPT connector id: <strong>' + escape(connector) + '</strong>. Check that it is the connector you created.' : ''),
    'Client id: <strong>' + escape(row.client_id) + '</strong>',
    'Sign-in started: <strong>' + escape(new Date(row.created_at).toISOString()) + '</strong> (' + (minutes ? minutes + ' min ago' : 'less than a minute ago') + ')',
    ...(row.requested_identity_id ? ['Requested connection: <strong>' + escape(resolveProfile(env, row.requested_identity_id)?.name ?? 'a profile that is no longer available') + '</strong>'] : []),
    'Connection profile: <strong>' + resolvedProfileLabel(profile) + '</strong>',
    // The requesting browser is not trusted. A profile it picked must not pass as the owner's own choice.
    ...(fromRequest ? ['This connection profile was chosen by the sign-in, not by you. Check that it is the one you mean to give this app before you approve it.'] : []),
    ...(row.requested_identity_id && row.requested_identity_id !== id ? ['<strong>Warning:</strong> this is not the connection the sign-in asked for. ' +
      'Approving gives this sign-in <strong>' + escape(profile.name) + '</strong>. Approve it only if you mean to.'] : []),
    others ? '<strong>' + others + ' other sign-in' + (others === 1 ? ' is' : 's are') + ' also waiting.</strong> If you started only one, someone else started the others.'
      : 'No other sign-in is waiting.',
    privacyNotice(env, profiles.length > 1 ? profile : soleProfile(env)),
    '<form method="post" action="/approve">' + hidden('code', code) + hidden('identity_id', id) + hidden('confirm', row.id) +
      '<button>Approve this sign-in</button></form> <a href="/approve">Cancel</a>',
    // Changing the profile shows this page again for the new one; it never approves by itself.
    ...(profiles.length > 1 ? ['<form method="post" action="/approve">' + hidden('code', code) +
      '<label>Choose a different connection ' + profileSelect(profiles, id) + '</label> <button>Review with this connection</button></form>'] : []),
  ]);
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}

// The owner's list of connections: one line per grant that still holds an unexpired token. A grant id is not a
// credential (its tokens are), but it is still never shown: it travels only as a hidden value of the page's own forms.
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
async function connectionLines(env, now) {
  const rows = (await liveGrants(env, now)).results ?? [];
  if (!rows.length) return ['<strong>Current connections</strong>', 'No app is connected through this bridge right now.'];
  return ['<strong>Current connections</strong>',
    'Each line is a connection you approved that can still use this bridge. Revoking one shows it to you again first.',
    ...rows.slice(0, MAX_LISTED).map(row => { const shown = described(env, row);
      return '<strong>' + shown.profile + '</strong> through <strong>' + shown.app + '</strong>, approved ' + shown.approved +
        '. Its current sign-in lasts until ' + shown.until + ' unless the app renews it.' +
        '<form method="post" action="/approve">' + hidden('revoke', row.grant_id) + '<button>Review and revoke</button></form>'; }),
    ...(rows.length > MAX_LISTED ? ['More connections exist than this page lists. The ones approved longest ago are not shown.'] : [])];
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
    const response = form(env, 'That connection is not live', ['It may have been revoked already, or its sign-in expired. Nothing was revoked.'], 200,
      await connectionLines(env, clock()));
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
    const response = page('Revoke this connection?', [
      'Revoking ends this connection now. The app loses its sign-in at once and cannot renew it. To use this bridge again it has to sign in again, and you have to approve that sign-in.',
      'Connection profile: <strong>' + shown.profile + '</strong>',
      'Client app: <strong>' + shown.app + '</strong>',
      'Approved: <strong>' + shown.approved + '</strong>',
      'Current sign-in lasts until: <strong>' + shown.until + '</strong>, unless the app renews it',
      '<form method="post" action="/approve">' + hidden('revoke', grant) + hidden('identity_id', row.identity_id) + hidden('confirm', grant) +
        '<button>Revoke this connection</button></form> <a href="/approve">Cancel</a>',
    ]);
    response.headers.set('Referrer-Policy', 'same-origin');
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
  return page('Connection revoked', ['<strong>' + shown.name + '</strong> through <strong>' + shown.app + '</strong> is no longer connected. ' +
    'The app has to sign in again, with your approval, to use this bridge.', '<a href="/approve">Back to the owner page</a>']);
}

export async function approve(request, env, now) {
  const clock = () => now ?? Date.now();
  const ownerUntil = await ownerExpiry(request, env, now);
  if (ownerUntil === null) return refused();
  if (request.method === 'GET') {
    const response = form(env, 'Approve a connection', ['Enter the pairing code shown in the app and check which Capy account this connection may use. The next page shows the app and address behind the code before anything is approved. Approve only a connection you started yourself.'],
      200, await connectionLines(env, clock()));
    return ownerUntil > clock() ? response : refused();
  }
  // A form posted from another site would carry the owner's login with it, so only this page's own form counts.
  if (request.headers.get('Origin') !== new URL(request.url).origin) { console.log(JSON.stringify({ event: 'approval', refused: 'origin' })); return refused(); }
  const body = await boundedText(request, 2048);
  if (ownerUntil <= clock()) return refused();
  if (body === null) return form(env, 'Approval request too large', ['Enter the pairing code and check the connection profile.'], 413);
  const fields = new URLSearchParams(body);
  if (fields.has('revoke')) return revocation(request, env, now, fields, ownerUntil);
  const code = (fields.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Only the protected owner form selects a profile. Existing single-profile operator workflows
  // can omit it. With several profiles, an empty choice means the profile the sign-in asked for, which the
  // review page shows; a sign-in that asked for none still needs an explicit owner selection.
  const chosen = fields.getAll('identity_id').length <= 1 ? fields.get('identity_id') ?? (env.BRIDGE_IDENTITIES_JSON === undefined ? 'legacy' : '') : null;
  const unavailable = () => form(env, 'Connection profile unavailable', ['Choose a configured, enabled connection profile.'], 400);
  if (chosen === null || (chosen && !resolveProfile(env, chosen))) return unavailable();
  const missing = () => form(env, 'No connection is waiting with that code', ['Check the code in the app window. A code stops working after ten minutes.']);
  // The waiting request comes first: an empty choice means the profile that request asked for, so a mistyped or
  // expired code must say so rather than report a profile problem.
  const row = code.length === 8 && await pending(env, code, clock());
  if (ownerUntil <= clock()) return refused();
  if (!row) return missing();
  const id = chosen || (row.requested_identity_id ?? '');
  const profile = resolveProfile(env, id);
  if (!profile && !chosen && row.requested_identity_id) return form(env, 'Connection profile unavailable',
    ['The connection this sign-in asked for is not available now. Choose a configured, enabled connection profile.'], 400);
  if (!profile) return unavailable();
  // Recheck the owner after the body and pending-request lookup, immediately before approval.
  const confirming = fields.getAll('confirm').length === 1 && fields.get('confirm') === row.id;
  if (confirming && !await isOwner(request, env, now)) return refused();
  if (!admitted(env, row)) return form(env, 'This bridge no longer admits that app', ['The app or address behind this code is not in this bridge\'s settings any more, so the sign-in cannot be approved. Nothing was approved.'], 409);
  // A confirmation counts only for the very request the owner was shown.
  if (!confirming) {
    const response = await review(env, row, code, id, profile, clock(), !chosen);
    return ownerUntil > clock() ? response : refused();
  }
  const approved = await approveIdentity(env, code, id, clock(), row.id, ownerUntil);
  // A fixed shape: the outcome, the profile approved and the kind of app. Never a code, request, address or email.
  console.log(JSON.stringify({ event: 'approval', approved, identity: id, client: appKind(env, row.redirect_uris) }));
  return approved ? page('Approved', ['This connection uses ' + escape(profile.name) + '. The app window continues by itself within a few seconds.']) : missing();
}
