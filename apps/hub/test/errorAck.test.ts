import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';
import { sessionAttention } from '../src/sessionWaiting.js';

test('known errors stay quiet only for the current error on that run', t => {
  const dir = mkdtempSync(join(tmpdir(), 'error-ack-'));
  const db = new HubDatabase(dir);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.db.exec("INSERT INTO sessions (id, title, project_id) VALUES ('s', 'test', 'p')");
  const sync = (id: string, status: 'working' | 'error' = 'error') => db.upsertAgentRun({
    id, herdrId: id, sessionId: 's', name: id, status, summary: '',
    parentAgentId: id === 'lead' ? null : 'lead', role: id === 'lead' ? 'orchestrator' : 'worker',
    provider: 'claude', model: 'test',
  });
  const attention = () => sessionAttention(
    db.listAllActiveAgents().map(a => ({ ...a, hc_state: 'live' })), new Map()
  ).s;
  sync('lead');
  assert.deepEqual(attention(), { error: true });
  const ack = db.setErrorAck('lead', true);
  assert.ok(ack?.error_acked_at);
  assert.equal(ack.status, 'error');
  assert.equal(sync('lead').error_acked_at, ack.error_acked_at);
  assert.equal(attention(), undefined);
  sync('worker');
  assert.deepEqual(attention(), { error: true });
  db.setErrorAck('worker', true);
  assert.equal(attention(), undefined);
  db.setErrorAck('lead', false);
  assert.deepEqual(attention(), { error: true });
  db.setErrorAck('lead', true);
  assert.equal(sync('lead', 'working').error_acked_at, null);
  assert.equal(db.setErrorAck('lead', true), undefined);
  sync('lead');
  assert.deepEqual(attention(), { error: true });
  db.deleteAgentRun('worker');
  assert.equal(sync('worker').error_acked_at, null);
});
