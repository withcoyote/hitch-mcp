// Where notifications may be sent: https on an exact host from CALLBACK_HOSTS, default port, no credentials or fragment.
// exact: the address must already be in its normal form; otherwise the normal form is what is kept and used.
export const callbackHosts = env => String(env?.CALLBACK_HOSTS ?? '').split(',').map(v => v.trim()).filter(Boolean);

export function permittedCallback(value, env, { exact = true } = {}) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if ((exact && value !== url.href) || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !callbackHosts(env).includes(url.hostname)) return null;
  return url.href;
}
