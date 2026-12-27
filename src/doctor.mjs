import { CapyError } from './capy.mjs';
import { canSeal } from './crypto.mjs';
import { filterProjectRows, projectIdPattern } from './identities.mjs';
import { observationHints, observe } from './read-observation.mjs';
import { loadPosition } from './read-positions.mjs';
import { accessMode } from './access-mode.mjs';

export async function checkProjects(read, visible = rows => rows) {
  try {
    const page = await read('/projects');
    if (!Array.isArray(page?.items) || !page.items.every(p => typeof p?.id === 'string' && projectIdPattern.test(p.id))) {
      return { state: 'unverifiable' };
    }
    const count = visible(page.items).length;
    return { state: count ? 'readable' : 'none_visible', count, more: page.cursor != null };
  } catch (error) {
    return { state: error instanceof CapyError && [401,403,429].includes(error.status)
      ? ({401:'key_rejected',403:'permission_denied',429:'rate_limited'})[error.status] : 'unavailable' };
  }
}

// Keep the client's inventory advisory. Only server-owned names go into the answer.
export function doctor(version, catalog) {
  return {
    name: 'bridge_doctor',
    description: 'Check Hitch access with one Capy project read. Supply clientTools from this client’s tools/list and expectedVersion to diagnose a stale connection. Never send a token.',
    annotations: observationHints,
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      expectedVersion: { type: 'string', pattern: '^\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$' },
      clientTools: { type: 'array', maxItems: 256, uniqueItems: true, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' } }
    } },
    run: observe(async (env, args, read, { grant }) => {
      const names = catalog.map(t => t.name);
      const projects = await checkProjects(read, rows => filterProjectRows(env, rows, p => p.id));
      const has = name => names.includes(name);
      const reports = has('bridge_work_report'), inbox = has('bridge_attention_inbox');
      const progress = reports && env.CAPY_REPORT_CACHE_ENABLED === 'true';
      const storage = (inbox && env.CAPY_CATCH_UP_ENABLED === 'true') || progress;
      const positions = storage ? (await loadPosition(env.DB, 'doctor', Date.now())).available : null;
      const encryption = progress && await canSeal(env.SUBSCRIPTION_ENCRYPTION_KEY);
      const client = args.clientTools && new Set(args.clientTools.map(name => name.replace(/^mcp__(?:codex_apps__)?hitch__/, '')));
      const missing = client ? names.filter(name => !client.has(name)) : null;
      const versionMatch = args.expectedVersion ? args.expectedVersion === version : null;
      const fixes = [];
      if (projects.state !== 'readable') fixes.push('Check the Capy key and project access for this profile.');
      if (positions === false) fixes.push('Check migration 0010 before saving progress.');
      if (progress && !encryption) fixes.push('Check the Worker encryption key before saving reports.');
      if (versionMatch === false) fixes.push('Check the deployed Hitch version and server address.');
      if (missing?.length) fixes.push('Refresh the client tool list. Reconnect if required tools are still missing.');
      if (!reports) fixes.push('The operator can enable CAPY_REPORTS_ENABLED for work reports.');
      if (!inbox) fixes.push('The operator can enable CAPY_WORK_OVERVIEW_ENABLED for the attention inbox.');
      if (reports && !has('capy_usage_series')) fixes.push('Check usage permissions and the operator’s billing scope to include costs.');
      return { version, versionMatch, access: accessMode(env, grant),
        scope: env.CAPY_PROJECT_IDS === '*' ? 'key' : 'selected_projects', projects, positions,
        serverTools: names.length, missingFromClient: missing, features: { reports, inbox, usage: has('capy_usage_series'),
          progress: encryption && positions === true }, fixes };
    })
  };
}
