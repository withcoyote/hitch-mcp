// Observations are not permission to act. Use only the authenticated catalog and
// the exact project; never select a model, request credentials or start work here.
import { billingFor, modelCatalog, REASONING_MODES, threadChoiceEnabled } from './capytools.mjs';
import { projectAllowed } from './identities.mjs';
import { fixed, observationHints as annotations, observe, resourceId as ID } from './read-observation.mjs';

const MODEL = /^[A-Za-z0-9._:/-]{1,191}$/;
const CURSOR = /^\d{1,15}:[a-zA-Z0-9_-]{1,191}$/;
const PAYERS = ['connected_subscription','member_key','organization_key','capy_credits'];
const valid = (v, pattern) => typeof v === 'string' && pattern.test(v);
const safeString = (v, max) => typeof v === 'string' && v.length <= max && !!v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
const fields = (args, allowed) => args && typeof args === 'object' && !Array.isArray(args)
  && Object.keys(args).every(key => allowed.includes(key));
const field = pattern => ({ type:'string', pattern:pattern.source });
const input = (properties, required) => ({type:'object', properties, required, additionalProperties:false});

function checkProject(env, id) {
  if (!valid(id, ID)) fixed('invalid_arguments');
  if (!projectAllowed(env, id)) fixed('project_not_permitted');
}

export const modelInput = input({projectId:field(ID),modelId:field(MODEL),requiredPayer:{type:'string',enum:PAYERS},reasoningMode:{type:'string',minLength:1,maxLength:32}},['projectId','modelId']);

export async function readiness(env, args, read) {
  if (!fields(args, ['projectId','modelId','requiredPayer','reasoningMode']) || !valid(args.modelId, MODEL)
    || ('requiredPayer' in args && !PAYERS.includes(args.requiredPayer))
    || ('reasoningMode' in args && !safeString(args.reasoningMode, 32))) fixed('invalid_arguments');
  checkProject(env, args.projectId);
  const project = await read('/projects/' + args.projectId);
  if (project?.id !== args.projectId) fixed('unverifiable_project_response');
  const catalog = modelCatalog(await read('/models'), env);
  if (!catalog) fixed('unverifiable_answer');
  const rows = catalog.items.filter(row => row.id === args.modelId);
  const entry = rows.length === 1 ? rows[0] : null;
  const payerMatches = args.requiredPayer && entry && entry.paidBy !== 'unknown' ? entry.paidBy === args.requiredPayer : null;
  const billing = billingFor(entry, payerMatches);
  return { projectId:args.projectId, projectReadable:true, modelId:args.modelId,
    catalogEvidence:entry ? 'listed_for_connection' : rows.length ? 'ambiguous' : 'not_listed_for_connection',
    paidBy:billing.paidBy,
    ...(env.CAPY_WORK_OVERVIEW_ENABLED === 'true' ? { flexSupported:entry?.modes.flex ?? null, flexSelectable:false,
      subscriptionCoverage:billing.subscriptionCoverage, billingWarning:billing.warning,
      defaultModelId:catalog.default?.modelId ?? null, defaultBilling:catalog.defaultBilling } : {}),
    payerMatches,
    reasoningModeSupported:args.reasoningMode && entry && REASONING_MODES.includes(args.reasoningMode) ? entry.reasoningModes.includes(args.reasoningMode) : null,
    newThreadChoiceExposed:threadChoiceEnabled(env), existingThreadChoiceExposed:false,
    projectExecutionEligibility:'not_verified', spendingAuthorized:false, workStarted:false };
}

async function findAutomations(env, args, read) {
  if (!fields(args, ['projectId','name','enabled','limit','cursor'])
    || ('name' in args && !safeString(args.name, 160)) || ('enabled' in args && typeof args.enabled !== 'boolean')
    || ('limit' in args && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 20))
    || ('cursor' in args && !valid(args.cursor, CURSOR))) fixed('invalid_arguments');
  checkProject(env, args.projectId);
  const limit = args.limit ?? 20;
  // Name matching is local to this page; Capy's list does not accept a name query.
  const page = await read('/automations', {projectId:args.projectId, limit, enabled:args.enabled, cursor:args.cursor});
  if (!Array.isArray(page?.items) || page.items.length > limit || !(page.cursor === null || valid(page.cursor, CURSOR))
    || !page.items.every(row => row?.projectId === args.projectId && valid(row.id, ID) && safeString(row.name, 512)
      && typeof row.enabled === 'boolean' && typeof row.deleted === 'boolean')) fixed('unverifiable_answer');
  if (new Set(page.items.map(row => row.id)).size !== page.items.length || (page.cursor !== null && page.cursor === args.cursor)) fixed('unverifiable_answer');
  const wanted = args.name?.trim().toLowerCase();
  return { projectId:args.projectId, items:page.items.filter(row => (!wanted || row.name.trim().toLowerCase() === wanted)
    && (args.enabled === undefined || row.enabled === args.enabled))
    .map(({id,name,enabled,deleted}) => ({id,name,enabled,deleted})),
    nextCursor:page.cursor, searchScope:'one_project_page' };
}

export const inspectionTools = [
  { name:'bridge_model_readiness', annotations,
    description:'Check whether this connection lists the exact model, who would pay under its reported route, whether it reports a requested reasoning mode, and whether Hitch exposes new-thread model choice. Project readability is not per-project model eligibility or spending approval. No write, launch, side chat or billing-account details.',
    inputSchema:modelInput, run:observe(readiness) },
  { name:'bridge_find_automations', annotations,
    description:'List one bounded page of automations in an exact project (default/max 20). Optional name is an exact case-insensitive match within that page only. Continue with nextCursor, including after an empty match page. No prompts, triggers, writes or automatic paging.',
    inputSchema:input({projectId:field(ID),name:{type:'string',minLength:1,maxLength:160},enabled:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:20},cursor:field(CURSOR)},['projectId']),run:observe(findAutomations) },
];
