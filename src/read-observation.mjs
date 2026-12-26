// Shared read boundary for bounded observations on the approved connection.
import { capy, CapyError } from './capy.mjs';
import { identityEnabled, resolveIdentityEnvironment } from './identities.mjs';
import { failure, toolResult } from './results.mjs';

export const resourceId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/;
export const eventId = /^[A-Za-z0-9_-]{13,26}$/;
export const threadStates = new Set(['working', 'waiting', 'idle', 'failed', 'archived']);

export const fixed = reason => { throw new CapyError(reason); };
export const observationHints = { readOnlyHint: true, destructiveHint: false, openWorldHint: true, idempotentHint: true };

export const observedTime = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

// The current timing settings cannot identify the trigger of a historical run.
export function scheduleEvidence(data) {
  const schedules = Array.isArray(data.triggers) ? data.triggers.filter(t => t?.type === 'schedule')
    .map(t => ({ exactTime: typeof t.exact_time === 'boolean' ? t.exact_time : null })) : null;
  return { schedules, nextRunAt: observedTime(data.nextRunAt),
    disabledReason: ['run_as_unavailable', 'standing_thread_archived'].includes(data.disabledReason) ? data.disabledReason : null };
}

// Recheck between GETs and before returning even a partial observation. The bound
// profile keeps its original principal/credential/scope; a rotation or grant revocation
// while waiting cannot authorize either the next lookup or disclosure of the result.
export function observe(fn, budgetMs = 8000) {
  return async (env, args, grant, context) => {
    const live = async () => {
      if (!identityEnabled(env) || !await resolveIdentityEnvironment(env, grant) || !identityEnabled(env)) fixed('identity_unavailable');
    };
    const deadline = Date.now() + budgetMs;
    const read = async (path, query) => { await live(); return capy(env, path, query, deadline); };
    try {
      const data = await fn(env, args, read, { grant, live, deadline, context });
      await live();
      return toolResult(data);
    } catch (error) {
      if (!(error instanceof CapyError)) return failure('evidence_unavailable');
      const seconds = error.retryAfter;
      return failure(error.reason, error.status === 429 && Number.isInteger(seconds) && seconds > 0 && seconds <= 604800
        ? { retryAfterSeconds: seconds } : {});
    }
  };
}
