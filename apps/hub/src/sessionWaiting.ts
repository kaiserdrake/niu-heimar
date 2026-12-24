interface TurnBlock {
  kind: string;
  workerHerdrId?: string;
  pendingTasks?: string[];
}

interface Agent {
  error_acked_at?: string | null;
  herdr_id: string;
  role?: string;
  status?: string;
  hc_state?: string;
  name?: string;
}

export function isUnackedError(agent: Pick<Agent, 'status' | 'error_acked_at'>): boolean {
  return agent.status === 'error' && !agent.error_acked_at;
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

/**
 * The recorded status no longer matches what the terminal reports. idle and done are the same resting
 * state, and a CLI that reports no status at all is tracked by its screen instead.
 */
export function statusDrifted(recorded: string, live: string, reported: boolean): boolean {
  const rest = (s: string) => (s === 'done' ? 'idle' : s);
  return reported && rest(recorded) !== rest(live);
}

/** A worker card's status. Its "done" event is lost when the hub restarts or the socket drops, so the worker decides. */
export function workerRunStatus(
  run: { status?: string; startedAt?: number },
  worker: { status?: string } | undefined,
  now = Date.now()
): string | undefined {
  if (run.status !== 'running' || worker?.status === 'working' || worker?.status === 'blocked') return run.status;
  // A worker that was just spawned may not be listed, or may still be idle.
  if (now - (run.startedAt ?? 0) < 15_000) return run.status;
  return worker?.status === 'error' ? 'error' : 'done';
}

export type SessionAttention = Record<string, { waiting?: string; error?: boolean; blocked?: boolean; working?: boolean; terminated?: boolean }>;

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
  for (const agent of agents) {
    // Not when another lead is running in the same session.
    if (agent.role === 'orchestrator' && agent.hc_state === 'lost'
      && !sessions.get(agent.session_id)?.some(a => a.role === 'orchestrator')) {
      result[agent.session_id] = { terminated: true };
    }
  }
  for (const [sid, group] of sessions) {
    const lead = group.find(a => a.role === 'orchestrator') ?? group.find(a => !a.parent_agent_id);
    if (!lead) continue;
    if (group.some(isUnackedError)) result[sid] = { error: true };
    else if (group.some(a => a.status === 'blocked')) result[sid] = { blocked: true };
    else {
      // A lead blocked on `hc wait` still reports "working"; the session is waiting regardless.
      const waiting = waitingFor(group, runs.get(`${sid}:${lead.herdr_id}`), lead.herdr_id);
      if (waiting) result[sid] = { waiting };
      // Turns typed in the terminal or started by a worker's report emit no run:start, so the browser
      // cannot tell that a session it is not showing is working.
      else if (lead.status === 'working') result[sid] = { working: true };
    }
  }
  return result;
}
