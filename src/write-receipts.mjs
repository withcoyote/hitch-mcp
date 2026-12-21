// Call-site instrumentation for the activity log: one row for each thread message or issue comment a profile sends.
// A row carries only fixed labels and validated Capy ids: actor comes from the profile environment through
// logActivity, action is message_send or issue_comment, destination is the thread id or issue id/code, and outcome is
// sent/commented or a failure. Message and comment text, titles, keys, tokens and Capy's error wording are never passed.
// logActivity applies the owner's toggle: optional sent/commented rows stop when it is off while failures stay recorded.
// A replayed request, a send Capy deduplicated, or a 2xx answer without the new Capy id adds no success receipt.
import { logActivity } from './gateway-log.mjs';

const ACTIONS = new Map([['messages.send', 'message_send'], ['issues.comment', 'issue_comment']]);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const REFUSALS = new Set(['invalid_arguments', 'invalid_resource_id', 'tool_not_enabled', 'bridge_has_no_capy_key',
  'field_not_permitted', 'assistant_identity_conflict', 'delivery_not_permitted', 'identity_unavailable', 'identity_disabled',
  'project_not_permitted', 'operation_not_project_scoped', 'files_not_project_scoped', 'capy_forbidden', 'capy_unauthorized']);
const id = value => typeof value === 'string' && ID.test(value) ? value : null;
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const field = (data, path) => id(path.split('.').reduce((value, key) => record(value) ? value[key] : undefined, data));

// The created resource id Capy's published answer must carry (AdmitReceipt.id or IssueComment.id).
function receiptId(operation, data) {
  return operation === 'messages.send'
    ? field(data, 'id') ?? field(data, 'messageId') ?? field(data, 'message.id')
    : field(data, 'id') ?? field(data, 'commentId') ?? field(data, 'comment.id');
}

// A request the bridge replayed idempotently, or a message Capy reports as deduplicated, did not create anything new.
function replay(result, data) {
  if (result?.isError) {
    const code = typeof data.error?.code === 'string' ? data.error.code : '';
    return code === 'ownership_operation_not_applied' || code === 'ownership_operation_pending';
  }
  if (data.deduped === true) return true;
  return data.duplicate === true && data.read_resource_for_current_state === true;
}

function errorOutcome(error) {
  if (error?.writeMayHaveSucceeded === true) return 'uncertain';
  const code = typeof error?.code === 'string' ? error.code : '';
  if (REFUSALS.has(code) || code.startsWith('ownership_') || /_(?:not_permitted|not_allowed|invalid|conflict|disabled)$/.test(code)
      || code === 'upstream_http_error' && Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) return 'refused';
  return 'failed';
}

export async function recordWriteReceipt(env, { operation, args, result }) {
  const action = ACTIONS.get(operation);
  if (!action) return false;
  try {
    const data = record(result?.structuredContent) ? result.structuredContent : {};
    if (replay(result, data)) return true;
    args = record(args) ? args : {};
    const destination = id(operation === 'messages.send' ? args.threadId : args.code);
    if (!destination) return true;
    let outcome;
    if (result?.isError) outcome = errorOutcome(record(data.error) ? data.error : {});
    else outcome = receiptId(operation, data) ? (action === 'message_send' ? 'sent' : 'commented') : 'uncertain';
    await logActivity(env, { action, destination, outcome });
  } catch { /* recording never changes the tool's answer */ }
  return true;
}
