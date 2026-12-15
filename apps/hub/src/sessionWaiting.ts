interface TurnBlock {
  kind: string;
  workerHerdrId?: string;
  pendingTasks?: string[];
}

interface Agent {
  herdr_id: string;
  role?: string;
  status?: string;
  hc_state?: string;
  name?: string;
}

export function latestLeadRun<T extends TurnBlock>(blocks: readonly T[]): T | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind === 'prompt') break;
    if (block.kind === 'run' && !block.workerHerdrId) return block;
  }
}

export function waitingFor(agents: readonly Agent[], run?: TurnBlock, leadId?: string): string | undefined {
  const names = agents
    .filter(a => a.herdr_id !== leadId && a.role !== 'orchestrator' && a.role !== 'orchestrator-parked'
      && (!a.hc_state || a.hc_state === 'live') && (a.status === 'working' || a.status === 'blocked'))
    .map(a => a.name || a.herdr_id);
  return names.join(', ') || run?.pendingTasks?.join(', ') || undefined;
}

export type SessionAttention = Record<string, { waiting?: string; error?: boolean; blocked?: boolean }>;

// A complete replacement snapshot, independent of the browser's selected session or transcript cache.
export function sessionAttention(
  agents: readonly (Agent & { session_id: string; parent_agent_id: string | null; hc_state: string })[],
  runs: ReadonlyMap<string, TurnBlock>
): SessionAttention {
  const sessions = new Map<string, (typeof agents)[number][]>();
  for (const agent of agents) {
    if (agent.role === 'orchestrator-parked' || agent.hc_state !== 'live') continue;
    const group = sessions.get(agent.session_id) ?? [];
    group.push(agent);
    sessions.set(agent.session_id, group);
  }
  const result: SessionAttention = {};
  for (const [sid, group] of sessions) {
    const lead = group.find(a => a.role === 'orchestrator') ?? group.find(a => !a.parent_agent_id);
    if (!lead) continue;
    if (group.some(a => a.status === 'error')) result[sid] = { error: true };
    else if (group.some(a => a.status === 'blocked')) result[sid] = { blocked: true };
    else if (lead.status !== 'working') {
      const waiting = waitingFor(group, runs.get(`${sid}:${lead.herdr_id}`), lead.herdr_id);
      if (waiting) result[sid] = { waiting };
    }
  }
  return result;
}
