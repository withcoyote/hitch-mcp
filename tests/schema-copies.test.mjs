// The schema lives in schema.sql, the root fragments and migrations/. Keep the duplicated paths from drifting apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const statements = path => read(path).split('\n').filter(line => !line.trim().startsWith('--')).join('\n').trim();

test('the compatibility copies in migrations/ match the root fragments the ordered plan selects', () => {
  assert.equal(statements('migrations/0002-ownership.sql'), statements('ownership-schema.sql'));
  assert.equal(statements('migrations/0003-owned-creation.sql'), statements('owned-creation-schema.sql'));
});

test('every table and index a plan fragment creates also exists in a fresh install', () => {
  const objects = sql => {
    const db = new DatabaseSync(':memory:');
    db.exec(read('schema.sql'));
    db.exec(sql);
    return db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(row => row.type + ' ' + row.name);
  };
  const fresh = objects('');
  for (const fragment of ['identities-schema.sql', 'ownership-schema.sql', 'owned-creation-schema.sql', 'work-feedback-schema.sql', 'migrations/0005-indexes.sql', 'migrations/0006-bridge-posts.sql', 'migrations/0007-gateway-log.sql']) {
    assert.deepEqual(objects(read(fragment)), fresh, fragment + ' creates something schema.sql does not');
  }
});
