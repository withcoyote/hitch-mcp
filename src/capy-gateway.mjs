// All ordinary Capy tools pass through the same identity/project/ownership boundary.
// Callers cannot bypass an owned work item's fence by using the older message/update tool.
import { capyOperation, checkModel, configuredCapyTool, failure, MODEL_CHECKED, threadChoiceEnabled } from './capytools.mjs';
import { authorizeCapyOperation, filterCapyResult, projectOperationOffered, ProjectAccessError, restrictedIdentity } from './capy-access.mjs';
import { OwnershipError, ownershipProofSchema, runOwnedMutation } from './ownership.mjs';
import { identityEnabled, resolveIdentityEnvironment } from './identities.mjs';
import { creationProofSchema, runOwnedCreation } from './owned-creation.mjs';
import { toolResult } from './results.mjs';

const FENCED = new Set(['messages.send', 'messages.interrupt', 'messages.cancel', 'messages.sendNow',
  'threads.rename', 'threads.archive', 'threads.unarchive', 'threads.regenerateTitle', 'threads.read',
  'threads.unread', 'threads.subscribe', 'threads.unsubscribe', 'threads.join', 'threads.leave',
  'issues.update', 'issues.comment']);
const CREATES = new Set(['threads.create', 'issues.create']);
// An owned write in these states or with these refusals was sent, or may have been, before the bridge lost track of it.
const SENT = new Set(['dispatched', 'uncertain']), MAY_HAVE_LANDED = new Set(['ownership_operation_uncertain', 'ownership_settlement_pending']);
function classify(value) {
  if (!value?.isError) return { outcome: 'applied', receipt: 'upstream_success' };
  const error = value.structuredContent?.error;
  // Unknown errors are uncertain. Only a well-formed HTTP refusal can use
  // the dispatcher's uncertainty decision to release the fence.
  const beforeFetch = new Set(['tool_not_enabled', 'bridge_has_no_capy_key', 'field_not_permitted', 'invalid_arguments',
    'invalid_resource_id', 'assistant_identity_conflict', 'model_check_unavailable', 'delivery_not_permitted']);
  const definite = error && !error.writeMayHaveSucceeded && (beforeFetch.has(error.code) || error.code === 'upstream_http_error'
    && Number.isInteger(error.status) && error.status >= 400 && error.status < 500);
  return { outcome: definite ? 'not_applied' : 'uncertain', receipt: error?.code ?? 'unclassified_response' };
}

// Discarding an unauthorized or unshapable answer must not erase an uncertain write.
// Reuse the ownership classifier: only a definite refusal proves that no write occurred.
const writeWarning = (tool, answer) => !tool.annotations.readOnlyHint && classify(answer).outcome !== 'not_applied'
  ? { writeMayHaveSucceeded: true } : {};

