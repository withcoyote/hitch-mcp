// The owner's logs page: per-profile health, writes waiting for a decision, and the gateway's own log with filters.
import { ownerExpiry } from './approve.mjs';
import { boundedText } from './crypto.mjs';
import { allIdentityEnvironments, identityId, profileKeyStatus, resolveProfile } from './identities.mjs';
import { health } from './events.mjs';
import { escapeHtml as escape } from './html.mjs';
import { layout } from './layout.mjs';
import { ACTIVITY_LOG, activityLogEnabled, LOG_KINDS, setActivityLogEnabled } from './gateway-log.mjs';

const PAGE = 50, HOUR = 3_600_000, STUCK_MS = 2 * 60_000, LISTED_WRITES = 50;
const RANGES = { '1h': ['Last hour', HOUR], '24h': ['Last 24 hours', 24 * HOUR], '7d': ['Last 7 days', 7 * 24 * HOUR], '14d': ['Last 14 days', 14 * 24 * HOUR] };
const KIND_NAMES = { wake: 'Wake', scan: 'Scan', capy: 'Capy API', signin: 'Sign-in', write: 'Write', health: 'Health', activity: 'Activity' };
const SUCCESSES = Object.values(ACTIVITY_LOG.actions);
const STATUSES = [...new Set([...Object.values(LOG_KINDS).flat(), ...SUCCESSES, ...ACTIVITY_LOG.failures])];
const GOOD = new Set(['delivered', 'ok', 'approved', 'resolved', 'recovered', ...SUCCESSES]);
const BAD = new Set(['failed', 'refused', 'error', 'degraded', 'dropped', 'stalled']);
const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;

const when = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') : 'unknown time';
const tag = status => '<span class="tag ' + (GOOD.has(status) ? 't-good' : BAD.has(status) ? 't-bad' : 't-wait') + '">' + escape(status) + '</span>';
const profileName = (env, id) => id ? resolveProfile(env, id)?.name ?? id : 'no profile';

function filtersOf(url) {
  const get = name => url.searchParams.get(name) ?? '';
  const kind = Object.hasOwn(KIND_NAMES, get('kind')) ? get('kind') : '';
  const status = STATUSES.includes(get('status')) ? get('status') : '';
  const profile = LABEL.test(get('profile')) ? get('profile') : '';
  const range = Object.hasOwn(RANGES, get('range')) ? get('range') : '14d';
  const before = /^[1-9][0-9]{0,15}$/.test(get('before')) ? Number(get('before')) : null;
  return { kind, status, profile, range, before };
}
function query(filters, before = null) {
  const fields = new URLSearchParams();
  for (const name of ['profile', 'kind', 'status']) if (filters[name]) fields.set(name, filters[name]);
  if (filters.range !== '14d') fields.set('range', filters.range);
  if (before) fields.set('before', String(before));
  const text = fields.toString();
  return '/owner/logs' + (text ? '?' + text : '');
}

function scanSummary(scan, problems) {
  if (!scan) return 'No scan yet';
  const { result, pages, checked, woke, backlog, progressed } = scan;
  const left = (backlog?.issues ?? 0) + (backlog?.threads ?? 0);
  const label = !['ok', 'scan_incomplete', 'scan_out_of_time'].includes(result) ? 'Error: ' + result
    : problems.includes('watch_unreadable') ? 'Error'
    : problems.includes('scan_stalled') || problems.includes('schedule_stopped') || scan.blocked || progressed === false || scan.stop === 'cursor_cycle' ? 'Stalled'
    : result === 'ok' && !left ? 'Caught up' : progressed || left ? 'Catching up' : 'Incomplete';
  return escape([label, (checked ?? 0) + ' checked', (woke ?? 0) + ' woke', pages && pages + ' pages', left && left + ' pending'].filter(Boolean).join(' · '));
}

async function profileRows(env, now) {
  return Promise.all(allIdentityEnvironments(env).map(async identity => {
    const id = identityId(identity);
    let state = {}, waiting = 0, checked = { status: 'unavailable', problems: [] };
    try {
      const [values, [count]] = (await env.DB.batch([
        env.DB.prepare("SELECT key, value FROM state WHERE identity_id = ? AND key IN ('last_tick', 'last_scan', 'capy_pause_until', 'feedback_pause_until')").bind(id),
        env.DB.prepare("SELECT count(*) AS n FROM deliveries WHERE identity_id = ? AND state IN ('pending', 'sending')").bind(id),
      ])).map(result => result.results);
      state = Object.fromEntries(values.map(row => [row.key, row.value]));
      waiting = count?.n ?? 0;
      checked = await health(identity, now);
    } catch { /* shown as unavailable */ }
    let scan = null;
    try { scan = JSON.parse(state.last_scan ?? 'null'); } catch { /* unreadable */ }
    const pause = Math.max(Number(state.capy_pause_until) || 0, Number(state.feedback_pause_until) || 0);
    const facts = [
      'Last run ' + (state.last_tick ? escape(state.last_tick.slice(0, 19).replace('T', ' ')) : 'never'),
      scanSummary(scan, checked.problems),
      waiting + (waiting === 1 ? ' wake waiting' : ' wakes waiting'),
      ...(pause > now ? ['Capy calls paused until ' + when(pause)] : []),
    ];
    const status = checked.status === 'ok' ? 'ok' : checked.status === 'degraded' ? 'degraded' : 'unavailable';
    const html = '<li><div class="row"><span class="name">' + escape(profileName(env, id)) + '</span>' + tag(status) + '</div>' +
      (checked.problems.length ? '<span class="sub">Problems: ' + checked.problems.map(escape).join(', ') + '</span>' : '') +
      '<span class="sub">' + facts.join(' · ') + '</span></li>';
    return { html, attention: status !== 'ok' || scan?.blocked || scan?.stop === 'error' || scan?.stop === 'cursor_cycle' };
  }));
}

