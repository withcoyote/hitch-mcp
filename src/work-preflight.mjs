// Read only. Reuse the same model projection, Dock catalog, local planner and
// fleet allowance reader that this connection may already use separately.
import { dockCatalog, offered } from './capytools.mjs';
import { modelInput, readiness } from './connection-inspection.mjs';
import { fixed, observationHints, observe } from './read-observation.mjs';
import { estimateWorkload } from './resource-planning.mjs';
import { usageTools } from './usage.mjs';

const sources = ['member', 'crew', 'agent', 'automation_schedule', 'automation_event', 'api', 'review', 'review_fork', 'setup'];
const dockInput = { type: 'object', properties: {
  id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,191}$' },
  source: { type: 'string', enum: sources, default: 'api' },
}, required: ['id'], additionalProperties: false };

function blocked(dock, source) {
  if (dock.state === 'revoked') return 'revoked';
  if (dock.paused) return 'paused';
  if (!dock.verified || dock.state !== 'verified') return 'unverified';
  if (!dock.online) return 'offline';
  if (!dock.sources.includes(source)) return 'source_not_allowed';
  return dock.available ? null : 'unavailable';
}

async function checkDock(read, { id, source = 'api' }) {
  const catalog = dockCatalog(await read('/docks') ?? {});
  if (!catalog) fixed('unverifiable_answer');
  const direct = catalog.docks.filter(d => d.id === id);
  const pools = catalog.pools?.filter(p => p.id === id) ?? [];
  const base = { id, source, projectAccess: 'not_verified', reserved: false, fallbackSelected: false };
  if (!direct.length && !pools.length) return { ...base, available: null, reason: 'not_listed' };
  if (direct.length + pools.length !== 1) fixed('unverifiable_answer');
  if (direct.length) {
    const reason = blocked(direct[0], source);
    return { ...base, kind: 'dock', available: !reason, reason };
  }
  const [pool] = pools;
  const members = new Set(pool.dockIds);
  const rows = catalog.docks.filter(d => members.has(d.id));
  if (members.size !== pool.dockIds.length || new Set(rows.map(d => d.id)).size !== rows.length ||
      rows.length !== members.size || rows.some(d => d.poolId && d.poolId !== id) ||
      rows.filter(d => d.online).length !== pool.onlineCount) fixed('unverifiable_answer');
  const eligible = rows.filter(d => !blocked(d, source)).length;
  return { ...base, kind: 'pool', members: rows.length, eligible, available: eligible > 0,
    reason: eligible ? null : 'no_available_member_for_source' };
}

// One weighted machine minute costs 1/60 of the published $0.10 Small hourly rate.
const listPrice = minutes => Number((minutes / 600).toFixed(6));
async function cloudPlan(env, plan, { grant, live }) {
  const balance = usageTools(env).find(t => t.name === 'capy_usage_balance');
  let allowance = { status: 'not_exposed', remaining: null };
  if (balance) {
    await live();
    const { structuredContent: result } = await balance.run(env, {}, grant);
    allowance = result.included ? { ...result.included.machineMinutes, retrievedAt: result.source.retrievedAt,
      ...result.freshness } : { status: 'unavailable', remaining: null };
  }
  const minutes = plan.estimate.total_machine_minutes;
  const elapsed = (plan.inputs.awake_minutes_per_machine + 2 * plan.inputs.sleep_cycles_per_machine) * 60000;
  const resetInWindow = allowance.resetsAt ? Date.parse(allowance.resetsAt) <= Date.now() + elapsed : null;
  const overage = allowance.remaining === null || resetInWindow ? null : Math.max(0, minutes - Math.max(0, allowance.remaining));
  return { inputs: plan.inputs, peakRamGb: plan.capacity.ram_gb_if_all_awake, freeRamGb: null, reserved: false,
    machineMinutes: minutes, machineListPriceUsd: listPrice(minutes), pricingBasis: plan.pricing_basis,
    allowance, resetInWindow, estimatedExtraMinutes: overage, estimatedCreditUseUsd: overage === null ? null : listPrice(overage),
    assumption: 'All machines start together now. Other usage, plan limits or allowance resets can change the result.' };
}

async function preflight(env, { workload, dock, ...model }, read, context) {
  if (workload && dock) fixed('invalid_arguments');
  if (dock && !offered(env, 'capy_docks_list')) fixed('tool_not_enabled');
  if (workload && env.RESOURCE_PLANNING_ENABLED !== 'true') fixed('tool_not_enabled');
  const plan = workload && estimateWorkload(workload);
  if (plan?.isError) fixed('invalid_arguments');
  return { ...await readiness(env, model, read),
    ...(plan ? { cloud: await cloudPlan(env, plan.structuredContent, context) } : {}),
    ...(dock ? { dock: await checkDock(read, dock) } : {}),
    modelChargeUsd: null, connectedSubscriptionQuota: null, actualChargeUsd: null };
}

export function workPreflight(env, planner) {
  return { name: 'bridge_work_preflight', annotations: observationHints,
    description: 'Check an exact project, model and payer. Where enabled add one cloud workload for estimated machine minutes, peak RAM and fleet allowance, or one organization Dock or pool for availability by source. No spending approval, selection, reservation, launch or fallback. Unknown quota and charges stay null.',
    inputSchema: { ...modelInput, properties: { ...modelInput.properties,
      ...(planner ? { workload: planner.inputSchema } : {}),
      ...(offered(env, 'capy_docks_list') ? { dock: dockInput } : {}) } },
    run: observe(preflight, 30000) };
}
