// Trusted deployment configuration selects Capy principals. OAuth approval pins one identity to a
// grant; chat labels, tool arguments, request headers, and MCP metadata never select a principal.
// All profiles share the SAME D1 so token revocation remains authoritative at every SQL fence.
import { readOnlyInstall } from './access-mode.mjs';

const LEGACY = 'legacy', MAX_PROFILES = 8, MAX_PROJECTS = 16, MAX_CONFIG_BYTES = 16_384, MAX_GRANTS = 4096;
const ID = /^[a-z][a-z0-9_]{0,47}$/;
const BINDING = /^[A-Z][A-Z0-9_]{0,63}$/;
const ACTOR = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
export const projectIdPattern = /^project_[A-Za-z0-9_-]{1,120}$/;
// The kind of Capy principal a profile's key acts as: a member ("user") or a Capy service user ("service").
const ACTOR_KINDS = new Set(['user', 'service']);
const actorKind = value => value === undefined ? 'user' : ACTOR_KINDS.has(value) ? value : null;
// Whether an actor Capy reported is the configured principal. Capy reports a member as kind "user", and a service
// user as kind "user" too, with an id that starts "service_" (its published IssueActorEncoded). A "service" kind is
// also accepted, for a service-user profile only, in case Capy reports one that way later.
export const actorMatches = (kind, id, actor) => typeof id === 'string' && id.length > 0 && actor?.id === id &&
  (actor.kind === 'user' || (kind === 'service' && actor.kind === 'service'));
// The agent's name in event subscriptions and payloads. It is operator configuration, bounded here and
// used unchanged in event identities, so a deployed value must never be renamed.
const TARGET = /^[a-z][a-z0-9_-]{0,31}$/;
export const validTarget = value => typeof value === 'string' && TARGET.test(value);
const displayName = target => validTarget(target) ? target[0].toUpperCase() + target.slice(1) : 'Agent';
// Every other setting the Worker reads. A profile's key is read from its binding and the binding is removed from every
// resolved environment, so naming one of these would both use its value as a Capy key and switch the setting off.
// CAPY_API_KEY stays open: it is the legacy profile's own binding.
const RESERVED_BINDINGS = new Set(['DB', 'HITCH_READ_ONLY', 'CAPY_REPORT_CACHE_ENABLED', 'CAPY_THREAD_CHOICE_ENABLED', 'TARGET', 'ACTOR_ID', 'ACTOR_KIND', 'IDENTITY_ID', 'BRIDGE_IDENTITIES_JSON', 'CAPY_PROJECT_IDS',
  'OWNERSHIP_IDENTITY_ID', 'OWNERSHIP_NAMESPACE', 'CAPY_USAGE_SCOPE_JSON', 'SUBSCRIPTION_ENCRYPTION_KEY',
  'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'OWNER_EMAIL', 'CALLBACK_HOSTS', 'WORKSPACE_AGENT_TOKEN',
  'BRIDGE_PROFILE_ENABLED', 'BRIDGE_PROFILE_LABEL', 'BRIDGE_PROFILE_NAME', 'BRIDGE_PROFILE_NAMESPACE', 'BRIDGE_PROFILE_NICKNAME', 'CAPY_EXECUTION_TARGETS_ENABLED',
  'CAPY_WORK_OVERVIEW_ENABLED', 'CAPY_DOCK_READS_ENABLED', 'CAPY_CATCH_UP_ENABLED', 'CAPY_REPORTS_ENABLED',
  'CAPY_OPTIONAL_WRITES', 'CAPY_USAGE_ENABLED', 'CONTINUITY_ENABLED', 'CONTINUITY_V2_WRITES_ENABLED', 'CREW_CONNECTION_DELEGATION_ENABLED',
  'CREW_RENEW_ON_SUBSCRIBE', 'DOT_ROUTING_ENABLED', 'OAUTH_CLIENTS', 'OAUTH_REDIRECT_URIS', 'OPERATOR_CONTACT', 'OWNERSHIP_ENABLED',
  'PRIVACY_NOTICE_URL', 'RESOURCE_PLANNING_ENABLED', 'WORKSPACE_AGENTS_JSON']);
const binding = value => typeof value === 'string' && BINDING.test(value) && !RESERVED_BINDINGS.has(value);
const actor = value => typeof value === 'string' && ACTOR.test(value);
const FIELDS = new Set(['name', 'nickname', 'label', 'credential_binding', 'actor_id', 'actor_kind', 'target', 'project_ids', 'enabled']);
const resolved = new WeakMap();
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
// A display name can go into "[Name · assistant]" labels, so it may not close one early.
const label = value => text(value, 100) && !value.includes(']');
const credential = value => typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(value);
const source = env => resolved.get(env)?.source ?? env;

