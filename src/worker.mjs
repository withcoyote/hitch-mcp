import { readOnlyInstall } from './access-mode.mjs';
import { grantOf, authorize, continueAuthorization, metadata, register, token, unauthorized } from './oauth.mjs';
import { handleMcp } from './mcp.mjs';
import { health, tick } from './events.mjs';
import { approve } from './approve.mjs';
import { tickCrew } from './crew-events.mjs';
import { allIdentityEnvironments, identityConfigurationProblems } from './identities.mjs';
import { tickWorkFeedback } from './work-feedback.mjs';
import { ownerRecovery } from './ownership-recovery.mjs';
import { ownerLogs } from './owner-logs.mjs';
import { FONTS } from './fonts.mjs';
import { ICON_FILES } from './icons.mjs';
import { demoReport } from './report-demo.mjs';
import { reportHtml, reportPolicy } from './report-view.mjs';

// Answers that are not a handler's own say so with no-store, like the handlers' answers do.
const plain = (body, status) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

// /health is public, so anyone may call it as often as they like. Its answer is kept for thirty seconds and each
// profile's database checks run at most once in that time. The answer holds fixed labels only; every caller still
// gets a fresh no-store Response. Kept per environment object, so a different configuration never sees another's.
const HEALTH_MS = 30_000;
const healthAnswers = new WeakMap();
async function checkHealth(env) {
  const identities = allIdentityEnvironments(env);
  if (!identities.length) return { body: { service: 'capy-wake-bridge', status: 'error', problems: ['no_enabled_identity'] }, status: 503 };
  const checked = await Promise.allSettled(identities.map(identity => health(identity)));
  const problems = [...new Set([...identityConfigurationProblems(env), ...checked.flatMap(result =>
    result.status === 'fulfilled' ? result.value.problems : ['identity_health_unavailable'])])];
  const state = { status: problems.length ? 'degraded' : 'ok', problems };
  return { body: { service: 'capy-wake-bridge', ...state }, status: state.status === 'ok' ? 200 : 503 };
}

const routes = {
  'GET /demo': (_request, env) => env.CAPY_REPORTS_ENABLED === 'true'
    ? new Response(reportHtml(demoReport()), { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300',
      'Content-Security-Policy': reportPolicy + "; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } })
    : plain({ error: 'not_found' }, 404),
  // 200 while the bridge is doing its job and 503 with the reasons while it is not, so one outside check sees both
  // a bridge that has stopped answering and one that answers but is not working.
  'GET /health': async (request, env) => {
    const at = Date.now(), kept = healthAnswers.get(env);
    // A clock that went backwards counts as expired rather than extending the answer's life.
    if (kept && !kept.pending && at >= kept.at && at - kept.at < HEALTH_MS) return plain(kept.body, kept.status);
    // Requests that arrive while a check runs share it rather than each running every profile's checks.
    if (kept?.pending) { const answer = await kept.pending; return plain(answer.body, answer.status); }
    const pending = checkHealth(env);
    healthAnswers.set(env, { at, pending });
    try {
      const answer = await pending;
      healthAnswers.set(env, { at: Date.now(), body: answer.body, status: answer.status });
      return plain(answer.body, answer.status);
    } catch (error) { healthAnswers.delete(env); throw error; }
  },
  'GET /.well-known/oauth-protected-resource': metadata,
  'GET /.well-known/oauth-protected-resource/mcp': metadata,
  'GET /.well-known/oauth-authorization-server': metadata,
  'POST /register': register,
  'GET /authorize': authorize,
  'GET /authorize/continue': continueAuthorization,
  'GET /approve': approve,
  'POST /approve': approve,
  'GET /owner-recovery': ownerRecovery,
  'POST /owner-recovery': ownerRecovery,
  'GET /owner/logs': ownerLogs,
  'POST /owner/logs': ownerLogs,
  'POST /token': token,
  // The pages' fonts. Each name carries its content's hash, so a browser may keep it for a year.
  ...Object.fromEntries(Object.entries(FONTS).map(([name, data]) => {
    const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
    return ['GET /assets/fonts/' + name, () => new Response(bytes, { headers: { 'Content-Type': 'font/woff2',
      'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } })];
  })),
  // The app icon, public like /health so browsers and MCP clients can show it. Kept for a week; names are not hashed.
  // Cross-origin so a client page can draw it from another site.
  ...Object.fromEntries(Object.entries(ICON_FILES).map(([path, { type, data }]) => {
    const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
    return ['GET ' + path, () => new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' } })];
  })),
  'POST /mcp': async (request, env, ctx) => {
    const connection = await grantOf(request, env);
    return connection ? handleMcp(request, connection, ctx) : unauthorized(request);
  },
};

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname, route = routes[request.method + ' ' + path];
    if (!route) return plain({ error: 'not_found' }, Object.keys(routes).some(k => k.endsWith(' ' + path)) ? 405 : 404);
    // Only MCP consumes the platform execution context. OAuth/approval handlers use their
    // optional third argument as a test clock; forwarding ctx there breaks real D1 bindings.
    try { return await (path === '/mcp' ? route(request, env, ctx) : route(request, env)); }
    catch (e) {
      // The error's class name only, and only when it is a plain identifier; never its message or stack.
      console.error(JSON.stringify({ event: 'request_failed', path, error: typeof e?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(e.name) ? e.name : 'Error' }));
      return plain({ error: 'service_unavailable' }, 503);
    }
  },
  async scheduled(controller, env, ctx) {
    if (readOnlyInstall(env)) return;
    // Share only the database-wide maintenance promises for this run. Each profile
    // still scans, claims and signs independently, even if another profile is slow.
    const maintenance = {}, now = Date.now();
    ctx.waitUntil(Promise.allSettled(allIdentityEnvironments(env).map(async (identity, index) => {
      await tick(identity, now, { expireOAuth: index === 0 });
      if (identity.DOT_ROUTING_ENABLED === 'true') {
        try { await tickCrew(identity, Date.now(), maintenance); }
        catch { console.error(JSON.stringify({ event: 'crew_tick_failed' })); }
      }
      if (identity.OWNERSHIP_ENABLED === 'true') await tickWorkFeedback(identity, maintenance);
    })).then(results => {
      for (const result of results) if (result.status === 'rejected') console.error(JSON.stringify({ event: 'identity_tick_failed' }));
    }));
  },
};