// Writes whose answer was lost (uncertain), and writes sent more than two minutes ago with no answer recorded (stuck).
async function writeRows(env, now) {
  const open = "state = 'uncertain' OR (state = 'dispatched' AND COALESCE(dispatched_at, created_at) <= ?)";
  try {
    return (await env.DB.prepare(`SELECT 'Write' AS kind, state, resource_kind, resource_id AS ref, identity_id, operation, COALESCE(dispatched_at, created_at) AS started
      FROM ownership_operations WHERE ${open} UNION ALL
      SELECT 'Create', state, resource_kind, project_id, identity_id, operation, COALESCE(dispatched_at, created_at) FROM ownership_creations WHERE ${open}
      ORDER BY started LIMIT ?`).bind(now - STUCK_MS, now - STUCK_MS, LISTED_WRITES + 1).all()).results;
  } catch { return []; }
}

async function logRows(env, filters, now) {
  const where = ['at > ?'], values = [now - RANGES[filters.range][1]];
  if (filters.kind) { where.push('kind = ?'); values.push(filters.kind); }
  if (filters.status) { where.push('status = ?'); values.push(filters.status); }
  if (filters.profile) { where.push('identity_id = ?'); values.push(filters.profile); }
  if (filters.before) { where.push('id < ?'); values.push(filters.before); }
  try {
    return (await env.DB.prepare('SELECT id, at, kind, status, identity_id, reason, detail FROM gateway_log WHERE ' + where.join(' AND ') +
      ' ORDER BY id DESC LIMIT ?').bind(...values, PAGE + 1).all()).results;
  } catch { return null; }
}

const select = (name, label, current, options) => '<label>' + label + '<select name="' + name + '">' +
  options.map(([value, text]) => '<option value="' + escape(value) + '"' + (value === current ? ' selected' : '') + '>' + escape(text) + '</option>').join('') + '</select></label>';

