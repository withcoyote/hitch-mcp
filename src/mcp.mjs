import { createMcpHandler, ProtocolError, Server } from '@modelcontextprotocol/server';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker';
import { record, string, unknown } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import { serverIcons } from './icons.mjs';
import { definitions, Refused, status, subscribe, unsubscribe } from './events.mjs';
import { boundedText } from './crypto.mjs';
import { unauthorized } from './oauth.mjs';
import { CapyError } from './capy.mjs';
import { accessMode, readOnly } from './access-mode.mjs';
import { doctor } from './doctor.mjs';
import { capyOperation, capyTools, failure, isCapyRead, offered } from './capytools.mjs';
import { addWatch, removeWatch, watches } from './threads.mjs';
import { crewTools } from './crew.mjs';
import { crewStatus } from './crew-status.mjs';
import { threadProgress } from './thread-progress.mjs';
import { recentMessages } from './thread-reads.mjs';
import { attentionInbox } from './attention.mjs';
import { catchUpInbox } from './catch-up.mjs';
import { workReport } from './report-reader.mjs';
import { workPreflight } from './work-preflight.mjs';
import { inspectionTools } from './connection-inspection.mjs';
import { workEvidenceTools } from './work-evidence.mjs';
import { workerReadiness } from './worker-readiness.mjs';
import { resourcePlanningTools } from './resource-planning.mjs';
import { usageTools } from './usage.mjs';
import { chatRoutingTools, annotateCrewRegistration } from './chat-routing.mjs';
import { CREW_EVENT, crewEventDefinition, subscribeCrew, unsubscribeCrew, tickCrew } from './crew-events.mjs';
import { workspaceAgentTools } from './workspace-agents.mjs';
import { profileTools } from './profile.mjs';
import { guardedCapyTools } from './capy-gateway.mjs';
import { ownershipTools } from './ownership.mjs';
import { resolveWorkResource, restrictedIdentity } from './capy-access.mjs';
import { workFeedbackTools } from './work-feedback.mjs';
import { continuityTools, continuityInstructions } from './continuity.mjs';
import { logEvent } from './gateway-log.mjs';
import { connectionDelegationTools } from './crew-connection-delegation.mjs';
import { recordWriteReceipt } from './write-receipts.mjs';

