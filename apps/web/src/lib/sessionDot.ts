import type { AgentNode } from '../types';
import type { SessionAttention } from '../../../hub/src/sessionWaiting';

export function sessionDot(
  attention: SessionAttention[string] | undefined,
  local: { error: boolean; blocked: boolean; running: boolean; recentDone: boolean }
) {
  if (attention?.error || local.error) return { color: 'red', label: 'Error', pulse: false } as const;
  if (attention?.blocked || local.blocked) return { color: 'yellow', label: 'Waiting for input', pulse: true } as const;
  if (attention?.terminated) return { color: 'yellow', label: 'Agent terminated, restart needed', pulse: false } as const;
  if (attention?.waiting) return { color: 'blue', label: `Waiting for ${attention.waiting}...`, pulse: true } as const;
  if (attention?.working || local.running) return { color: 'blue', label: 'Working', pulse: true } as const;
  if (local.recentDone) return { color: 'green', label: 'Recently completed', pulse: false } as const;
  return { color: null, label: 'Idle', pulse: false } as const;
}

export function agentDot(status: AgentNode['status'], waiting?: string) {
  const dot = sessionDot(status === 'idle' && waiting ? { waiting } : undefined, {
    error: status === 'error',
    blocked: status === 'blocked',
    running: status === 'working',
    recentDone: status === 'done',
  });
  return { ...dot, color: dot.color ?? 'gray' } as const;
}
