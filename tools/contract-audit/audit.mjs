import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { generate, METHODS } from '../contract/generate.mjs';

const HTTP = new Set([...METHODS, 'head', 'options', 'trace']);
function resolve(node, document, bodySchema = false) {
  const seen = new Set();
  while (node?.$ref) {
    // In OpenAPI 3.1 a schema's $ref siblings also apply. Resolving only the reference would
    // silently discard additional properties or required fields. Leave composition to review.
    if (bodySchema && Object.keys(node).some(k => !['$ref', 'description', 'summary', 'title', '$comment'].includes(k))) {
      throw new Error('Schema reference siblings require manual review');
    }
    const ref = node.$ref;
    if (!ref.startsWith('#/') || seen.has(ref)) throw new Error(`Unresolved or cyclic reference: ${ref}`);
    seen.add(ref);
    node = ref.slice(2).split('/').reduce((v,k)=>v?.[k.replaceAll('~1','/').replaceAll('~0','~')],document);
    if (!node) throw new Error(`Missing reference: ${ref}`);
  }
  return node;
}
function paramMap(list) {
  const m = new Map();
  for (const p of list) {
    if (!p?.in || !p?.name) throw new Error('Invalid parameter');
    m.set(`${p.in}:${p.name}`, !!p.required || p.in==='path');
  }
  return m;
}
function fields(schema, document, seen = new Set()) {
  if (schema == null) return new Map();
  const s = resolve(schema, document, true);
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Unsupported body schema');
  if (s.type !== undefined && s.type !== 'object') throw new Error('Non-object body requires manual review');
  if (s.properties !== undefined && (!s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties))) throw new Error('Invalid body properties');
  if (s.required !== undefined && (!Array.isArray(s.required) || !s.required.every(k=>typeof k==='string'))) throw new Error('Invalid required fields');
  if (seen.has(s)) throw new Error('Recursive top-level body schema');
  const next = new Set([...seen,s]);
  if (s.oneOf || s.anyOf || s.not || s.if || s.patternProperties) throw new Error('Complex body shape requires manual review');
  const m = new Map();
  for (const part of s.allOf??[]) for (const [k,required] of fields(part,document,next)) m.set(k, (m.get(k)??false)||required);
  const required = new Set(s.required??[]);
  for (const k of Object.keys(s.properties??{})) m.set(k,(m.get(k)??false)||required.has(k));
  for (const k of required) m.set(k,true);
  return m;
}
function difference(oldFields,newFields) {
  return {added:[...newFields.keys()].filter(k=>!oldFields.has(k)).sort(),removed:[...oldFields.keys()].filter(k=>!newFields.has(k)).sort(),newlyRequired:[...newFields].filter(([k,v])=>v&&!oldFields.get(k)).map(([k])=>k).sort(),noLongerRequired:[...oldFields].filter(([k,v])=>v&&newFields.has(k)&&!newFields.get(k)).map(([k])=>k).sort()};
}
function hasChanges(diff){return Object.values(diff).some(a=>a.length)}
const endpoint=(method,path)=>`${method.toUpperCase()} ${path}`;
function indexOld(pinned) {
  if (!Array.isArray(pinned.operations)||!pinned.operations.length) throw new Error('Pinned contract has no operations');
  const index=new Map();
  for (const op of pinned.operations) {
    if (!op.operation_id||!HTTP.has(op.method?.toLowerCase())||!op.path?.startsWith('/')) throw new Error('Invalid pinned operation');
    if(index.has(op.operation_id)) throw new Error(`Duplicate pinned operation ID: ${op.operation_id}`);
    index.set(op.operation_id,op);
  }
  return index;
}
function indexLive(spec){
  if (!spec.openapi||!spec.paths||typeof spec.paths!=='object') throw new Error('Expected an OpenAPI document with paths');
  const index=new Map(), missingIds=[];
  for(const [path,raw] of Object.entries(spec.paths)){
    const item=resolve(raw,spec);
    if (!path.startsWith('/') || !item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid OpenAPI path item');
    for(const [method,op] of Object.entries(item)){
      if(!HTTP.has(method)) continue;
      if(!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('Invalid OpenAPI operation');
      if(!op.operationId){missingIds.push(endpoint(method,path));continue;}
      if(index.has(op.operationId))throw new Error(`Duplicate live operation ID: ${op.operationId}`);
      // Operation-level definitions override matching path-level parameters.
      const parameters=[...(item.parameters??[]),...(op.parameters??[])].map(p=>resolve(p,spec));
      const unsupported = raw.$ref || item.parameters?.length || op.requestBody?.$ref || op.parameters?.some(p => p.$ref);
      index.set(op.operationId, { ...op, method, path, parameters, unsupported });
    }
  }
  if(!index.size)throw new Error('OpenAPI document has no named operations');
  return {index,missingIds};
}
// Use the same pure projection as the release generator, including schema rewrites.
// Only matched operations enter this comparison. No build input or Worker is written.
function project(old, live, spec, fieldPolicy) {
  const paths = {}, rows = ['operation_id,name,category,scope'];
  for (const [id, { path, method }] of live) {
    const before = old.get(id);
    if (!before || !METHODS.has(method)) continue;
    (paths[path] ??= {})[method] = resolve(spec.paths[path], spec)[method];
    // Small standalone audit fixtures can omit the bridge's tool metadata.
    rows.push([id, before.name ?? 'audit', before.category ?? 'audit', before.scope ?? 'audit'].join(','));
  }
  const projected = JSON.parse(generate(JSON.stringify({ ...spec, paths }), rows.join('\n'), undefined, fieldPolicy));
  return { operations: new Map(projected.operations.map(op => [op.operation_id, op])), schemas: projected.schemas };
}

export function audit(pinned, spec, fieldPolicy) {
  const old = indexOld(pinned), { index: live, missingIds } = indexLive(spec);
  const projected = fieldPolicy === undefined ? null : project(old, live, spec, fieldPolicy);
  const added = [], removed = [], changed = [], manualReview = [], policyEffects = [];
  for (const [id, op] of live) {
    if (!old.has(id)) added.push({ id, endpoint: endpoint(op.method, op.path), disposition: 'review; do not expose automatically' });
  }
  for (const [id, before] of old) {
    const after = live.get(id);
    const oldRoute = endpoint(before.method, before.path);
    if (!after) {
      removed.push({ id, endpoint: oldRoute });
      continue;
    }
    const newRoute = endpoint(after.method, after.path);
    try {
      const rb = resolve(after.requestBody, spec);
      const liveBody = rb?.content?.['application/json']?.schema;
      if (rb && !liveBody) throw new Error('Non-JSON or missing request body schema');
      let params = paramMap(after.parameters), props = fields(liveBody, spec);
      const candidate = projected?.operations.get(id);
      if (projected) {
        if (!candidate || after.unsupported) {
          throw new Error('Method, path-level parameters or references outside generator support');
        }
        const projectedParams = paramMap(candidate.parameters);
        const projectedProps = fields(candidate.body, { $defs: projected.schemas });
        const parameters = difference(params, projectedParams), body = difference(props, projectedProps);
        if (hasChanges(parameters) || hasChanges(body)) policyEffects.push({ id, parameters, body });
        params = projectedParams;
        props = projectedProps;
      }
      const parameters = difference(paramMap(before.parameters ?? []), params);
      const body = difference(fields(before.body, projected ? { $defs: pinned.schemas } : pinned), props);
      if (oldRoute !== newRoute || hasChanges(parameters) || hasChanges(body)) {
        changed.push({ id, oldRoute, newRoute, parameters, body });
      } else if (candidate && (!isDeepStrictEqual(before.parameters ?? [], candidate.parameters) ||
          !isDeepStrictEqual(before.body ?? null, candidate.body))) {
        throw new Error('Projected request details differ beyond top-level field names and requiredness');
      }
    } catch (error) {
      manualReview.push({ id, oldRoute, newRoute, reason: error.message });
    }
  }
  const byId = (a, b) => a.id.localeCompare(b.id);
  const report = {
    summary: { pinned: old.size, published: live.size, added: added.length, removed: removed.length,
      changed: changed.length, manualReview: manualReview.length, missingOperationIds: missingIds.length },
    added: added.sort(byId), removed: removed.sort(byId), changed: changed.sort(byId),
    manualReview: manualReview.sort(byId), missingOperationIds: missingIds.sort(),
    limitations: [
      'Compares operation IDs, HTTP routes and top-level request field names and requiredness.',
      projected ? 'Other projected request or referenced schema differences require review. This does not determine compatibility.'
        : 'Raw comparison includes local field-policy effects and does not compare types, nested fields, enums or defaults.',
      'Does not assess responses, auth, semantics or runtime tool gating. New operations are never enabled by this report.',
    ],
  };
  if (projected) {
    const original = pinned.schemas ?? {};
    const names = new Set([...Object.keys(original), ...Object.keys(projected.schemas)]);
    report.changedSchemas = [...names].filter(name => !isDeepStrictEqual(original[name], projected.schemas[name])).sort();
    report.summary.changedSchemas = report.changedSchemas.length;
    report.policyEffects = policyEffects.sort(byId);
  }
  return report;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { values, positionals } = parseArgs({
      options: { check: { type: 'boolean' }, 'field-policy': { type: 'string' } }, allowPositionals: true,
    });
    if (positionals.length !== 2) throw new Error('Usage: node audit.mjs PINNED_CONTRACT.json OPENAPI.json [--field-policy FILE] [--check]');
    const [pinned, published] = positionals.map(path => readFileSync(path));
    const fields = values['field-policy'] === undefined ? undefined : readFileSync(values['field-policy']);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const inputs = { pinnedSha256: hash(pinned), publishedSha256: hash(published) };
    if (fields) inputs.fieldPolicySha256 = hash(fields);
    const report = audit(JSON.parse(pinned), JSON.parse(published), fields?.toString('utf8'));
    console.log(JSON.stringify({ inputs, ...report }, null, 2));
    const findings = ['added', 'removed', 'changed', 'manualReview', 'missingOperationIds', 'changedSchemas'];
    if (values.check && findings.some(key => report.summary[key])) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
