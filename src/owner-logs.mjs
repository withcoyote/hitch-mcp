// The owner's logs page: per-profile health, writes waiting for a decision, and the gateway's own log with filters.
// It sits behind the same Cloudflare Access application as /approve and checks the Access token itself. Read-only:
// it has no form that changes anything. Every value shown is escaped, and none of it is a key, token or code.
import { isOwner } from './approve.mjs';
import { allIdentityEnvironments, identityId, resolveProfile } from './identities.mjs';
import { health } from './events.mjs';
import { escapeHtml as escape } from './html.mjs';
import { layout } from './layout.mjs';
import { LOG_KINDS } from './gateway-log.mjs';

const PAGE = 50, HOUR = 3_600_000, STUCK_MS = 2 * 60_000, LISTED_WRITES = 50;
const RANGES = { '1h': ['Last hour', HOUR], '24h': ['Last 24 hours', 24 * HOUR], '7d': ['Last 7 days', 7 * 24 * HOUR], '14d': ['Last 14 days', 14 * 24 * HOUR] };
const KIND_NAMES = { wake: 'Wake', scan: 'Scan', capy: 'Capy API', signin: 'Sign-in', write: 'Write', health: 'Health' };
const STATUSES = [...new Set(Object.values(LOG_KINDS).flat())];
const GOOD = new Set(['delivered', 'ok', 'approved', 'resolved', 'recovered']);
const BAD = new Set(['failed', 'refused', 'error', 'degraded', 'dropped']);
const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;

const when = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') : 'unknown time';
const tag = status => '<span class="tag ' + (GOOD.has(status) ? 't-good' : BAD.has(status) ? 't-bad' : 't-wait') + '">' + escape(status) + '</span>';
const profileName = (env, id) => id ? resolveProfile(env, id)?.name ?? id : 'no profile';

function filtersOf(url) {
  const get = name => url.searchParams.get(name) ?? '';
  const kind = Object.hasOwn(LOG_KINDS, get('kind')) ? get('kind') : '';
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
      scan ? 'last scan ' + escape(String(scan.result)) + ', ' + escape(String(scan.checked ?? 0)) + ' checked, ' + escape(String(scan.woke ?? 0)) + ' woke' : 'no scan yet',
      waiting + (waiting === 1 ? ' wake waiting' : ' wakes waiting'),
      ...(pause > now ? ['Capy calls paused until ' + when(pause)] : []),
    ];
    const status = checked.status === 'ok' ? 'ok' : checked.status === 'degraded' ? 'degraded' : 'unavailable';
    return '<li><div class="row"><span class="name">' + escape(profileName(env, id)) + '</span>' + tag(status) + '</div>' +
      (checked.problems.length ? '<span class="sub">Problems: ' + checked.problems.map(escape).join(', ') + '</span>' : '') +
      '<span class="sub">' + facts.join(' · ') + '</span></li>';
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

export async function ownerLogs(request, env, now = Date.now()) {
  if (!await isOwner(request, env, now)) return layout({ title: 'Owner only', state: 'flat', status: 403, body: '<h1>Owner only</h1><p class="lede">This page is only for the owner of this bridge, signed in through Cloudflare Access.</p>' +
    // Access adds this header to every request it lets through, so without it Access does not cover this address.
    (request.headers.has('Cf-Access-Jwt-Assertion') ? '' : '<p>No Access sign-in reached the bridge. Put /owner/logs under the same Access application as /approve (INSTALL.md, step 6).</p>') });
  const filters = filtersOf(new URL(request.url));
  const [profiles, writes, events] = await Promise.all([profileRows(env, now), writeRows(env, now), logRows(env, filters, now)]);
  const ids = new Set(allIdentityEnvironments(env).map(identityId));
  if (filters.profile) ids.add(filters.profile);
  const form = '<form method="get" action="/owner/logs" class="filters">' +
    select('profile', 'Profile', filters.profile, [['', 'All profiles'], ...[...ids].map(id => [id, profileName(env, id)])]) +
    select('kind', 'Kind', filters.kind, [['', 'All kinds'], ...Object.keys(LOG_KINDS).map(kind => [kind, KIND_NAMES[kind]])]) +
    select('status', 'Status', filters.status, [['', 'Any status'], ...STATUSES.map(status => [status, status])]) +
    select('range', 'Time', filters.range, Object.entries(RANGES).map(([key, [text]]) => [key, text])) +
    '<div class="actions flush"><button type="submit" class="btn-ghost btn-sm">Filter</button><a class="link" href="/owner/logs">Clear</a></div></form>';
  const shown = events?.slice(0, PAGE) ?? [];
  const list = events === null ? '<p>No log yet. Apply <code>migrations/0007-gateway-log.sql</code> to this database to start one.</p>'
    : !shown.length ? '<p>Nothing recorded' + (filters.kind || filters.status || filters.profile ? ' that matches these filters' : '') + ' in this time range.</p>'
    : '<ul class="list log">' + shown.map(row => '<li><div class="row"><span>' + escape(KIND_NAMES[row.kind] ?? row.kind) + ' ' + tag(row.status) + '</span>' +
      '<time class="count" datetime="' + escape(new Date(row.at).toISOString()) + '">' + when(row.at) + '</time></div><span class="sub">' +
      [profileName(env, row.identity_id), row.reason, row.detail].filter(Boolean).map(escape).join(' · ') + '</span></li>').join('') + '</ul>';
  const more = events?.length > PAGE;
  const paging = filters.before || more ? '<div class="actions">' + (more ? '<a class="btn btn-ghost" href="' + escape(query(filters, shown.at(-1).id)) + '">Older</a>' : '') +
    (filters.before ? '<a class="link" href="' + escape(query(filters)) + '">Back to newest</a>' : '') + '</div>' : '';
  const writeList = !writes.length ? '<p>None. No write is uncertain or stuck.</p>'
    : '<ul class="list">' + writes.slice(0, LISTED_WRITES).map(row => '<li><div class="row"><span class="name">' + escape(row.kind) + ' ' + escape(row.operation ?? '') + '</span>' +
      tag(row.state === 'uncertain' ? 'uncertain' : 'stuck') + '</div><span class="sub">' + [profileName(env, row.identity_id), row.resource_kind + ' ' + row.ref, 'sent ' + when(row.started)]
        .filter(Boolean).map(escape).join(' · ') + '</span></li>').join('') + '</ul>' +
      (writes.length > LISTED_WRITES ? '<p class="hint">Showing the oldest ' + LISTED_WRITES + '.</p>' : '') +
      (env.OWNERSHIP_ENABLED === 'true' ? '<p class="hint">Decide on uncertain writes on <a href="/owner-recovery">Owner recovery</a>.</p>' : '');
  const response = layout({ title: 'Logs', owner: true, ownerLinks: env.OWNERSHIP_ENABLED === 'true' ? 'recovery' : true, wide: true,
    body: '<h1>Logs</h1><p class="lede">What this bridge recorded, newest first. Times are UTC. Entries are kept for 14 days.</p>' +
      '<h2>Profiles</h2>' + (profiles.length ? '<ul class="list">' + profiles.join('') + '</ul>' : '<p>No profile is enabled.</p>') +
      '<h2>Uncertain and stuck writes</h2>' + writeList +
      '<h2>Events</h2>' + form + list + paging });
  return response;
}
