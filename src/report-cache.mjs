import { open, seal } from './crypto.mjs';
import { loadPosition, positionKey, savePosition } from './read-positions.mjs';

// An unchanged checkpoint should still work at the next weekly review.
export const REPORT_TTL = 14 * 86400000;
export const MAX_PLAIN = 768 * 1024;
export const MAX_SEALED = 1050000;

// The storage layer sees an opaque identifier and authenticated ciphertext.
// Expiry is checked inside the envelope too, independent of filesystem dates.
export function reportCache({ keyFor, secret, load, save, live, started = Date.now() }) {
  const stats = { hits:0, saved:0, rejected:0, unavailable:0, tooLarge:0 };
  return {
    stats,
    async get(scope) {
      await live?.();
      const key = await keyFor(scope);
      let row;
      try { row = await load(key, started); } catch { stats.unavailable++; return null; }
      if (!row?.available) { stats.unavailable++; return null; }
      if (row.value == null) return null;
      try {
        if (typeof row.value !== 'string' || row.value.length > MAX_SEALED) throw Error();
        const [at, value] = JSON.parse(await open(row.value, secret, key));
        if (!Number.isSafeInteger(at) || at > started || started - at >= REPORT_TTL) throw Error();
        return value;
      } catch { stats.rejected++; return null; }
    },
    async put(scope, value) {
      await live?.();
      const key = await keyFor(scope);
      try {
        const plain = JSON.stringify([started, value]);
        if (plain.length > MAX_PLAIN || new TextEncoder().encode(plain).length > MAX_PLAIN) {
          stats.tooLarge++;
          return;
        }
        const sealed = await seal(plain, secret, key);
        if (await save(key, sealed, started, REPORT_TTL)) stats.saved++;
        else stats.unavailable++;
      } catch { stats.unavailable++; }
    }
  };
}

export function workerReportCache(env, { grant, live }) {
  return reportCache({
    live, secret:env.SUBSCRIPTION_ENCRYPTION_KEY,
    keyFor:scope => positionKey(env, grant, 'report-v1', scope),
    load:(...args) => loadPosition(env.DB, ...args),
    save:(...args) => savePosition(env.DB, ...args)
  });
}
