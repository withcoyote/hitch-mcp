// What a project-limited upload records, how attachments read it, and its thirty-day retention.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { FILE_SCOPE_RETAIN_MS, recordFileScopes, verifyFileScopes, pruneFileScopes } from '../src/file-scopes.mjs';

const profile = (DB, IDENTITY_ID) => ({ DB, IDENTITY_ID });

test('file scopes bind one profile and one project, fail closed without the table, and expire after thirty days', async () => {
  const { DB } = environment(), kiwi = profile(DB, 'kiwi_crew'), other = profile(DB, 'other_crew'), now = 1_800_000_000_000;
  assert.equal(await recordFileScopes(kiwi, ['file_a', 'file_b'], 'project_alpha', now), true);
  assert.equal(await recordFileScopes(kiwi, ['file_a'], 'project_alpha', now + 1), true, 'recording the same file for the same project again is harmless');
  assert.equal(await verifyFileScopes(kiwi, ['file_a', 'file_b'], 'project_alpha'), true);
  assert.equal(await verifyFileScopes(kiwi, ['file_a'], 'project_beta'), false);
  assert.equal(await verifyFileScopes(other, ['file_a'], 'project_alpha'), false);
  assert.equal(await verifyFileScopes(kiwi, ['file_unbound'], 'project_alpha'), false);
  assert.equal(await verifyFileScopes(kiwi, [], 'project_alpha'), false);
  assert.equal(await recordFileScopes(kiwi, ['file_a'], 'project_beta', now + 1), false, 'a file binding is not moved to another project');
  assert.equal(await recordFileScopes(other, ['file_a'], 'project_alpha', now + 1), false, 'a file binding is not taken by another profile');
  assert.equal(await verifyFileScopes(kiwi, ['file_a'], 'project_alpha'), true);
  assert.equal(await recordFileScopes(kiwi, ['file_old'], 'project_alpha', now - FILE_SCOPE_RETAIN_MS - 1), true);
  await pruneFileScopes(kiwi, now);
  assert.equal(await verifyFileScopes(kiwi, ['file_old'], 'project_alpha'), false, 'a binding older than thirty days is pruned');
  assert.equal(await verifyFileScopes(kiwi, ['file_a'], 'project_alpha'), true);
  DB.raw.exec('DROP TABLE bridge_file_scopes');
  assert.equal(await recordFileScopes(kiwi, ['file_x'], 'project_alpha'), false, 'a missing table fails closed');
  assert.equal(await verifyFileScopes(kiwi, ['file_a'], 'project_alpha'), false, 'a missing table fails closed');
  await pruneFileScopes(kiwi, now);
});
