import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { cleanupAllAgentsAndTasks, cleanupOffline } from '../src/cleanup.js';

function fixture() {
  const terminal = (address: string, labels: Record<string, string>, parent?: string, state = 'live') =>
    ({ address, labels, parent, state });
  const snapshot = [
    terminal('grandchild', { session: 'a' }, 'child'),
    terminal('child', {}, 'pty'),
    terminal('pty', { 'niu.pty': 'p', session: 'a' }),
    terminal('space', { 'herdr.space': 's' }, undefined, 'finished'),
    terminal('space-child', {}, 'space'),
    terminal('agent', { 'herdr.space': 's', session: 'a' }),
    terminal('orphan', {}),
  ];
  const actions: string[] = [];
  const herdr = {
    async listTerminals() { return snapshot; },
    async killTerminal(id: string) { actions.push('kill ' + id); return true; },
    async removeTerminal(id: string) { actions.push('remove ' + id); return true; },
  };
  return { herdr, actions };
}

test('offline cleanup spares PTYs, sessionless spaces and their entire trees', async () => {
  const { herdr, actions } = fixture();
  const result = await cleanupOffline({ herdr }, {});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(actions, ['kill agent', 'remove agent', 'kill orphan', 'remove orphan']);
});

test('hub dry run excludes protected kills and removals', async t => {
  const { herdr, actions } = fixture();
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE automation_runs (id, automation_id, status, trigger_meta_json);
    CREATE TABLE sessions (id, status);
    CREATE TABLE agent_runs (session_id, status);
  `);
  const result = await cleanupAllAgentsAndTasks({
    herdr, db: { db },
    terminals: { closeSession() { throw new Error('unexpected close'); } },
  }, { dryRun: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.killedTerminals, 2);
  assert.equal(result.removedTerminals, 2);
  assert.deepEqual(actions, []);
});

test('session scoping cannot override protection, and opt-in still respects scope', async () => {
  const { herdr, actions } = fixture();
  await cleanupOffline({ herdr }, { sessionId: 'a' });
  assert.deepEqual(actions, ['kill agent', 'remove agent']);
  const result = await cleanupOffline({ herdr }, { sessionId: 'a', includePtys: true });
  assert.equal(result.killedTerminals, 3);
  assert.equal(result.removedTerminals, 3);
});

test('explicit opt-in includes both trees and removes finished terminals without killing them', async () => {
  const { herdr, actions } = fixture();
  const result = await cleanupOffline({ herdr }, { includePtys: true });
  assert.equal(result.killedTerminals, 6);
  assert.equal(result.removedTerminals, 7);
  assert.ok(actions.includes('remove space'));
  assert.ok(!actions.includes('kill space'));
});

test('cleanup fails closed on hc ls summaries that omit labels', async () => {
  const { herdr, actions } = fixture();
  const summary = { address: 't1', state: 'live', where: 'Dev / Shell', agent: 'zsh' };
  // @ts-expect-error Exercise the actual CLI shape despite the bridge's declared labels.
  herdr.listTerminals = async () => [summary];
  const result = await cleanupOffline({ herdr }, {});
  assert.match(result.errors[0], /Missing hc terminal labels/);
  assert.deepEqual(actions, []);
});
