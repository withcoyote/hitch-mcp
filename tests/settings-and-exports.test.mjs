// Every setting the Worker reads is documented for the operator, and helpers kept only for tests stay out of the source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// Settings the Worker derives for one profile from BRIDGE_IDENTITIES_JSON; an operator never sets them.
const DERIVED = new Set(['IDENTITY_ID', 'CAPY_PROJECT_IDS', 'OWNERSHIP_IDENTITY_ID']);

test('every setting the Worker reads is named in the operator documentation', () => {
  const read_ = new Set();
  for (const file of readdirSync(new URL('../src', import.meta.url))) {
    for (const [, name] of read('src/' + file).matchAll(/\b(?!Number\.|Date\.|Math\.|JSON\.)[a-z][A-Za-z]*\.([A-Z][A-Z0-9_]{2,})\b/g)) read_.add(name);
  }
  const docs = ['INSTALL.md', 'SECURITY.md', 'README.md', 'wrangler.example.jsonc',
    ...readdirSync(new URL('../docs', import.meta.url)).filter(file => file.endsWith('.md')).map(file => 'docs/' + file)].map(read).join('\n');
  const missing = [...read_].filter(name => !DERIVED.has(name) && !docs.includes(name)).sort();
  assert.deepEqual(missing, []);
});

test('helpers with no caller outside their module are not exported', async () => {
  const unused = {
    'identities.mjs': ['configuredBridgeActorIds'],
    'crew-connection-delegation.mjs': ['revokeConnectionDelegation', 'connectionWorkerStatus', 'listConnectionJobs', 'getConnectionJob',
      'enqueueConnectionJob', 'claimConnectionJob', 'renewConnectionLease', 'finishConnectionJob'],
    'crypto.mjs': ['b64'],
    'ownership.mjs': ['settleOwnedMutation'],
    'deliveries.mjs': ['callbackPermitted'],
  };
  for (const [file, names] of Object.entries(unused)) {
    const exported = Object.keys(await import('../src/' + file));
    assert.deepEqual(names.filter(name => exported.includes(name)), [], file);
  }
  assert.doesNotMatch(read('src/profile.mjs'), /BRIDGE_PROFILE_NAMESPACE/);
});