export const identityId = env => resolved.get(env)?.id ?? (env?.IDENTITY_ID === undefined ? LEGACY
  : typeof env.IDENTITY_ID === 'string' && ID.test(env.IDENTITY_ID) ? env.IDENTITY_ID : null);

// The parsed, validated registry for one exact BRIDGE_IDENTITIES_JSON string. The result depends on that string
// alone, so a changed setting is simply another key and is parsed afresh. Entries are frozen all the way down so no
// caller can change what the next lookup sees. Credentials are never cached: they are read from the Worker
// environment on every lookup. The map is small and bounded; a Worker sees one setting per deployment.
const PARSED = new Map(), MAX_PARSED = 4;
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
};

function registry(env) {
  env = source(env);
  if (!record(env)) return null;
  // The legacy registry is built from several other settings each time and is not cached.
  if (env?.BRIDGE_IDENTITIES_JSON === undefined) {
    return { [LEGACY]: { name: env.BRIDGE_PROFILE_NAME || displayName(env.TARGET), nickname: env.BRIDGE_PROFILE_NICKNAME, label: env.BRIDGE_PROFILE_LABEL === 'true',
      credential_binding: 'CAPY_API_KEY', actor_id: env.ACTOR_ID, actor_kind: env.ACTOR_KIND, target: env.TARGET, project_ids: '*', enabled: true } };
  }
  if (typeof env.BRIDGE_IDENTITIES_JSON !== 'string' || !env.BRIDGE_IDENTITIES_JSON.length || env.BRIDGE_IDENTITIES_JSON.length > MAX_CONFIG_BYTES) return null;
  const configured = env.BRIDGE_IDENTITIES_JSON;
  if (PARSED.has(configured)) return PARSED.get(configured);
  const entries = parseRegistry(configured);
  if (PARSED.size >= MAX_PARSED) PARSED.delete(PARSED.keys().next().value);
  PARSED.set(configured, entries);
  return entries;
}

// A malformed setting is cached as null, so it stays refused without being parsed again.
function parseRegistry(configured) {
  try {
    const entries = JSON.parse(configured);
    if (!record(entries) || !Object.keys(entries).length || Object.keys(entries).length > MAX_PROFILES ||
        !Object.keys(entries).every(id => ID.test(id) && id !== '__proto__' && id !== 'constructor' && id !== 'prototype')) return null;
    // A misspelled field or malformed profile is a configuration error, never a request for wider access.
    for (const profile of Object.values(entries)) {
      if (!record(profile) || Object.keys(profile).some(key => !FIELDS.has(key)) || typeof profile.enabled !== 'boolean' ||
          (profile.label !== undefined && typeof profile.label !== 'boolean')) return null;
      if (!label(profile.name) || (profile.nickname !== undefined && !text(profile.nickname, 100)) ||
          !binding(profile.credential_binding) || !actor(profile.actor_id) || !actorKind(profile.actor_kind) ||
          !validTarget(profile.target)) return null;
      if (profile.project_ids !== '*' && (!Array.isArray(profile.project_ids) || !profile.project_ids.length ||
          profile.project_ids.length > MAX_PROJECTS || !profile.project_ids.every(id => typeof id === 'string' && projectIdPattern.test(id)) ||
          new Set(profile.project_ids).size !== profile.project_ids.length)) return null;
    }
    return deepFreeze(entries);
  } catch { return null; }
}

// Returns server-only configuration without the credential value, or null. A missing secret disables
// that profile; a malformed registry disables every profile. Other valid profiles can remain enabled
// while an intentionally disabled profile waits for its credential binding to be provisioned.
export function resolveProfile(env, id) {
  const root = source(env);
  return configuredProfile(root, registry(root), id);
}

function configuredProfile(root, entries, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  const configured = entries && Object.hasOwn(entries, id) ? entries[id] : null;
  if (!configured || configured.enabled !== true || !label(configured.name) ||
      !binding(configured.credential_binding) || !actor(configured.actor_id) || !actorKind(configured.actor_kind) ||
      !validTarget(configured.target) || !credential(root[configured.credential_binding])) return null;
  const projects = configured.project_ids === '*' ? '*' : Object.freeze([...configured.project_ids]);
  // A profile's own label setting wins; without one it follows BRIDGE_PROFILE_LABEL, which is off unless "true".
  return Object.freeze({ id, name: configured.name, ...(configured.nickname ? { nickname: configured.nickname } : {}),
    label: typeof configured.label === 'boolean' ? configured.label : root.BRIDGE_PROFILE_LABEL === 'true',
    credentialBinding: configured.credential_binding, actorId: configured.actor_id, actorKind: actorKind(configured.actor_kind),
    target: configured.target, projectIds: projects });
}

