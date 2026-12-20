import { setTimeout as delay } from 'node:timers/promises';
import type { AutomationService } from './automation/engine.js';
import type { HubDatabase } from './db.js';
import type { HcTerminalInfo } from './herdr.js';
import type { TerminalManager } from './terminal.js';

interface Options {
  sessionId?: string;
  dryRun?: boolean;
  includeUnlabeled?: boolean;
  includePtys?: boolean;
}

type CleanupTerminal = Pick<HcTerminalInfo, 'address' | 'labels' | 'state' | 'parent'>;

// Build the whole tree before selecting targets. Children can precede their parents.
function protectedPtys(snapshot: CleanupTerminal[]) {
  const protectedIds = new Set<string>();
  const children = new Map<string, string[]>();
  for (const { address, labels, parent } of snapshot) {
    if (labels && ('niu.pty' in labels || ('herdr.space' in labels && !labels.session))) {
      protectedIds.add(address);
    }
    if (parent) {
      const siblings = children.get(parent) ?? [];
      siblings.push(address);
      children.set(parent, siblings);
    }
  }
  // Set iteration visits newly added descendants once, even with cyclic parent links.
  for (const id of protectedIds) {
    for (const child of children.get(id) ?? []) protectedIds.add(child);
  }
  return protectedIds;
}

interface Dependencies {
  db: Pick<HubDatabase, 'db'>;
  herdr: {
    listTerminals(all: boolean, strict: boolean): Promise<CleanupTerminal[]>;
    killTerminal(address: string): Promise<boolean>;
    removeTerminal(address: string): Promise<boolean>;
  };
  terminals: Pick<TerminalManager, 'closeSession'>;
  automationService?: Partial<Pick<AutomationService, 'cancelRun' | 'onLock' | 'isRunning'>>;
  wikiJobs?: { pause(): void };
  emitEvent?: (event: string, payload: unknown) => void;
  log?: unknown;
}

const reason = 'Stopped by host cleanup';
const active = "status IN ('working','waiting','blocked','queued')";

export function cleanupAllAgentsAndTasks(deps: Dependencies, opts: Options = {}) {
  return cleanup('hub', deps, opts);
}

export function cleanupOffline(deps: Pick<Dependencies, 'herdr'> & Partial<Pick<Dependencies, 'db'>>, opts: Options) {
  return cleanup('offline', deps, opts);
}

async function cleanup<M extends 'hub' | 'offline'>(
  mode: M, deps: Partial<Dependencies> & Pick<Dependencies, 'herdr'>,
  { sessionId, dryRun = false, includeUnlabeled = true, includePtys = false }: Options,
) {
  if (sessionId !== undefined && !sessionId?.trim()) throw new Error('Invalid session ID');
  const { herdr, terminals, automationService: service, wikiJobs } = deps;
  const db = deps.db?.db;
  const result = {
    dryRun, mode, stoppedAutomations: 0, closedPtys: 0, killedTerminals: 0,
    removedTerminals: 0, updatedAgents: 0, errors: [] as string[],
  };
  async function attempt<T>(action: string, fn: () => T | Promise<T>) {
    try {
      const value = await fn();
      if (value === false) throw new Error('command failed');
      return value;
    } catch (err) {
      result.errors.push(`${action}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!dryRun && !sessionId && wikiJobs) await attempt('Pause wiki jobs', () => wikiJobs.pause());
  // Runs have no session column. Only cancel explicitly attributed runs in scoped mode.
  const runs = await attempt('List automations', () => db?.prepare(
    `SELECT id, automation_id FROM automation_runs WHERE status IN ('queued','running')
     AND (? IS NULL OR CASE WHEN json_valid(trigger_meta_json)
       THEN coalesce(json_extract(trigger_meta_json,'$.sessionId'),json_extract(trigger_meta_json,'$.session_id')) = ? END)
     ORDER BY status`
  ).all(sessionId ?? null, sessionId ?? null) as { id: string; automation_id: string }[] | undefined) ?? [];
  const pending = new Set<string>();
  if (!dryRun && service) {
    if (service.cancelRun) {
      // Cancel queued work first so completion cannot launch its successor.
      for (const run of runs) {
        await attempt(`Cancel ${run.id}`, () => {
          if (service.cancelRun!(run.id)) pending.add(run.automation_id);
        });
      }
    } else if (!sessionId) await attempt('Stop automations', () => service.onLock?.());
  }

  const scope = sessionId ? 'id = ?' : "status != 'archived'";
  const params = sessionId ? [sessionId] : [];
  if (terminals && db) {
    const sessions = await attempt('List sessions', () => db.prepare(
      `SELECT id FROM sessions WHERE ${scope}`
    ).all(...params)) ?? [];
    for (const { id } of sessions) {
      if (dryRun || await attempt(`Close PTY ${id}`, () => {
        terminals.closeSession(String(id));
        return true;
      })) result.closedPtys++;
    }
  }

  const snapshot = await attempt('List terminals', async () => {
    const terms = await herdr.listTerminals(true, true);
    // Compact hc ls rows have no labels and must never count as unowned terminals.
    if (terms.some(t => !t.labels || typeof t.labels !== 'object')) throw new Error('Missing hc terminal labels');
    return terms;
  }) ?? [];
  const exempt = includePtys === true ? undefined : protectedPtys(snapshot);
  const tracked = (sessionId || !includeUnlabeled) && db ? await attempt('Find tracked terminals', () =>
    db.prepare('SELECT session_id FROM agent_runs WHERE herdr_id = ? ORDER BY updated_at DESC LIMIT 1')) : undefined;
  for (const { address, labels, state } of snapshot) {
    if (exempt?.has(address)) continue;
    const owner = labels?.session || tracked?.get(address)?.session_id;
    if (sessionId ? owner !== sessionId : !includeUnlabeled && !owner) continue;
    if (state !== 'finished' && (dryRun || await attempt(`Kill ${address}`, () => herdr.killTerminal(address)))) {
      result.killedTerminals++;
    }
    if (dryRun || await attempt(`Remove ${address}`, () => herdr.removeTerminal(address))) result.removedTerminals++;
  }

  // The engine writes 'cancelled' while unwinding. Let it finish before recording failure.
  const deadline = Date.now() + 5000;
  while (service?.isRunning && [...pending].some(id => service.isRunning!(id))) {
    if (Date.now() >= deadline) {
      result.errors.push('Timed out waiting for automation cancellation');
      break;
    }
    await delay(50);
  }
  if (db) {
    await attempt('Update automations', () => {
      if (dryRun) {
        result.stoppedAutomations = runs.length;
        return;
      }
      const fail = db.prepare(`UPDATE automation_runs SET status='failed', summary=?, error=?, finished_at=?
        WHERE id=? AND status IN ('running','queued','cancelled')`);
      for (const { id } of runs) {
        result.stoppedAutomations += Number(fail.run(reason, reason, new Date().toISOString(), id).changes);
      }
    });
    await attempt('Update agents', () => {
      const where = `${active} AND session_id IN (SELECT id FROM sessions WHERE ${scope})`;
      result.updatedAgents = dryRun
        ? Number(db.prepare(`SELECT count(*) AS n FROM agent_runs WHERE ${where}`).get(...params)?.n)
        : Number(db.prepare(`UPDATE agent_runs SET status='done', summary=?, updated_at=datetime('now')
            WHERE ${where}`).run(reason, ...params).changes);
    });
  }
  return result;
}
