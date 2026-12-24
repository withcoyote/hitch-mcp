// Shared read boundary for the four connection-inspection tools.
import { capy, CapyError } from './capy.mjs';
import { identityEnabled, resolveIdentityEnvironment } from './identities.mjs';
import { failure, toolResult } from './results.mjs';

export const fixed = reason => { throw new CapyError(reason); };
export const observationHints = { readOnlyHint: true, destructiveHint: false, openWorldHint: true, idempotentHint: true };

// Recheck between GETs and before returning even a partial observation. The bound
// profile keeps its original principal/credential/scope; a rotation or grant revocation
// while waiting cannot authorize either the next lookup or disclosure of the result.
export function observe(fn) {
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