function profileKey(profile) {
  return JSON.stringify([profile.id, profile.credentialBinding, profile.actorId, profile.actorKind, profile.target,
    profile.projectIds === '*' ? '*' : [...profile.projectIds].sort()]);
}

function environmentForProfile(root, entries, profile) {
  const result = { ...root };
  // An individual tool receives only its selected Capy credential. Other profile credentials are
  // kept in the original Worker environment, reachable here only through the private WeakMap.
  for (const item of Object.values(entries)) if (binding(item.credential_binding)) delete result[item.credential_binding];
  result.CAPY_API_KEY = root[profile.credentialBinding];
  result.ACTOR_ID = profile.actorId;
  result.ACTOR_KIND = profile.actorKind;
  result.TARGET = profile.target;
  result.IDENTITY_ID = profile.id;
  result.OWNERSHIP_IDENTITY_ID = profile.id;
  result.CAPY_PROJECT_IDS = profile.projectIds;
  result.BRIDGE_PROFILE_NAME = profile.name;
  result.BRIDGE_PROFILE_LABEL = profile.label ? 'true' : 'false';
  if (profile.nickname) result.BRIDGE_PROFILE_NICKNAME = profile.nickname;
  else delete result.BRIDGE_PROFILE_NICKNAME;
  if (profile.projectIds !== '*') result.CAPY_USAGE_SCOPE_JSON = JSON.stringify({ mode: 'projects', projectIds: profile.projectIds });
  resolved.set(result, { source: root, id: profile.id, key: profileKey(profile), credential: result.CAPY_API_KEY });
  return result;
}

function currentProfile(env) {
  const saved = resolved.get(env), profile = resolveProfile(env, identityId(env));
  if (!profile) return null;
  if (!saved) {
    // A base environment is usable directly only for its implicit legacy identity. Configured
    // profiles must first be resolved, so arbitrary IDENTITY_ID properties cannot select credentials.
    return env.BRIDGE_IDENTITIES_JSON === undefined && identityId(env) === LEGACY && env.CAPY_PROJECT_IDS === undefined ? profile : null;
  }
  return saved.key === profileKey(profile) && saved.credential === source(env)[profile.credentialBinding] &&
    env.CAPY_API_KEY === saved.credential && env.ACTOR_ID === profile.actorId && env.ACTOR_KIND === profile.actorKind &&
    env.TARGET === profile.target &&
    env.IDENTITY_ID === profile.id && env.OWNERSHIP_IDENTITY_ID === profile.id &&
    JSON.stringify(env.CAPY_PROJECT_IDS) === JSON.stringify(profile.projectIds) ? profile : null;
}

export const identityEnabled = env => currentProfile(env) !== null;
const permitsProject = (profile, id) => profile !== null && typeof id === 'string' && projectIdPattern.test(id) &&
  (profile.projectIds === '*' || profile.projectIds.includes(id));
export const projectAllowed = (env, id) => permitsProject(currentProfile(env), id);

// Scope the validated profile to this synchronous pass. A later lookup must see any change
// to the configured principal, credential or project list while upstream work was pending.
export function filterProjectRows(env, rows, projectId) {
  const profile = currentProfile(env);
  return rows.filter(row => permitsProject(profile, projectId(row)));
}

export function profileKeyStatus(env) {
  const root = source(env);
  return Object.entries(registry(root) ?? {}).filter(([, profile]) => profile.enabled)
    .map(([id, profile]) => ({ id, name: label(profile.name) ? profile.name : id,
      binding: profile.credential_binding, configured: credential(root[profile.credential_binding]) }));
}

export function allIdentityEnvironments(env) {
  const root = source(env), entries = registry(root);
  if (!entries) return [];
  return Object.keys(entries).map(id => configuredProfile(root, entries, id)).filter(Boolean)
    .map(profile => environmentForProfile(root, entries, profile));
}

