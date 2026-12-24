// Point reads only. No writes, fence settlement, retry, transcript search or subscription.
// Resource IDs come from the caller or an authorized run, never from free-form text.
import { capy, CapyError } from './capy.mjs';
import { identityEnabled, identityId, projectAllowed, resolveIdentityEnvironment } from './identities.mjs';
import { toolResult, failure } from './results.mjs';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/, EVENT = /^[A-Za-z0-9_-]{13,26}$/;
const valid = (value, pattern = ID) => typeof value === 'string' && pattern.test(value);
const field = re => ({ type: 'string', pattern: re.source });
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const simple = (args, keys) => args !== null && typeof args === 'object' && !Array.isArray(args) &&
  Object.keys(args).length === keys.length && keys.every(k => Object.hasOwn(args, k));
const RUN = new Set(['queued','running','completed','failed','skipped','cancelled']);
const THREAD = new Set(['working','waiting','idle','failed','archived']);
const CAP = 20;
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true, idempotentHint: true };
const fixed = reason => { throw new CapyError(reason); };
const okProject = (env, row, id) => row?.id === id && projectAllowed(env, row.projectId);
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

// Recheck between GETs and before returning even a partial observation. The bound
// profile keeps its original principal/credential/scope; a rotation or grant revocation
// while waiting cannot authorize either the next lookup or disclosure of the result.
function observe(fn) {
  return async (env, args, grant) => {
    const live = async () => {
      if (!identityEnabled(env) || !await resolveIdentityEnvironment(env, grant) || !identityEnabled(env)) fixed('identity_unavailable');
    };
    const deadline = Date.now() + 8000;
    const read = async (path, query) => { await live(); return capy(env, path, query, deadline); };
    try {
      const data = await fn(env, args, read);
      await live();
      return toolResult(data);
    } catch (error) { return failure(error instanceof CapyError ? error.reason : 'evidence_unavailable'); }
  };
}

async function runEvidence(env, args, read) {
  if (!simple(args, ['automationId', 'runId']) || !valid(args.automationId) || !valid(args.runId)) fixed('invalid_arguments');
  const { automationId, runId } = args;
  const automation = await read('/automations/' + automationId);
  if (!okProject(env, automation, automationId)) fixed('evidence_unavailable');
  const page = await read('/automations/' + automationId + '/runs', { limit: CAP });
  if (!Array.isArray(page?.items) || page.items.length > CAP) fixed('evidence_unavailable');
  const hits = page.items.filter(row => row?.id === runId);
  const out = { automationId, runId, run: null, thread: null, threadEvidence: 'not_observed', taskOutcome: 'not_verified' };
  if (!hits.length) return { ...out, runEvidence: 'not_seen_in_recent_runs' };
  if (hits.length !== 1 || hits[0].automationId !== automationId || !RUN.has(hits[0].status)) fixed('evidence_unavailable');
  const row = hits[0];
  out.runEvidence = 'run_record_observed';
  out.run = { status: row.status, startedAt: date(row.startedAt), completedAt: date(row.completedAt) };
  if (row.jamId === null) return { ...out, threadEvidence: 'no_link_reported' };
  if (!valid(row.jamId)) return { ...out, threadEvidence: 'unverified' };
  let thread;
  try { thread = await read('/threads/' + row.jamId); }
  catch (e) {
    if (!(e instanceof CapyError) || !['capy_not_found','capy_forbidden'].includes(e.reason)) throw e;
    return { ...out, threadEvidence: 'unverified' };
  }
  // A link in a run cannot expand the automation's audience or authenticate a different thread.
  if (!okProject(env, thread, row.jamId) || thread.projectId !== automation.projectId || !THREAD.has(thread.status)) {
    return { ...out, threadEvidence: 'unverified' };
  }
  return { ...out, threadEvidence: 'same_project_thread_observed',
    thread: { id: thread.id, status: thread.status, lastActivityAt: date(thread.lastActivityAt),
      needsYou: typeof thread.needsYou === 'boolean' ? thread.needsYou : null } };
}

