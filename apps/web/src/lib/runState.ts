import type { AgentNode } from '../types';

export type ActiveRuns = Record<string, { runId: string; startedAt: number }>;
export interface StatusSnapshot {
  at: number;
  statuses: Record<string, AgentNode['status']>;
}

/**
 * Worker runs (`sub:<worker>`) are reported on their lead's address. They need their own key: sharing
 * the lead's let the first worker to finish also end the lead's run and every other worker's.
 */
function runKey(sid: string, hid: string, runId: string): string {
  return runId.startsWith('sub:') ? `${sid}:${runId}` : `${sid}:${hid}`;
}

export function startRun(runs: ActiveRuns, sid: string, hid: string, runId: string, startedAt: number): ActiveRuns {
  return { ...runs, [runKey(sid, hid, runId)]: { runId, startedAt } };
}

/** Ends one run. A late "done" of an earlier run must not end the one that replaced it. */
export function endRun(runs: ActiveRuns, sid: string, hid: string, runId: string): ActiveRuns {
  const key = runKey(sid, hid, runId);
  if (!runs[key] || (runId && runs[key].runId !== runId)) return runs;
  const next = { ...runs };
  delete next[key];
  return next;
}

/** Applies the hub's status snapshot to the listed agents. Returns the same array when nothing changed. */
export function applyStatuses(agents: AgentNode[], statuses: StatusSnapshot['statuses']): AgentNode[] {
  return agents.some((a) => statuses[a.id] && statuses[a.id] !== a.status)
    ? agents.map((a) => (statuses[a.id] ? { ...a, status: statuses[a.id] } : a))
    : agents;
}

/** An agent list requested before the last snapshot arrived may be older than it. */
export function mergeFetchedAgents(nodes: AgentNode[], requestedAt: number, snapshot: StatusSnapshot): AgentNode[] {
  return snapshot.at >= requestedAt ? applyStatuses(nodes, snapshot.statuses) : nodes;
}