const object = record(string(), unknown());
const validator = new CfWorkerJsonSchemaValidator();
const input = (properties = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const THREAD = input({ thread_id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$' } });
const LOCAL = { destructiveHint: false, openWorldHint: false };

// The bridge's own tools. The three watch tools answer with the full list of watches, or with a fixed label
// saying why they could not.
const bridgeTools = [
  { name: 'bridge_status', description: 'Report legacy Capy event health, optional crew diagnostics, and read-only connection-delegated queue readiness. Configuration and queue permission are separate from proof that a chat woke or completed work.',
    inputSchema: input(), annotations: { readOnlyHint: true, ...LOCAL }, run: async (env, args, grant) => {
      // Three independent reads run together. A failure is reported in the same order as when they ran one after
      // another, so the event status refusal still comes first.
      const settled = await Promise.allSettled([status(env, grant), crewStatus(env, grant), workerReadiness(env, grant)]);
      const failed = settled.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      const [events, crew, readiness] = settled.map(result => result.value);
      const result = { ...events, health_scope: 'legacy_capy_events', crew, readiness };
      // An older client catalog can still see that it needs a refresh.
      if (env.CAPY_REPORTS_ENABLED === 'true') result.reports = { tool: workReport.name, version: pkg.version };
      result.access = accessMode(env, grant);
      result.hitch = { version: pkg.version, doctor: diagnosticsEnabled(env, grant) ? 'bridge_doctor' : null };
      return result;
    } },
  { name: 'bridge_thread_watch_list', description: 'List the Capy threads this bridge watches for tags of the agent.',
    inputSchema: input(), annotations: { readOnlyHint: true, ...LOCAL }, run: env => watches(env) },
  { name: 'bridge_thread_watch_add', description: 'Start watching a Capy thread the agent can read. A later tag of the agent in it wakes the subscribed task; what the thread already holds does not.',
    inputSchema: THREAD, annotations: { readOnlyHint: false, ...LOCAL }, run: (env, args) => addWatch(env, args.thread_id) },
  { name: 'bridge_thread_watch_remove', description: 'Stop watching a Capy thread.',
    inputSchema: THREAD, annotations: { readOnlyHint: false, ...LOCAL }, run: (env, args) => removeWatch(env, args.thread_id) },
].map(tool => ({ ...tool, run: async (env, args, grant) => {
  try {
    const output = await tool.run(env, args, grant);
    return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
  } catch (e) {
    if (!(e instanceof CapyError)) throw e;
    return { content: [{ type: 'text', text: e.reason }], isError: true };
  }
} }));

// Select trusted read implementations on the server. Client hints cannot authorize an operation.
const BRIDGE_READS = new Set(['bridge_status', 'bridge_thread_watch_list', 'bridge_work_report', 'bridge_attention_inbox',
  'bridge_recent_messages', 'bridge_thread_progress', 'bridge_work_preflight', 'bridge_workload_estimate',
  'bridge_model_readiness', 'bridge_find_automations', 'bridge_automation_run_evidence', 'bridge_message_receipt_check',
  'capy_usage_overview', 'capy_usage_series', 'capy_usage_balance']);
const WATCH_CHANGES = new Set(['bridge_thread_watch_add', 'bridge_thread_watch_remove']);
const REASONS = new Set(['unknown_event', 'invalid_subscription_arguments', 'unsupported_delivery', 'invalid_signing_secret', 'callback_destination_blocked',
  'challenge_failed', 'admission_cap_reached', 'invalid_unsubscribe_arguments', 'unknown_target', 'unsupported_scope', 'unknown_tool', 'unclassified',
  'worker_unavailable', 'worker_already_subscribed', 'subscription_conflict']);

// Tool failures that are Capy's answer (or no answer), which the owner's log records. Other failures are the caller's.
const CAPY_FAILURES = new Set(['upstream_http_error', 'transport_error', 'response_unreadable', 'response_too_large']);
const diagnosticsEnabled = (env, grant) => readOnly(env, grant) || env.CAPY_WORK_OVERVIEW_ENABLED === 'true' || env.CAPY_REPORTS_ENABLED === 'true';

function server(env, grant, client, ctx, diagnostic, origin) {
  // JSON-RPC refusals can have HTTP status 200. Record only fixed labels at their source.
  const refused = (code, message, reason) => {
    diagnostic.error_code = Number.isInteger(code) ? code : null;
    diagnostic.error_reason = REASONS.has(reason) ? reason : 'unlisted';
    return new ProtocolError(code, message, { reason });
  };
  // A write this Worker has not switched on is not listed, and calling it is the same as calling a tool that does not exist.
  const limited = readOnly(env, grant), eventsEnabled = !limited && client === 'chatgpt';
  const ordinaryTools = guardedCapyTools(env, capyTools.filter(tool => offered(env, tool.name) && (!limited || isCapyRead(tool.name))));
  const continuity = limited ? [] : continuityTools(env, ordinaryTools);
  // Watching a thread only matters to a client that can subscribe to wakes, so only that client may change the list.
  const ownTools = bridgeTools.filter(tool => client === 'chatgpt' || !WATCH_CHANGES.has(tool.name));
  const planning = resourcePlanningTools(env);
  const overview = env.CAPY_WORK_OVERVIEW_ENABLED === 'true'
    ? [env.CAPY_CATCH_UP_ENABLED === 'true' ? catchUpInbox : attentionInbox, recentMessages, threadProgress, workPreflight(env, planning[0])] : [];
  const reports = env.CAPY_REPORTS_ENABLED === 'true' ? [workReport] : [];
  const available = [...ownTools, ...ordinaryTools, ...workEvidenceTools, ...inspectionTools, ...overview, ...reports, ...continuity, ...crewTools(env), ...connectionDelegationTools(env),
    ...(client === 'chatgpt' ? chatRoutingTools(env) : []), ...planning, ...usageTools(env),
    ...(!restrictedIdentity(env) ? workspaceAgentTools(env) : []), ...profileTools(env),
    ...ownershipTools(env, (e, g, reference) => resolveWorkResource(e, reference)), ...workFeedbackTools(env)];
  const tools = limited ? available.filter(t => t.annotations.readOnlyHint && (isCapyRead(t.name) || BRIDGE_READS.has(t.name))) : available;
  if (diagnosticsEnabled(env, grant)) tools.push(doctor(pkg.version, tools));
  const mcp = new Server({ name: 'capy-wake-bridge', version: pkg.version, icons: serverIcons(origin) },
    { capabilities: { tools: { listChanged: false }, ...(eventsEnabled ? { events: {} } : {}) }, jsonSchemaValidator: validator,
      ...(continuity.length ? { instructions: continuityInstructions(continuity) } : {}) });
  mcp.setRequestHandler('tools/list', () => ({ tools: tools.map(({ run, ...tool }) => tool) }));
  // Only a tool on the list can be called, and only with input that fits its schema.
  mcp.setRequestHandler('tools/call', async (request, { mcpReq }) => {
    const tool = tools.find(t => t.name === request.params?.name), args = request.params?.arguments ?? {};
    if (!tool) throw refused(-32602, 'Unknown tool', 'unknown_tool');
    // A stream can open before the tool completes. Once dispatched it logs its own outcome.
    diagnostic.toolDispatched = true;
    // Conversation metadata is a correlation hint inside this authenticated grant, never permission.
    // Keep it out of tool arguments, logs, ordinary Capy requests, and returned credentials.
    const context = { client, metadata: request.params?._meta };
    if (tool === threadProgress) {
      const progressToken = context.metadata?.progressToken;
      context.signal = mcpReq.signal;
      if (typeof progressToken === 'string' || Number.isSafeInteger(progressToken)) {
        context.progress = (progress, message) => mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, message } });
      }
    }
    // A failure nobody planned for is answered in fixed words, never the error's own, and is not tried again.
    let result, thrown = null;
    try { result = validator.getValidator(tool.inputSchema)(args).valid ? await tool.run(env, args, grant, context) : failure('invalid_arguments'); }
    catch (e) {
      // Only the error's class name is kept for the log line below, and only when it is a plain identifier.
      thrown = typeof e?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(e.name) ? e.name : 'Error';
      result = failure('tool_failed', !tool.annotations.readOnlyHint ? { writeMayHaveSucceeded: true } : {});
    }
    if (!result.isError && tool.name === 'bridge_worker_register') {
      result = await annotateCrewRegistration(env, grant, context, result);
    }
    // Which tool, and a fixed label for how it went. Never the arguments or the result.
    const failed = result.isError ? { code: result.structuredContent?.error.code ?? result.content[0].text, status: result.structuredContent?.error.status } : {};
    console.log(JSON.stringify({ event: 'tool', tool: tool.name, ok: !result.isError, ...failed, ...(thrown ? { error: thrown } : {}) }));
    await recordWriteReceipt(env, { operation: capyOperation(tool.name), args, result });
    if (result.isError && (CAPY_FAILURES.has(failed.code) || String(failed.code).startsWith('capy_'))) await logEvent(env, { kind: 'capy', status: 'error',
      reason: failed.code, detail: tool.name + (Number.isInteger(failed.status) ? ' · HTTP ' + failed.status : '') });
    if (!result.isError && !tool.annotations.readOnlyHint && /^bridge_(worker|task)_/.test(tool.name) && ctx?.waitUntil) {
      ctx.waitUntil(tickCrew(env).catch(() => console.error(JSON.stringify({ event: 'crew_tick_failed' }))));
    }
    return result;
  });
  const guarded = operation => async params => {
    try { return await operation(env, grant, params); }
    catch (e) {
      if (e instanceof Refused) throw refused(e.code, 'Event request refused', e.reason);
      throw refused(-32603, 'Event request failed', 'unclassified');
    }
  };
  if (eventsEnabled) {
    mcp.setRequestHandler('events/list', { params: object, result: object }, async () => ({ events: [...definitions(), ...(env.DOT_ROUTING_ENABLED === 'true' ? [crewEventDefinition] : [])] }));
    mcp.setRequestHandler('events/subscribe', { params: object, result: object }, guarded((e, g, p) => p.name === CREW_EVENT ? subscribeCrew(e, g, p) : subscribe(e, g, p)));
    mcp.setRequestHandler('events/unsubscribe', { params: object, result: object }, guarded((e, g, p) => p.name === CREW_EVENT || p.id?.startsWith?.('crewsub_') ? unsubscribeCrew(e, g, p) : unsubscribe(e, g, p)));
  }
  return mcp;
}

