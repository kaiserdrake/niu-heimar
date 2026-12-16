import type { AgentEdge, AgentNode } from '../types';

export interface AgentBranch {
  agent: AgentNode;
  children: AgentBranch[];
  folded: boolean;
}

const priority = { blocked: 0, error: 0, working: 1, done: 2, idle: 2 };

/** An agent that has run nothing for this long reads as idle. */
export const IDLE_AFTER_MS = 60 * 60 * 1000;

/** Parses hub timestamps (SQLite "YYYY-MM-DD HH:MM:SS" is UTC, or ISO); NaN when unusable. */
function parseTime(value: string | undefined | null): number {
  if (!value) return NaN;
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + 'Z');
}

/**
 * Status to display: working/blocked/error are kept as reported (updated_at only moves when they
 * start or stop, so age says nothing about them); done/idle agents untouched for an hour read idle.
 */
export function effectiveStatus(agent: AgentNode, now: number): AgentNode['status'] {
  if (agent.status !== 'done') return agent.status;
  const at = parseTime(agent.updated_at);
  return Number.isFinite(at) && now - at >= IDLE_AFTER_MS ? 'idle' : 'done';
}

/** Finished = done or idle (after the idle rule). */
export function isFinished(agent: AgentNode, now: number): boolean {
  return priority[effectiveStatus(agent, now)] === 2;
}

/** Number of folded agents in this branch's subtree (the branch itself included when folded). */
export function countFolded(node: AgentBranch): number {
  return (node.folded ? 1 : 0) + node.children.reduce((n, c) => n + countFolded(c), 0);
}

export function buildAgentGraph(agents: AgentNode[], edges: AgentEdge[], now = Date.now()) {
  const nodes = new Map<string, AgentBranch>();
  for (const agent of agents) nodes.set(agent.id, { agent, children: [], folded: false });
  const spawn = new Map(edges.filter(e => e.edge_type === 'spawn').map(e => [e.to_agent_id, e.from_agent_id]));
  const lead = agents.find(a => a.role === 'orchestrator')
    ?? agents.find(a => !a.parent_agent_id && !spawn.has(a.id)) ?? agents[0];
  if (!lead) return { root: null, finished: 0 };
  const root = nodes.get(lead.id)!;
  const parents = new Map<AgentBranch, AgentBranch>();
  for (const node of nodes.values()) {
    if (node === root) continue;
    const a = node.agent;
    let parent = nodes.get(a.parent_agent_id ?? '') ?? nodes.get(spawn.get(a.id) ?? '') ?? root;
    // Break the edge that would close a cycle, retaining the rest of the branch.
    for (let p: AgentBranch | undefined = parent; p; p = parents.get(p)) {
      if (p === node) {
        parent = root;
        break;
      }
    }
    parents.set(node, parent);
    parent.children.push(node);
  }

  // Process children before parents so any active descendant keeps its path visible.
  const queue = [root];
  for (const node of queue) queue.push(...node.children);
  let finished = 0;
  for (const node of queue.reverse()) {
    node.folded = node !== root && isFinished(node.agent, now) && node.children.every(c => c.folded);
    if (node.folded) finished++;
    node.children.sort((a, b) => priority[effectiveStatus(a.agent, now)] - priority[effectiveStatus(b.agent, now)]
      || Number(a.folded) - Number(b.folded));
  }
  return { root, finished };
}