export function guardedCapyTools(env, tools) {
  const guarded = env.OWNERSHIP_ENABLED === 'true';
  return tools.filter(tool => {
    const op = capyOperation(tool.name);
    return projectOperationOffered(env, op) && (!guarded || tool.annotations.readOnlyHint || FENCED.has(op) || CREATES.has(op) || op === 'files.upload');
  }).map(base => {
    const tool = configuredCapyTool(env, base);
    const op = capyOperation(tool.name), fenced = guarded && !tool.annotations.readOnlyHint && FENCED.has(op), creates = guarded && CREATES.has(op);
    const inputSchema = fenced || creates ? { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, bridge_owner: creates ? creationProofSchema : ownershipProofSchema },
      required: [...tool.inputSchema.required ?? [], 'bridge_owner'] } : tool.inputSchema;
    return { ...tool, inputSchema,
      description: tool.description + (env.CAPY_WORK_OVERVIEW_ENABLED === 'true' && ['threads.create','messages.send','messages.sendNow'].includes(op)
        ? ' Check bridge_work_preflight first. Warn before spending if subscription coverage is uncertain or another payer is listed.' : '')
        + (fenced ? ' Requires an explicit resource claim and its current bridge_owner proof; seeing a task does not authorize taking it over.'
        : creates ? ' Requires bridge_owner enrollment and a unique request_id. The new work is atomically assigned to that worker. An uncertain create is never automatically retried.' : ''),
      run: async (e, args, grant, context) => {
        try {
          if (!identityEnabled(e)) return failure('identity_unavailable');
          if (!guarded && !tool.annotations.readOnlyHint) {
            // Turning the feature flag off after ownership has been used is a read-only
            // rollback, never permission to bypass persistent owners or uncertain creates.
            const recorded = await e.DB.prepare(`SELECT
              EXISTS(SELECT 1 FROM ownership_resources) OR
              EXISTS(SELECT 1 FROM ownership_creations WHERE state IN ('admitted','dispatched','uncertain')) AS protected_work`).first();
            if (recorded?.protected_work) return failure('ownership_writes_suspended');
          }
          const { bridge_owner: proof, ...input } = args;
          if (!fenced && !creates && proof !== undefined) return failure('field_not_permitted');
          const crew = op === 'threads.create' && Object.hasOwn(input, 'captainId');
          if (creates && crew) return failure('ownership_creation_parent_not_supported');
          // The model is checked before any ownership intent and before the grant is rechecked,
          // so a sign-in revoked during the catalog read sends nothing.
          if (op === 'threads.create' && (Object.hasOwn(input, 'model') || Object.hasOwn(input, 'machineSize')) && !threadChoiceEnabled(e)) return failure('field_not_permitted');
          const selectsModel = op === 'threads.create' && Object.hasOwn(input, 'model') && !!e.CAPY_API_KEY;
          if (selectsModel) {
            const refused = await checkModel(e, input.model);
            if (refused) return refused;
            context = { ...context, [MODEL_CHECKED]: JSON.stringify(input.model) };
          }
          const preflight = restrictedIdentity(e) || fenced || creates || crew || selectsModel;
          const checked = preflight ? await authorizeCapyOperation(e, op, input) : { args: input, resources: [] };
          let answer;
          if (creates) {
            if (checked.resources.length) return failure('ownership_creation_parent_not_supported');
            answer = await runOwnedCreation(e, grant, proof, { operation: op, args: checked.args, project_id: checked.args.projectId },
              createArgs => tool.run(e, createArgs, grant, context));
          } else if (fenced) {
            if (checked.resources.length !== 1) return failure('ownership_requires_single_resource');
            if (!proof) return failure('ownership_proof_required');
            const execution = await runOwnedMutation(e, grant, proof, checked.resources[0],
              { request_id: proof.request_id, operation: op, input: checked.args },
              () => tool.run(e, checked.args, grant, context), classify);
            if (execution.duplicate) {
              const receipt = execution.ownership;
              if (receipt.state === 'applied') return toolResult({ duplicate: true, ownership: receipt, read_resource_for_current_state: true });
              // A replayed refusal is still a refusal, and a replayed send that may have landed still says so.
              if (receipt.state === 'not_applied') return failure('ownership_operation_not_applied', { operation_id: receipt.operation_id, ownership: receipt, read_resource_for_current_state: true });
              return failure('ownership_operation_pending', { operation_id: receipt.operation_id, state: receipt.state,
                ...(SENT.has(receipt.state) ? { writeMayHaveSucceeded: true } : {}) });
            }
            answer = execution.value;
            if (answer.structuredContent) {
              const data = { ...answer.structuredContent, bridge_ownership: execution.ownership };
              answer = { ...answer, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
            }
          } else {
            // handleMcp has just rechecked this grant before dispatch. Look it up again only when an
            // authorization preflight read Capy since then, so a sign-in revoked during that read sends nothing.
            if (preflight && !await resolveIdentityEnvironment(e, grant)) return failure('identity_unavailable');
            if (!identityEnabled(e)) return failure('identity_unavailable');
            answer = await tool.run(e, checked.args, grant, context);
            if (!await resolveIdentityEnvironment(e, grant) || !identityEnabled(e)) {
              return failure('identity_unavailable', writeWarning(tool, answer));
            }
          }
          try {
            const shaped = await filterCapyResult(e, op, answer);
            // Shaping a restricted answer can read upstream. The grant and its profile are
            // checked once more afterwards, so a sign-in revoked meanwhile receives nothing.
            if (restrictedIdentity(e) && (!await resolveIdentityEnvironment(e, grant) || !identityEnabled(e))) {
              return failure('identity_unavailable', writeWarning(tool, answer));
            }
            return shaped;
          } catch (error) {
            if (error instanceof ProjectAccessError) {
              return failure(error.reason, writeWarning(tool, answer));
            }
            throw error;
          }
        } catch (error) {
          if (error instanceof ProjectAccessError) return failure(error.reason);
          if (error instanceof OwnershipError) return failure(error.reason, { ...(error.operation_id ? { operation_id: error.operation_id } : {}),
            ...(MAY_HAVE_LANDED.has(error.reason) ? { writeMayHaveSucceeded: true } : {}) });
          // An unexpected failure before or after a dispatch never becomes a retry instruction.
          return failure('tool_failed', !tool.annotations.readOnlyHint ? { writeMayHaveSucceeded: true } : {});
        }
      } };
  });
}