async function saveLogging(request, env, until) {
  const error = (status, text) => layout({ title: 'Write logging', status, state: 'flat',
    body: '<h1>Write logging</h1><p>' + text + '</p><a href="/owner/logs">Back to logs</a>' });
  if (request.headers.get('Origin') !== new URL(request.url).origin) return error(403, 'Use the form on this bridge.');
  const body = await boundedText(request, 2048);
  if (Date.now() >= until) return error(403, 'Sign in again.');
  if (body === null) return error(413, 'Request too large.');
  const fields = new URLSearchParams(body), value = fields.get('activity_log');
  if (fields.size !== 1 || !['on', 'off'].includes(value)) return error(400, 'Choose On or Off.');
  try { await setActivityLogEnabled(env, value === 'on'); }
  catch { return error(503, 'Could not save the setting. Try again.'); }
  return new Response(null, { status: 303, headers: { Location: '/owner/logs', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' } });
}

function loggingForm(on) {
  return '<form class="logging" method="post" action="/owner/logs" aria-label="Write logging"><strong>Write logging</strong>' +
    ['on', 'off'].map(value => '<label><input type="radio" name="activity_log" value="' + value + '"' +
      (on === (value === 'on') ? ' checked' : '') + '>' + (value === 'on' ? 'On' : 'Off') + '</label>').join('') +
    '<button class="btn-sm">Save</button></form><p class="hint">Log successful thread sends and issue comments without their text. Off keeps failures, scans, wakes and history.</p>';
}

export async function ownerLogs(request, env, now = Date.now()) {
  const until = await ownerExpiry(request, env, now);
  if (until === null) return layout({ title: 'Owner only', state: 'flat', status: 403, body: '<h1>Owner only</h1><p class="lede">This page is only for the owner of this bridge, signed in through Cloudflare Access.</p>' +
    // Access adds this header to every request it lets through, so without it Access does not cover this address.
    (request.headers.has('Cf-Access-Jwt-Assertion') ? '' : '<p>No Access sign-in reached the bridge. Put /owner/logs under the same Access application as /approve (INSTALL.md, step 6).</p>') });
  if (request.method === 'POST') return saveLogging(request, env, until);
  const filters = filtersOf(new URL(request.url));
  const [profiles, writes, events, on] = await Promise.all([profileRows(env, now), writeRows(env, now), logRows(env, filters, now), activityLogEnabled(env)]);
  const keys = profileKeyStatus(env);
  const missing = keys.filter(key => !key.configured).map(key => '<li><div class="row"><span class="name">' + escape(key.name) +
    '</span>' + tag('missing key') + '</div><a href="/approve#key-setup">Open key setup</a></li>');
  const ids = new Set(keys.map(key => key.id));
  if (filters.profile) ids.add(filters.profile);
  const form = '<form method="get" action="/owner/logs" class="filters">' +
    select('profile', 'Profile', filters.profile, [['', 'All profiles'], ...[...ids].map(id => [id, profileName(env, id)])]) +
    select('kind', 'Kind', filters.kind, [['', 'All kinds'], ...Object.entries(KIND_NAMES)]) +
    select('status', 'Status', filters.status, [['', 'Any status'], ...STATUSES.map(status => [status, status])]) +
    select('range', 'Time', filters.range, Object.entries(RANGES).map(([key, [text]]) => [key, text])) +
    '<div class="actions flush"><button type="submit" class="btn-ghost btn-sm">Filter</button><a class="link" href="/owner/logs">Clear</a></div></form>';
  const shown = events?.slice(0, PAGE) ?? [];
  const list = events === null ? '<p>No log yet. Apply <code>migrations/0007-gateway-log.sql</code> to this database to start one.</p>'
    : !shown.length ? '<p>Nothing recorded' + (filters.kind || filters.status || filters.profile ? ' that matches these filters' : '') + ' in this time range.</p>'
    : '<ul class="list log">' + shown.map(row => '<li><div class="row"><span>' +
      (row.kind === 'activity' ? (row.reason === 'message_send' ? 'Thread message' : 'Issue comment') : escape(KIND_NAMES[row.kind] ?? row.kind)) + ' ' + tag(row.status) + '</span>' +
      '<time class="count" datetime="' + escape(new Date(row.at).toISOString()) + '">' + when(row.at) + '</time></div><span class="sub">' +
      [profileName(env, row.identity_id), row.kind === 'activity' ? null : row.reason,
        row.detail].filter(Boolean).map(escape).join(' · ') + '</span></li>').join('') + '</ul>';
  const more = events?.length > PAGE;
  const paging = filters.before || more ? '<div class="actions">' + (more ? '<a class="btn btn-ghost" href="' + escape(query(filters, shown.at(-1).id)) + '">Older</a>' : '') +
    (filters.before ? '<a class="link" href="' + escape(query(filters)) + '">Back to newest</a>' : '') + '</div>' : '';
  const writeList = !writes.length ? '<p>None. No write is uncertain or stuck.</p>'
    : '<ul class="list">' + writes.slice(0, LISTED_WRITES).map(row => '<li><div class="row"><span class="name">' + escape(row.kind) + ' ' + escape(row.operation ?? '') + '</span>' +
      tag(row.state === 'uncertain' ? 'uncertain' : 'stuck') + '</div><span class="sub">' + [profileName(env, row.identity_id), row.resource_kind + ' ' + row.ref, 'sent ' + when(row.started)]
        .filter(Boolean).map(escape).join(' · ') + '</span></li>').join('') + '</ul>' +
      (writes.length > LISTED_WRITES ? '<p class="hint">Showing the oldest ' + LISTED_WRITES + '.</p>' : '') +
      (env.OWNERSHIP_ENABLED === 'true' ? '<p class="hint">Decide on uncertain writes on <a href="/owner-recovery">Owner recovery</a>.</p>' : '');
  const response = layout({ title: 'Logs', owner: true, ownerLinks: env.OWNERSHIP_ENABLED === 'true' ? 'recovery' : true, section: 'logs', wide: true,
    body: '<h1>Logs</h1>' + loggingForm(on) +
      (writes.length ? '<h2>Uncertain and stuck writes</h2>' + writeList : '') +
      (missing.length ? '<ul class="list">' + missing.join('') + '</ul>' : '') +
      '<details' + (profiles.some(row => row.attention) ? ' open' : '') + '><summary>Profiles and scans</summary>' +
      (profiles.length ? '<ul class="list">' + profiles.map(row => row.html).join('') + '</ul>' : '<p>No profile is available.</p>') +
      (!writes.length ? writeList : '') + '</details>' +
      '<h2>Events</h2><p class="hint">Newest first · UTC · Up to 14 days or 20,000 entries</p>' +
      '<details' + (query(filters) !== '/owner/logs' ? ' open' : '') + '><summary>Filter events</summary>' + form + '</details>' + list + paging });
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}
