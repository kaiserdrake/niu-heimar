import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';

const past = '2020-01-01 01:02:03';

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'niu-archive-'));
  let hub = new HubDatabase(dir);
  t.after(() => {
    hub.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  hub.db.exec("INSERT INTO sessions (id, title, project_id) VALUES ('s', 'test', 'p')");
  return { hub, reopen() {
    hub.db.close();
    return hub = new HubDatabase(dir);
  } };
}

test('archive records the first timestamp until restore', t => {
  const { hub } = fixture(t);
  const archived = hub.updateSessionStatus('s', 'archived')!;
  assert.ok(archived.archived_at);
  assert.equal(archived.archived_at, archived.updated_at);
  hub.db.prepare("UPDATE sessions SET archived_at = ? WHERE id = 's'").run(past);
  assert.equal(hub.updateSessionStatus('s', 'archived')?.archived_at, past);
  assert.equal(hub.updateSessionStatus('s', 'active')?.archived_at, null);
});

test('migration backfills only archived sessions from updated_at', t => {
  const { hub, reopen } = fixture(t);
  hub.db.exec(`
    ALTER TABLE sessions DROP COLUMN archived_at;
    INSERT INTO sessions (id, title, project_id, status, updated_at)
      VALUES ('old', 'legacy', 'p', 'archived', '${past}');
  `);
  const migrated = reopen();
  assert.equal(migrated.getSession('old')?.archived_at, past);
  assert.equal(migrated.getSession('s')?.archived_at, null);
});
