import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgentGraph, effectiveStatus, IDLE_AFTER_MS, type AgentBranch } from '../src/lib/agentGraph';
import type { AgentNode } from '../src/types';

function agent(id: string, status: AgentNode['status'] = 'working', parent_agent_id: string | null = null): AgentNode {
  return { id, status, parent_agent_id, role: id === 'lead' ? 'orchestrator' : 'worker',
    name: id, herdr_id: id, session_id: 's', provider: 'codex', model: 'm', summary: '', tokens_in: 0, tokens_out: 0 };
}

function ids(node: AgentBranch): string[] {
  return [node.agent.id, ...node.children.flatMap(ids)];
}

test('alerts precede running and finished siblings with stable ties', () => {
  const graph = buildAgentGraph([agent('a'), agent('b', 'done'), agent('lead'), agent('c', 'error'),
    agent('d'), agent('e', 'blocked'), agent('f', 'idle')], []);
  assert.deepEqual(ids(graph.root!), ['lead', 'c', 'e', 'a', 'd', 'b', 'f']);
  assert.equal(graph.finished, 2);
  assert.equal(graph.root!.children[0].folded, false);
});

test('spawn and parent links preserve paths to active descendants, ignoring messages', () => {
  const graph = buildAgentGraph([agent('lead'), agent('a', 'done'), agent('b', 'idle', 'a'),
    agent('c', 'blocked'), agent('d', 'done', 'a'), agent('e', 'idle', 'd')], [
    { id: '1', from_agent_id: 'b', to_agent_id: 'c', edge_type: 'spawn', label: '' },
    { id: '2', from_agent_id: 'c', to_agent_id: 'a', edge_type: 'message', label: '' },
  ]);
  const a = graph.root!.children[0];
  assert.equal(a.folded, false);
  assert.deepEqual(ids(a.children[0]), ['b', 'c']);
  assert.equal(a.children[1].folded, true);
  assert.equal(graph.finished, 2);
});

test('orphans, self-links and cycles remain reachable exactly once', () => {
  const { root } = buildAgentGraph([agent('lead'), agent('a', 'working', 'b'), agent('b', 'working', 'a'),
    agent('c', 'working', 'c'), agent('d', 'working', 'missing')], []);
  assert.deepEqual(ids(root!).sort(), ['a', 'b', 'c', 'd', 'lead']);
  assert.ok(root!.children.some(c => c.agent.id === 'd'));
  assert.equal(buildAgentGraph([], []).root, null);
});

test('done agents untouched for an hour read idle; busy ones never do', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const at = (ms: number, status: AgentNode['status']) =>
    ({ ...agent('x', status), updated_at: new Date(now - ms).toISOString().slice(0, 19).replace('T', ' ') });
  assert.equal(effectiveStatus(at(1000, 'done'), now), 'done');
  assert.equal(effectiveStatus(at(IDLE_AFTER_MS, 'done'), now), 'idle');
  assert.equal(effectiveStatus(at(IDLE_AFTER_MS * 5, 'working'), now), 'working');
  assert.equal(effectiveStatus(at(IDLE_AFTER_MS * 5, 'error'), now), 'error');
  assert.equal(effectiveStatus(agent('x', 'done'), now), 'done');
});

test('stale done agents fold as finished', () => {
  const now = Date.now();
  const old = { ...agent('a', 'done'), updated_at: new Date(now - 2 * IDLE_AFTER_MS).toISOString() };
  const graph = buildAgentGraph([agent('lead'), old], [], now);
  assert.equal(graph.finished, 1);
});