// Automatic feedback must recognize historical bridge-authored messages even if that
// profile is now disabled or its credential has been removed. Only the validated,
// server-owned registry supplies these actor IDs; display names and message text do not.
// Each entry is { kind, id }: a member and a service user are different principals even if their ids matched.
export function configuredBridgeActors(env) {
  const entries = registry(source(env)), seen = new Map();
  for (const profile of Object.values(entries ?? {})) {
    const kind = actorKind(profile.actor_kind);
    if (kind && actor(profile.actor_id)) seen.set(kind + ':' + profile.actor_id, Object.freeze({ kind, id: profile.actor_id }));
  }
  return Object.freeze([...seen.values()]);
}

// Public health reports fixed configuration labels only, never names, project scopes or keys.
// An intentionally disabled profile is excluded; an enabled profile with a missing credential
// must not disappear from fleet health merely because another profile can still run.
export function identityConfigurationProblems(env) {
  const root = source(env), entries = registry(root);
  if (!entries) return ['identity_configuration_invalid'];
  return Object.entries(entries).some(([id, profile]) => profile.enabled && !configuredProfile(root, entries, id))
    ? ['identity_unavailable'] : [];
}

// Unknown/unmapped grants fail closed, including after the registry is removed. The explicit SQL
// migration preserves existing connections; runtime routing never guesses which identity they own.
export async function resolveIdentityEnvironment(env, grant, now = Date.now()) {
  if (typeof grant !== 'string' || !grant.length || grant.length > 200) return null;
  const root = source(env);
  const row = await root.DB.prepare("SELECT gi.identity_id, MAX(t.expires_at) AS expires_at FROM oauth_grant_identities gi " +
    "JOIN oauth_tokens t ON t.grant_id = gi.grant_id WHERE gi.grant_id = ? AND t.kind IN ('access','refresh') AND t.expires_at > ? GROUP BY gi.identity_id")
    .bind(grant, now).first();
  return row && row.expires_at > Date.now() ? environmentForGrantIdentity(env, row.identity_id) : null;
}

// Only use the identity returned by a live grant lookup, never a client-supplied ID.
export function environmentForGrantIdentity(env, id) {
  if (resolved.has(env) && identityId(env) !== id) return null;
  const root = source(env), entries = registry(root), profile = configuredProfile(root, entries, id);
  return profile ? environmentForProfile(root, entries, profile) : null;
}

const SQL_NOW = "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// Called only after owner authentication (or by an operator's explicit database workflow). The
// browser requesting authorization cannot create or choose this immutable mapping.
// The owner's page also names the request it showed: the write then approves that request and no other, even
// if the code came to stand for a different one in between.
export async function approveIdentity(env, pairingCode, id, now = Date.now(), requestId = null, ownerUntil = Number.MAX_SAFE_INTEGER) {
  if (!resolveProfile(env, id)) return false;
  const root = source(env);
  const [, approved] = await root.DB.batch([
    root.DB.prepare('DELETE FROM oauth_grant_identities WHERE NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = oauth_grant_identities.grant_id) ' +
      'AND NOT EXISTS (SELECT 1 FROM oauth_requests r WHERE r.id = oauth_grant_identities.grant_id) ' +
      'AND NOT EXISTS (SELECT 1 FROM oauth_spent_refresh s WHERE s.grant_id = oauth_grant_identities.grant_id)'),
    // Decide once at write time. An existing mapping must match. A new mapping needs
    // space under the cap and may be inserted only by the transaction that won the update.
    root.DB.prepare(`UPDATE oauth_requests SET approved = 1
      WHERE pairing_code = ? AND approved = 0 AND code_hash IS NULL AND (? IS NULL OR id = ?)
        AND MIN(expires_at, ?) > MAX(?, ${SQL_NOW})
        AND (? = 0 OR (length(id) = 29 AND substr(id, 1, 5) = 'read_' AND id NOT GLOB '*[^A-Za-z0-9_-]*'))
        AND COALESCE((SELECT identity_id = ? FROM oauth_grant_identities WHERE grant_id = oauth_requests.id),
                     (SELECT count(*) FROM oauth_grant_identities) < ?)`)
      .bind(pairingCode, requestId, requestId, ownerUntil, now, Number(readOnlyInstall(root)), id, MAX_GRANTS),
    root.DB.prepare(`INSERT INTO oauth_grant_identities (grant_id, identity_id, approved_at)
      SELECT id, ?, ? FROM oauth_requests WHERE pairing_code = ? AND approved = 1 AND changes() = 1
      ON CONFLICT(grant_id) DO NOTHING`).bind(id, now, pairingCode),
  ]);
  return approved.meta.changes === 1;
}