const validKey = s => typeof s === 'string' && s.length >= 1 && s.length <= 64 && !/[\u0000-\u001f\u007f]/.test(s);
async function messageEvidence(env, args, read) {
  const exact = simple(args, ['threadId','eventId']) && valid(args.eventId, EVENT);
  const anchored = simple(args, ['threadId','clientKey','after']) && valid(args.after, EVENT) && validKey(args.clientKey);
  if ((!exact && !anchored) || !valid(args.threadId)) fixed('invalid_arguments');
  const thread = await read('/threads/' + args.threadId);
  if (!okProject(env, thread, args.threadId)) fixed('evidence_unavailable');
  const path = '/threads/' + args.threadId + '/messages';
  const out = { threadId: args.threadId, eventId: null, workCompleted: 'not_observed', resendAuthorized: false, fenceChanged: false };
  if (exact) {
    // Accept only the supplied event. Neither an edited sibling nor its text, key, author,
    // or attachment leaves this function. A version need not be a currently live one.
    let data;
    try { data = await read(path + '/' + args.eventId + '/versions'); }
    catch (e) {
      if (!(e instanceof CapyError) || e.reason !== 'capy_not_found') throw e;
      return { ...out, observation: 'not_seen' };
    }
    if (!valid(data?.root, EVENT) || !Array.isArray(data.versions)) fixed('evidence_unavailable');
    const matches = data.versions.filter(v => v?.id === args.eventId);
    if (matches.length !== 1 || typeof matches[0].live !== 'boolean') fixed('evidence_unavailable');
    return { ...out, observation: 'supplied_event_observed', eventId: args.eventId, liveVersion: matches[0].live };
  }
  // Capy has no direct read by clientKey. Require a pre-send cursor and check ONE
  // forward page. Absence (even at the current tail) is never evidence the send failed.
  const page = await read(path, { after: args.after, limit: CAP });
  if (!Array.isArray(page?.items) || page.items.length > CAP) fixed('evidence_unavailable');
  const matches = page.items.filter(m => m?.source === 'user' && m.clientKey === args.clientKey);
  if (!matches.length) return { ...out, observation: 'not_seen_in_checked_page' };
  if (matches.length !== 1 || !valid(matches[0].id, EVENT) || matches[0].id === args.after) {
    return { ...out, observation: 'ambiguous' };
  }
  // clientKey deduplication is principal-specific. Another principal can choose the
  // same key; display names, message text and timestamps do not establish authorship.
  // An indexed hit written by this bridge for the same profile/destination/event can
  // corroborate the author. It does not identify the OAuth client inside that profile.
  let own;
  try { own = await env.DB.prepare('SELECT 1 AS found FROM bridge_posts WHERE thread=? AND message_id=? AND identity_id=?')
    .bind(args.threadId, matches[0].id, identityId(env)).first(); }
  catch { /* optional or expired provenance: do not expose the matching event ID */ }
  return own?.found === 1 ? { ...out, observation: 'profile_post_and_key_observed', eventId: matches[0].id } :
    { ...out, observation: 'matching_key_author_unverified' };
}

const messageSchema = schema({ threadId: field(ID), eventId: field(EVENT), after: field(EVENT),
  clientKey: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[^\\u0000-\\u001f\\u007f]+$' } }, ['threadId']);
messageSchema.oneOf = [{ required: ['eventId'], not: { anyOf: [{ required: ['after'] }, { required: ['clientKey'] }] } },
  { required: ['after','clientKey'], not: { required: ['eventId'] } }];

export const workEvidenceTools = [
  { name: 'bridge_automation_run_evidence', description: 'Check one known automation run in its 20 most recent runs and its verified same-project thread. Reports observed lifecycle, not proof of working code, an artifact or deployment. No transcript read or wake.',
    annotations, inputSchema: schema({ automationId: field(ID), runId: field(ID) }, ['automationId','runId']), run: observe(runEvidence) },
  { name: 'bridge_message_receipt_check', description: 'Read back one uncertain thread send. Supply its original admit eventId OR its original clientKey and a real pre-send after cursor. Checks at most one transcript page; returns no messages. A missing or unattributed match is inconclusive. Never sends, retries, settles a fence or proves work completed.',
    annotations, inputSchema: messageSchema, run: observe(messageEvidence) },
];
