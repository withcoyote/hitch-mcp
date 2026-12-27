// The server creates the request ID before showing the owner its permissions.
// It becomes the immutable grant ID and survives token refresh. Legacy IDs are
// 24 random characters. A longer, tagged ID keeps all 144 random bits.
const READ_GRANT = /^read_[A-Za-z0-9_-]{24}$/;
export const readOnlyInstall = env => env?.HITCH_READ_ONLY !== undefined && env.HITCH_READ_ONLY !== 'false';
export const readOnlyGrant = grant => READ_GRANT.test(grant);
export const readOnly = (env, grant) => readOnlyInstall(env) || readOnlyGrant(grant);
export const accessMode = (env, grant) => readOnly(env, grant) ? 'read_only' : 'writes_enabled';