// Room for one file sent inside a tool call (1 MiB as base64) and no more. Only an approved connection gets this far.
const MAX_BODY = 1_500_000;
const METHODS = new Set(['server/discover', 'tools/list', 'tools/call', 'events/list', 'events/subscribe', 'events/unsubscribe', 'ping']);

const refused = (body, status) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });

export async function handleMcp(request, { identity: env, grant, client, recheck }, ctx) {
  // Server-to-server MCP normally has no Origin. If a browser supplies it, validate it exactly.
  const origin = request.headers.get('Origin');
  const allowedOrigins = [new URL(request.url).origin, ...(client === 'claude' ? ['https://claude.ai'] : client === 'chatgpt' ? ['https://chatgpt.com'] : [])];
  if (origin !== null && !allowedOrigins.includes(origin)) return refused({ error: 'origin_not_allowed' }, 403);
  // Supplying parsedBody bypasses the SDK reader, so enforce the raw limit first.
  const text = await boundedText(request, MAX_BODY);
  if (text === null) return refused({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, 413);
  if (!await recheck()) return unauthorized(request);
  // Decoding malformed UTF-8 can expand a body when re-encoded. Leave that exceptional
  // oversize case and malformed or empty JSON to the SDK for its protocol-specific errors.
  const expanded = text.length > MAX_BODY / 3 && text.includes('\uFFFD') && new TextEncoder().encode(text).byteLength > MAX_BODY;
  let parsedBody;
  if (!expanded) {
    try { parsedBody = JSON.parse(text); } catch { /* SDK handles the original decoded text below */ }
  }
  if (parsedBody === undefined) request = new Request(request.url, { method: 'POST', headers: request.headers, body: text });
  const method = parsedBody === undefined ? 'unreadable' : METHODS.has(parsedBody?.method) ? parsedBody.method : 'other';
  const diagnostic = { event: 'mcp', method };
  const handler = createMcpHandler(() => server(env, grant, client, ctx, diagnostic, new URL(request.url).origin), { legacy: client === 'chatgpt' ? 'reject' : 'stateless',
    responseMode: 'auto', maxRequestBodySize: MAX_BODY, maxSubscriptions: 0, keepAliveMs: 0 });
  const response = await handler.fetch(request, { parsedBody });
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  // The dispatcher logs tool outcomes. Other requests include transport metadata.
  // Never clone the response or log caller-supplied IDs, names or error text.
  // A legacy batch can include refusals alongside dispatched tools. No individual
  // tool's outcome describes the entire batch.
  const batch = Array.isArray(parsedBody);
  if (batch || !diagnostic.toolDispatched) {
    const type = response.headers.get('Content-Type') ?? '';
    const summary = batch ? { event: 'mcp', method: 'batch' } : diagnostic;
    console.log(JSON.stringify({ ...summary, status: response.status,
      content_type: type.startsWith('application/json') ? 'json' : type.startsWith('text/event-stream') ? 'stream' : 'other' }));
  }
  return response;
}
