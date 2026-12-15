import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';

test('re-syncing an agent keeps last activity; starting and finishing work moves it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-activity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new HubDatabase(dir);
  t.after(() => db.db.close());
  const old = '2000-01-01 00:00:00';
  const run = (status: 'idle' | 'done' | 'working', summary = 'x') =>
    db.upsertAgentRun({
      id: 'a', sessionId: 's', herdrId: 't1', parentAgentId: null, name: 'Main Lead',
      role: 'orchestrator', provider: 'claude', model: 'm', status, summary,
    });
  db.db.prepare('INSERT INTO sessions (id, title, project_id) VALUES (?, ?, ?)').run('s', 'S', 'p');
  run('idle');
  const age = () => db.db.prepare('UPDATE agent_runs SET updated_at = ?').run(old);

  age();
  assert.equal(run('idle', 'Attached to live hc PTY').updated_at, old);
  assert.equal(run('done').updated_at, old);
  assert.equal(run('idle').updated_at, old);
  assert.notEqual(run('working').updated_at, old);
  age();
  assert.equal(run('working', 'still busy').updated_at, old);
  assert.notEqual(run('done').updated_at, old);
});
