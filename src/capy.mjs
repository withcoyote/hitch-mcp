// Read-only calls to Capy's REST API with the agent's key.
import { boundedText } from './crypto.mjs';

const BASE = 'https://api.capy.ai/api/v1', TIMEOUT_MS = 10_000, MAX_BYTES = 2_000_000;

// reason is a fixed label, safe to log and to show in bridge_status.
export class CapyError extends Error {
  constructor(reason, status = null, retryAfter = null) { super(reason); this.reason = reason; this.status = status; this.retryAfter = retryAfter; }
}

const REASONS = { 401: 'capy_unauthorized', 403: 'capy_forbidden', 404: 'capy_not_found', 429: 'capy_rate_limited' };

export async function capyResponse(env, path, query, signal, accept) {
  const url = new URL(BASE + path);
  for (const [key, value] of Object.entries(query)) if (value != null) url.searchParams.set(key, value);
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + env.CAPY_API_KEY, Accept: accept }, redirect: 'manual', signal });
  if (response.status === 200) return response;
  await response.body?.cancel();
  throw new CapyError(REASONS[response.status] ?? (response.status >= 500 ? 'capy_unavailable' : 'capy_refused'),
    response.status, Number(response.headers.get('Retry-After')) || null);
}

// deadline is when the scan this call belongs to must stop: no call starts after it or runs past it.
export async function capy(env, path, query = {}, deadline = Infinity) {
  const left = deadline - Date.now();
  if (left <= 0) throw new CapyError('scan_out_of_time');
  const signal = AbortSignal.timeout(Math.min(TIMEOUT_MS, left));
  const timeout = () => new CapyError((signal.aborted ? left <= TIMEOUT_MS : Date.now() >= deadline) ? 'scan_out_of_time' : 'capy_unreachable');
  let text;
  try {
    const response = await capyResponse(env, path, query, signal, 'application/json');
    text = await boundedText(response, MAX_BYTES);
  } catch (error) { throw error instanceof CapyError ? error : timeout(); }
  try { return JSON.parse(text ?? ''); } catch { throw new CapyError(text === null ? 'capy_response_too_large' : 'capy_response_unreadable'); }
}
