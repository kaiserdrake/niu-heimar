import type { AgentEdge, AgentNode } from '../types';

export interface AgentBranch {
  agent: AgentNode;
  children: AgentBranch[];
  folded: boolean;
}

const priority = { blocked: 0, error: 0, working: 1, done: 2, idle: 2 };

export function buildAgentGraph(agents: AgentNode[], edges: AgentEdge[]) {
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
    node.folded = node !== root && priority[node.agent.status] === 2 && node.children.every(c => c.folded);
    if (node.folded) finished++;
    node.children.sort((a, b) => priority[a.agent.status] - priority[b.agent.status]
      || Number(a.folded) - Number(b.folded));
  }
  return { root, finished };
}
