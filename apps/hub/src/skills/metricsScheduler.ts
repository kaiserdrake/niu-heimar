import type { SkillsSyncMetaRow } from '../db.js';
import { redactSecrets } from '../guard.js';
import type { SkillsConfigFile } from './config.js';

export type MetricsFlushReason = 'eod' | 'catchup' | 'manual';

export function formatLocalDate(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseEodMinutes(eodLocalTime: string): number {
  const [hStr, mStr] = eodLocalTime.split(':');
  const h = Number(hStr ?? 23);
  const m = Number(mStr ?? 55);
  return h * 60 + m;
}

export interface EodMetricsSchedulerDeps {
  getConfig: () => SkillsConfigFile;
  getSyncMeta: () => SkillsSyncMetaRow;
  getPendingSummary: () => {
    totalPendingRuns: number;
    totalPendingSuccesses: number;
    oldestPendingAt: string | null;
  };
  onFlush: (reason: MetricsFlushReason) => Promise<void>;
  onSkipNoOp: (todayLocal: string) => void;
  now?: () => Date;
  tickIntervalMs?: number;
}

export class EodMetricsScheduler {
  private readonly deps: EodMetricsSchedulerDeps;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(deps: EodMetricsSchedulerDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.timer) return;
    const intervalMs = this.deps.tickIntervalMs ?? 60_000;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        console.error(
          '[skills-metrics] EOD tick failed:',
          redactSecrets((err as Error)?.message ?? String(err))
        );
      });
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.running) return;
    const cfg = this.deps.getConfig();
    if (!cfg.metricsSync.enabled) return;

    const now = this.deps.now ? this.deps.now() : new Date();
    const todayLocal = formatLocalDate(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const eodMinutes = parseEodMinutes(cfg.metricsSync.eodLocalTime);

    const meta = this.deps.getSyncMeta();
    if (nowMinutes < eodMinutes || meta.last_metrics_flush_date === todayLocal) {
      return;
    }

    const pending = this.deps.getPendingSummary();
    if (pending.totalPendingRuns === 0) {
      this.deps.onSkipNoOp(todayLocal);
      return;
    }

    this.running = true;
    try {
      await this.deps.onFlush('eod');
    } catch (err) {
      console.error(
        '[skills-metrics] EOD flush failed:',
        redactSecrets((err as Error)?.message ?? String(err))
      );
    } finally {
      this.running = false;
    }
  }

  async checkStartupCatchUp(): Promise<void> {
    if (this.running) return;
    const cfg = this.deps.getConfig();
    if (!cfg.metricsSync.enabled || !cfg.metricsSync.catchUpOnStartup) return;

    const pending = this.deps.getPendingSummary();
    if (pending.totalPendingRuns === 0) return;

    const now = this.deps.now ? this.deps.now() : new Date();
    const todayLocal = formatLocalDate(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const eodMinutes = parseEodMinutes(cfg.metricsSync.eodLocalTime);
    const meta = this.deps.getSyncMeta();

    let oldestOnEarlierDay = false;
    if (pending.oldestPendingAt) {
      const oldestDate = new Date(pending.oldestPendingAt);
      if (!Number.isNaN(oldestDate.getTime())) {
        oldestOnEarlierDay = formatLocalDate(oldestDate) < todayLocal;
      }
    }

    const pastEodToday = nowMinutes >= eodMinutes && meta.last_metrics_flush_date !== todayLocal;

    if (!oldestOnEarlierDay && !pastEodToday) return;

    this.running = true;
    try {
      await this.deps.onFlush('catchup');
    } catch (err) {
      console.error(
        '[skills-metrics] Startup catch-up flush failed:',
        redactSecrets((err as Error)?.message ?? String(err))
      );
    } finally {
      this.running = false;
    }
  }
}
