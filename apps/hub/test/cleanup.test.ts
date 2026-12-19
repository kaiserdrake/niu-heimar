import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { cleanupAllAgentsAndTasks } from '../src/cleanup.js';
import { HubDatabase } from '../src/db.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'niu-cleanup-'));
  const db = new HubDatabase(dir);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.db.exec(`
    INSERT INTO sessions (id,title,project_id) VALUES ('a','A','p'),('b','B','p'),('old','Old','p');
    UPDATE sessions SET status='archived' WHERE id='old';
    INSERT INTO agent_runs (id,session_id,herdr_id,name,role,provider,model,status) VALUES
      ('1','a','tracked','x','worker','claude','test','working'),
      ('2','b','other','x','worker','claude','test','waiting'),
      ('3','old','old','x','worker','claude','test','blocked'),
      ('4','a','idle','x','worker','claude','test','idle');
  `);
  const auto = db.createAutomation({ name: 'test', trigger_json: '{}' });
  for (const status of ['queued', 'running', 'succeeded'] as const) {
    db.createAutomationRun({
      id: status, automation_id: auto.id, trigger_kind: 'event', status,
      trigger_meta_json: JSON.stringify({ sessionId: status === 'running' ? 'a' : 'b' }),
    });
  }
  const actions: string[] = [];
  const deps = {
    db,
    terminals: { closeSession(id: string) { actions.push('close ' + id); } },
    wikiJobs: { pause() { actions.push('pause'); } },
    automationService: {
      cancelRun(id: string) {
        actions.push('cancel ' + id);
        db.updateAutomationRun(id, { status: 'cancelled' });
        return true;
      },
    },
    herdr: {
      async listTerminals(all: boolean) {
        assert.equal(all, true);
        return ['tracked', 'other', 'labeled', 'orphan'].map(address => ({
          address, state: 'live', labels: address === 'labeled' ? { session: 'a' } : {} as Record<string, string>,
        }));
      },
      async killTerminal(id: string) { actions.push('kill ' + id); return true; },
      async removeTerminal(id: string) { actions.push('remove ' + id); return true; },
    },
  };
  return { db, deps, actions };
}

test('cleanup stops active work and removes orphan terminals', async t => {
  const { db, deps, actions } = fixture(t);
  assert.deepEqual(await cleanupAllAgentsAndTasks(deps), {
    mode: 'hub', dryRun: false, stoppedAutomations: 2, closedPtys: 2, killedTerminals: 4,
    removedTerminals: 4, updatedAgents: 2, errors: [],
  });
  assert.ok(actions.includes('pause'));
  assert.ok(actions.includes('remove orphan'));
  assert.ok(!actions.includes('close old'));
  assert.equal(db.findAgentByHerdrId('tracked')?.status, 'done');
  assert.equal(db.findAgentByHerdrId('old')?.status, 'blocked');
  assert.equal(db.findAgentByHerdrId('idle')?.status, 'idle');
  assert.equal(db.getAutomationRun('running')?.error, 'Stopped by host cleanup');
  assert.equal(db.getAutomationRun('queued')?.status, 'failed');
  assert.equal(db.getAutomationRun('succeeded')?.status, 'succeeded');
});

test('dry run reports planned operations without mutations', async t => {
  const { db, deps, actions } = fixture(t);
  assert.deepEqual(await cleanupAllAgentsAndTasks(deps, { dryRun: true, includeUnlabeled: false }), {
    mode: 'hub', dryRun: true, stoppedAutomations: 2, closedPtys: 2, killedTerminals: 3,
    removedTerminals: 3, updatedAgents: 2, errors: [],
  });
  assert.deepEqual(actions, []);
  assert.equal(db.findAgentByHerdrId('tracked')?.status, 'working');
  assert.equal(db.getAutomationRun('running')?.status, 'running');
});

test('session cleanup uses labels and tracked addresses without stopping unrelated jobs', async t => {
  const { db, deps, actions } = fixture(t);
  const result = await cleanupAllAgentsAndTasks(deps, { sessionId: 'a' });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(actions, [
    'cancel running', 'close a', 'kill tracked', 'remove tracked', 'kill labeled', 'remove labeled',
  ]);
  assert.equal(db.getAutomationRun('queued')?.status, 'queued');
  assert.equal(db.findAgentByHerdrId('other')?.status, 'waiting');
  assert.equal(result.updatedAgents, 1);
});
