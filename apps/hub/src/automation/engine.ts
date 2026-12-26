import { redactSecrets } from '../guard.js';
import { nextCronDate } from './cron.js';
import { allowZeroTokenCleanup, resolveTokenLimit, RunTokenLedger } from './limiter.js';
import {
  dryRunAutomation,
  executeStep,
  isTokenConsumingStep,
  redactObject,
  requiresAgentAccess,
  type StepExecutionDeps,
} from './steps.js';
import type {
  AutomationConfig,
  AutomationEventPayloads,
  AutomationLimiter,
  AutomationRecord,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationStep,
  AutomationTrigger,
  DryRunResult,
} from './types.js';

const MAX_LOG_BYTES = 64 * 1024;
const EVENT_COOLDOWN_MS = 10_000;
const TICK_INTERVAL_MS = 15_000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export class AutomationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutomationConflictError';
  }
}

export class AutomationNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutomationNotFoundError';
  }
}

export interface AutomationServiceDeps extends StepExecutionDeps {
  broadcastEvent: <K extends keyof AutomationEventPayloads>(event: K, payload: AutomationEventPayloads[K]) => void;
}

export interface TriggerRunOptions {
  triggerKind?: AutomationRunRecord['trigger_kind'];
  triggerMeta?: Record<string, unknown>;
  overrides?: Record<string, string>;
  ignoreLimiterOnce?: boolean;
}

interface ActiveRun {
  runId: string;
  automationId: string;
  controller: AbortController;
  promise: Promise<void>;
  onLockPolicy?: AutomationRecord['on_lock_policy'];
  currentStep?: AutomationStep;
}

interface QueuedRun {
  runId: string;
  automationId: string;
  opts: TriggerRunOptions;
}

export function parseTrigger(raw: string): AutomationTrigger {
  try {
    return JSON.parse(raw) as AutomationTrigger;
  } catch {
    return { kind: 'manual' };
  }
}

export function parseSteps(raw: string): AutomationStep[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AutomationStep[]) : [];
  } catch {
    return [];
  }
}

export function parseLimiter(raw: string): AutomationLimiter | undefined {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'enabled' in parsed) {
      return parsed as AutomationLimiter;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function computeNextRunAt(
  trigger: AutomationTrigger,
  defaultTimezone = 'local',
  after = new Date(),
): string | null {
  if (trigger.kind === 'cron') {
    try {
      const tz = trigger.timezone || defaultTimezone || 'local';
      return nextCronDate(trigger.expression, tz, after).toISOString();
    } catch {
      return null;
    }
  }
  if (trigger.kind === 'interval') {
    const mins = Math.max(5, Math.min(10080, trigger.everyMinutes || 60));
    return new Date(after.getTime() + mins * 60_000).toISOString();
  }
  return null;
}

function clipLogs(lines: string[]): string {
  const joined = redactSecrets(lines.join('\n'));
  if (Buffer.byteLength(joined, 'utf8') <= MAX_LOG_BYTES) return joined;
  return joined.slice(0, MAX_LOG_BYTES) + '\n... [truncated]';
}

export class AutomationService {
  private readonly deps: AutomationServiceDeps;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private readonly activeByAutomation = new Map<string, ActiveRun>();
  private readonly activeByRunId = new Map<string, ActiveRun>();
  private readonly queuedByAutomation = new Map<string, QueuedRun>();
  /** Keyed by automation id: at most one run per automation waits for unlock. */
  private readonly deferredRuns = new Map<string, QueuedRun>();
  private readonly globalWaitQueue: Array<() => void> = [];
  private readonly eventCooldowns = new Map<string, number>();
  private activeCount = 0;

  constructor(deps: AutomationServiceDeps) {
    this.deps = deps;
  }

  getConfig(): AutomationConfig {
    return this.deps.config;
  }

  isRunning(automationId: string): boolean {
    return this.activeByAutomation.has(automationId);
  }

  init(): void {
    const recovered = this.deps.db.markInFlightRunsFailedOnBoot();
    if (recovered > 0) {
      console.log(`[automation] Marked ${recovered} interrupted run(s) as failed on boot.`);
    }

    if (!this.deps.config.enabled) return;

    const now = new Date();
    const due = this.deps.db.listDueAutomations(now.toISOString());
    for (const auto of due) {
      const trigger = parseTrigger(auto.trigger_json);
      const next = computeNextRunAt(trigger, this.deps.config.timezone, now);
      if (auto.next_run_at) {
        const advanced = this.deps.db.advanceNextRunAt(auto.id, auto.next_run_at, next);
        if (!advanced) continue;
      }
      if ((trigger.kind === 'cron' || trigger.kind === 'interval') && trigger.catchUp === 'latest') {
        this.triggerRun(auto.id, { triggerKind: 'catchup' }).catch((err) => {
          console.warn(`[automation] Catch-up trigger failed for ${auto.id}:`, err);
        });
      }
    }
  }

  start(): void {
    if (!this.deps.config.enabled) return;
    if (!this.tickTimer) {
      this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
      this.tickTimer.unref();
    }
    if (!this.pruneTimer) {
      this.pruneTimer = setInterval(() => this.pruneHistory(), PRUNE_INTERVAL_MS);
      this.pruneTimer.unref();
    }
  }

  async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    // Drop queued runs first: an aborted run must not start its replacement during shutdown.
    for (const queued of this.queuedByAutomation.values()) {
      this.finishUnstartedRun(queued.runId, 'cancelled', 'Cancelled: hub shutting down');
    }
    this.queuedByAutomation.clear();
    for (const active of this.activeByRunId.values()) {
      active.controller.abort(new Error('Hub shutting down'));
    }
    await Promise.allSettled([...this.activeByRunId.values()].map((a) => a.promise));
  }

  onLock(): void {
    if (!this.deps.isAgentsBlocked()) return;
    for (const active of this.activeByRunId.values()) {
      // A run still waiting for a slot applies its lock policy when it starts.
      if (!active.onLockPolicy) continue;
      if (
        active.onLockPolicy !== 'run_non_agent' ||
        (active.currentStep && requiresAgentAccess(active.currentStep))
      ) {
        active.controller.abort(new Error('Hub screen locked'));
      }
    }
  }

  onUnlock(): void {
    if (this.deps.isAgentsBlocked()) return;
    const deferred = [...this.deferredRuns.values()];
    this.deferredRuns.clear();
    for (const item of deferred) {
      const existing = this.activeByAutomation.get(item.automationId);
      if (!existing) {
        this.launchRun(item.automationId, item.runId, item.opts);
        continue;
      }
      const policy = this.deps.db.getAutomation(item.automationId)?.concurrency_policy;
      // A run aborted by the lock may still be unwinding; the deferred one waits for it.
      if (policy === 'skip' && !existing.controller.signal.aborted) {
        this.finishUnstartedRun(item.runId, 'skipped', 'Skipped: automation is already running');
        continue;
      }
      this.enqueueRun(item);
      if (policy === 'cancel_previous') existing.controller.abort(new Error('Cancelled by newer run'));
    }
  }

  private finishUnstartedRun(runId: string, status: 'cancelled' | 'skipped', summary: string): void {
    this.deps.db.updateAutomationRun(runId, { status, summary, finished_at: new Date().toISOString() });
  }

  /** Holds the run until the active one settles, superseding an older queued run. */
  private enqueueRun(item: QueuedRun): void {
    const prev = this.queuedByAutomation.get(item.automationId);
    if (prev) this.finishUnstartedRun(prev.runId, 'cancelled', 'Superseded by newer queued run');
    this.queuedByAutomation.set(item.automationId, item);
  }

  private deferRun(item: QueuedRun): void {
    const prev = this.deferredRuns.get(item.automationId);
    if (prev) this.finishUnstartedRun(prev.runId, 'cancelled', 'Superseded by newer deferred run');
    this.deferredRuns.set(item.automationId, item);
  }

  handleInternalEvent(
    event: 'research:topic:refreshed' | 'vault:proposal:approved' | 'session:archived',
    payload: Record<string, unknown>,
  ): void {
    if (!this.deps.config.enabled) return;
    const nowMs = Date.now();
    const all = this.deps.db.listAutomations();
    const originAutomationId = typeof payload.originAutomationId === 'string' ? payload.originAutomationId : null;
    const originRunId = typeof payload.originAutomationRunId === 'string' ? payload.originAutomationRunId : null;
    const originRun = originRunId ? this.deps.db.getAutomationRun(originRunId) : null;

    for (const auto of all) {
      if (auto.enabled !== 1) continue;
      const trigger = parseTrigger(auto.trigger_json);
      if (trigger.kind !== 'event' || trigger.event !== event) continue;

      // Origin-run loop guard
      if (originAutomationId === auto.id || (originRun && originRun.automation_id === auto.id)) continue;

      // 10s per-automation cooldown
      const lastFired = this.eventCooldowns.get(auto.id) ?? 0;
      if (nowMs - lastFired < EVENT_COOLDOWN_MS) continue;

      // Filter match
      if (trigger.filter) {
        let matched = true;
        for (const [key, expected] of Object.entries(trigger.filter)) {
          if (expected === '' || expected === undefined) continue;
          if (payload[key] !== expected) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
      }

      this.eventCooldowns.set(auto.id, nowMs);
      this.triggerRun(auto.id, { triggerKind: 'event', triggerMeta: payload }).catch((err) => {
        if (!(err instanceof AutomationConflictError)) {
          console.warn(`[automation] Event trigger failed for ${auto.id}:`, err);
        }
      });
    }
  }

  async triggerRun(automationId: string, opts: TriggerRunOptions = {}): Promise<AutomationRunRecord> {
    const auto = this.deps.db.getAutomation(automationId);
    if (!auto) throw new AutomationNotFoundError(`Automation "${automationId}" not found.`);

    const triggerKind = opts.triggerKind ?? 'manual';
    const existing = this.activeByAutomation.get(automationId);

    if (existing) {
      if (auto.concurrency_policy === 'skip') {
        throw new AutomationConflictError(`Automation "${auto.name}" is already running.`);
      }
      if (auto.concurrency_policy === 'cancel_previous' || auto.concurrency_policy === 'queue') {
        // The replacement launches once `existing` has settled, so the two never overlap.
        const run = this.deps.db.createAutomationRun({
          automation_id: automationId,
          trigger_kind: triggerKind,
          trigger_meta_json: JSON.stringify(redactObject(opts.triggerMeta ?? opts.overrides ?? {})),
          status: 'queued',
        });
        this.enqueueRun({ runId: run.id, automationId, opts });
        if (auto.concurrency_policy === 'cancel_previous') {
          existing.controller.abort(new Error('Cancelled by newer run'));
        }
        return run;
      }
    }

    if (
      auto.concurrency_policy === 'skip' &&
      this.deferredRuns.has(automationId) &&
      this.deps.isAgentsBlocked()
    ) {
      throw new AutomationConflictError(`Automation "${auto.name}" already has a deferred run.`);
    }

    const run = this.deps.db.createAutomationRun({
      automation_id: automationId,
      trigger_kind: triggerKind,
      trigger_meta_json: JSON.stringify(redactObject(opts.triggerMeta ?? opts.overrides ?? {})),
      status: 'queued',
    });

    // Screen lock check at entry
    if (this.deps.isAgentsBlocked()) {
      if (auto.on_lock_policy === 'skip') {
        const finished = this.deps.db.updateAutomationRun(run.id, {
          status: 'skipped',
          summary: 'Skipped because hub screen is locked',
          finished_at: new Date().toISOString(),
        })!;
        return finished;
      }
      if (auto.on_lock_policy === 'defer') {
        this.deferRun({ runId: run.id, automationId, opts });
        return run;
      }
    }

    this.launchRun(automationId, run.id, opts);
    return run;
  }

  cancelRun(runId: string): boolean {
    const active = this.activeByRunId.get(runId);
    if (active) {
      active.controller.abort(new Error('Cancelled by user'));
      return true;
    }
    for (const [autoId, deferred] of this.deferredRuns.entries()) {
      if (deferred.runId === runId) {
        this.deferredRuns.delete(autoId);
        this.finishUnstartedRun(runId, 'cancelled', 'Cancelled while deferred');
        return true;
      }
    }
    for (const [autoId, queued] of this.queuedByAutomation.entries()) {
      if (queued.runId === runId) {
        this.queuedByAutomation.delete(autoId);
        this.deps.db.updateAutomationRun(runId, {
          status: 'cancelled',
          summary: 'Cancelled while queued',
          finished_at: new Date().toISOString(),
        });
        return true;
      }
    }
    return false;
  }

  abortAutomationRuns(automationId: string): void {
    const active = this.activeByAutomation.get(automationId);
    if (active) active.controller.abort(new Error('Automation deleted'));
    this.queuedByAutomation.delete(automationId);
    this.deferredRuns.delete(automationId);
  }

  dryRun(automationId: string, overrides?: Record<string, string>): DryRunResult {
    const auto = this.deps.db.getAutomation(automationId);
    if (!auto) throw new AutomationNotFoundError(`Automation "${automationId}" not found.`);
    return dryRunAutomation(
      {
        id: auto.id,
        name: auto.name,
        domain: auto.domain,
        projectId: auto.project_id,
        trigger: parseTrigger(auto.trigger_json),
        steps: parseSteps(auto.steps_json),
        limiter: parseLimiter(auto.limiter_json),
      },
      overrides,
      this.deps,
    );
  }

  private tick(): void {
    if (!this.deps.config.enabled) return;
    const now = new Date();
    const due = this.deps.db.listDueAutomations(now.toISOString());
    for (const auto of due) {
      if (!auto.next_run_at) continue;
      const trigger = parseTrigger(auto.trigger_json);
      const next = computeNextRunAt(trigger, this.deps.config.timezone, now);
      const advanced = this.deps.db.advanceNextRunAt(auto.id, auto.next_run_at, next);
      if (!advanced) continue;
      this.triggerRun(auto.id, { triggerKind: 'schedule' }).catch((err) => {
        if (!(err instanceof AutomationConflictError)) {
          console.warn(`[automation] Scheduled run failed for ${auto.id}:`, err);
        }
      });
    }
  }

  private pruneHistory(): void {
    try {
      const removed = this.deps.db.pruneOldAutomationRuns(this.deps.config.runHistoryRetentionDays);
      if (removed > 0) console.log(`[automation] Pruned ${removed} old automation run(s).`);
    } catch (err) {
      console.warn('[automation] Failed to prune old runs:', err);
    }
  }

  /** Resolves false, without taking a slot, when the run is aborted while waiting. */
  private acquireGlobalSlot(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    if (this.activeCount < this.deps.config.maxConcurrentRuns) {
      this.activeCount++;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        this.activeCount++;
        resolve(true);
      };
      const onAbort = () => {
        const index = this.globalWaitQueue.indexOf(grant);
        if (index >= 0) this.globalWaitQueue.splice(index, 1);
        resolve(false);
      };
      this.globalWaitQueue.push(grant);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private releaseGlobalSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.globalWaitQueue.shift();
    if (next) next();
  }

  private clearActiveRun(automationId: string, runId: string): void {
    if (this.activeByAutomation.get(automationId)?.runId === runId) {
      this.activeByAutomation.delete(automationId);
    }
    this.activeByRunId.delete(runId);
  }

  private launchRun(automationId: string, runId: string, opts: TriggerRunOptions): void {
    const controller = new AbortController();
    const promise = this.executeRun(automationId, runId, opts, controller).finally(() => {
      this.clearActiveRun(automationId, runId);

      // Drain per-automation queue if present
      const queued = this.queuedByAutomation.get(automationId);
      if (queued && !this.activeByAutomation.has(automationId)) {
        this.queuedByAutomation.delete(automationId);
        this.launchRun(queued.automationId, queued.runId, queued.opts);
      }
    });

    const active: ActiveRun = { runId, automationId, controller, promise };
    this.activeByAutomation.set(automationId, active);
    this.activeByRunId.set(runId, active);
  }

  private async executeRun(
    automationId: string,
    runId: string,
    opts: TriggerRunOptions,
    runController: AbortController,
  ): Promise<void> {
    const granted = await this.acquireGlobalSlot(runController.signal);
    const startedMs = Date.now();
    if (!granted) {
      this.finishUnstartedRun(runId, 'cancelled', 'Run cancelled');
      this.clearActiveRun(automationId, runId);
      this.deps.broadcastEvent('automation:run:done', {
        automationId,
        runId,
        status: 'cancelled',
        hasChanges: false,
        limitReached: false,
        totalTokensIn: 0,
        totalTokensOut: 0,
        summary: 'Run cancelled',
        durationMs: 0,
      });
      return;
    }
    try {
      const auto = this.deps.db.getAutomation(automationId);
      if (!auto) return;

      const activeEntry = this.activeByRunId.get(runId);
      if (activeEntry) activeEntry.onLockPolicy = auto.on_lock_policy;

      // Re-check screen lock at execution entry (honors policy for queued runs)
      if (this.deps.isAgentsBlocked()) {
        if (auto.on_lock_policy === 'skip') {
          const finishedAt = new Date().toISOString();
          this.deps.db.updateAutomationRun(runId, {
            status: 'skipped',
            summary: 'Skipped because hub screen is locked',
            finished_at: finishedAt,
          });
          this.clearActiveRun(auto.id, runId);
          this.deps.broadcastEvent('automation:run:done', {
            automationId: auto.id,
            runId,
            status: 'skipped',
            hasChanges: false,
            limitReached: false,
            totalTokensIn: 0,
            totalTokensOut: 0,
            summary: 'Skipped because hub screen is locked',
            durationMs: Date.now() - startedMs,
          });
          return;
        }
        if (auto.on_lock_policy === 'defer') {
          this.deferRun({ runId, automationId, opts });
          return;
        }
      }

      const trigger = parseTrigger(auto.trigger_json);
      const steps = parseSteps(auto.steps_json);
      const limiter = opts.ignoreLimiterOnce ? undefined : parseLimiter(auto.limiter_json);
      const now = new Date();
      const timezone = trigger.kind === 'cron' && trigger.timezone ? trigger.timezone : this.deps.config.timezone || 'local';

      const ledgerController = new AbortController();
      runController.signal.addEventListener('abort', () => ledgerController.abort(runController.signal.reason), { once: true });

      const ledger = new RunTokenLedger({
        limiter,
        config: this.deps.config,
        history: { db: this.deps.db, automationId: auto.id, runId },
        now,
        controller: ledgerController,
      });

      const resolvedLimit = resolveTokenLimit(limiter, this.deps.config);
      const startedAt = now.toISOString();

      this.deps.db.updateAutomationRun(runId, {
        status: 'running',
        started_at: startedAt,
        token_limit_preset: resolvedLimit?.preset ?? null,
        token_limit_scope: resolvedLimit?.scope ?? null,
        token_limit_max: resolvedLimit?.maxTokens ?? null,
        token_limit_prior_used: ledger.priorUsed,
      });

      this.deps.broadcastEvent('automation:run:start', {
        automationId: auto.id,
        runId,
        triggerKind: opts.triggerKind ?? 'manual',
        startedAt,
        tokenLimitMax: resolvedLimit?.maxTokens,
        tokenLimitPreset: resolvedLimit?.preset,
        tokenLimitScope: resolvedLimit?.scope,
        priorWindowTokens: ledger.priorUsed,
      });

      const stepsOutput: Record<string, unknown> = {};
      let hasChanges = false;
      let anyFailed = false;
      let limitReachedNotified = false;
      let limitReachedStepId: string | null = null;
      let runError: string | null = null;

      // Pre-create step run rows
      const stepRows = steps.map((step, index) =>
        this.deps.db.createAutomationStepRun({
          run_id: runId,
          step_id: step.id,
          step_index: index,
          step_name: step.name,
          step_type: step.type,
          status: 'pending',
        }),
      );

      const emitLimitReached = (stepId: string | null, cleanupRunning: boolean) => {
        if (limitReachedNotified || !resolvedLimit) return;
        limitReachedNotified = true;
        limitReachedStepId = stepId;
        this.deps.broadcastEvent('automation:limit:reached', {
          automationId: auto.id,
          runId,
          stepId,
          preset: resolvedLimit.preset,
          scope: resolvedLimit.scope,
          tokensUsed: ledger.estimatedTotal(),
          tokenLimitMax: resolvedLimit.maxTokens,
          cleanupRunning,
        });
      };

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const stepRow = stepRows[i];

        if (runController.signal.aborted) {
          this.deps.db.updateAutomationStepRun(stepRow.id, { status: 'cancelled', finished_at: new Date().toISOString() });
          continue;
        }

        if (step.enabled === false) {
          this.deps.db.updateAutomationStepRun(stepRow.id, { status: 'skipped', finished_at: new Date().toISOString() });
          continue;
        }

        if (step.condition === 'on_previous_change' && !hasChanges) {
          this.deps.db.updateAutomationStepRun(stepRow.id, {
            status: 'skipped',
            logs_text: 'Skipped: no previous step reported changes.',
            finished_at: new Date().toISOString(),
          });
          this.deps.broadcastEvent('automation:step:updated', {
            automationId: auto.id,
            runId,
            stepId: step.id,
            stepIndex: i,
            status: 'skipped',
            runTokensUsed: ledger.tokensUsed,
            runTokenLimit: resolvedLimit?.maxTokens,
          });
          continue;
        }

        // Screen lock check for run_non_agent policy
        if (this.deps.isAgentsBlocked() && requiresAgentAccess(step)) {
          this.deps.db.updateAutomationStepRun(stepRow.id, {
            status: 'skipped',
            logs_text: 'Skipped: hub screen is locked (agentsBlocked=true).',
            finished_at: new Date().toISOString(),
          });
          this.deps.broadcastEvent('automation:step:updated', {
            automationId: auto.id,
            runId,
            stepId: step.id,
            stepIndex: i,
            status: 'skipped',
            runTokensUsed: ledger.tokensUsed,
            runTokenLimit: resolvedLimit?.maxTokens,
          });
          continue;
        }

        // Checkpoint 1 & 2: Pre-run / Pre-step token limiter gate
        if (ledger.isExceeded()) {
          const canCleanup = allowZeroTokenCleanup(step, limiter);
          emitLimitReached(step.id, canCleanup);
          if (!canCleanup) {
            this.deps.db.updateAutomationStepRun(stepRow.id, {
              status: 'skipped',
              logs_text: `Skipped: token limit reached (${ledger.estimatedTotal()} / ${resolvedLimit?.maxTokens ?? 0}).`,
              finished_at: new Date().toISOString(),
            });
            this.deps.broadcastEvent('automation:step:updated', {
              automationId: auto.id,
              runId,
              stepId: step.id,
              stepIndex: i,
              status: 'skipped',
              runTokensUsed: ledger.tokensUsed,
              runTokenLimit: resolvedLimit?.maxTokens,
            });
            continue;
          }
        }

        const stepStartMs = Date.now();
        this.deps.db.updateAutomationStepRun(stepRow.id, {
          status: 'running',
          started_at: new Date(stepStartMs).toISOString(),
        });
        this.deps.broadcastEvent('automation:step:updated', {
          automationId: auto.id,
          runId,
          stepId: step.id,
          stepIndex: i,
          status: 'running',
          runTokensUsed: ledger.tokensUsed,
          runTokenLimit: resolvedLimit?.maxTokens,
        });

        // Cleanup steps use runController.signal so they are NOT aborted by ledgerController
        const stepSignal = isTokenConsumingStep(step) ? ledgerController.signal : runController.signal;
        if (activeEntry) activeEntry.currentStep = step;

        try {
          const res = await executeStep(
            step,
            {
              automationId: auto.id,
              automationName: auto.name,
              domain: auto.domain,
              projectId: auto.project_id,
              runId,
              timezone,
              now,
              stepsOutput,
              runMeta: { ...(opts.triggerMeta ?? {}), ...(opts.overrides ?? {}) },
              ledger,
              signal: stepSignal,
            },
            this.deps,
          );

          const durationMs = Date.now() - stepStartMs;
          stepsOutput[step.id] = res.output;
          if (res.hasChanges) hasChanges = true;

          const stepStatus = res.limitReached ? 'limit_reached' : 'succeeded';
          if (res.limitReached) emitLimitReached(step.id, limiter?.allowZeroTokenCleanup !== false);

          this.deps.db.updateAutomationStepRun(stepRow.id, {
            status: stepStatus,
            input_json: JSON.stringify(redactObject(res.inputPreview)),
            output_json: JSON.stringify(redactObject(res.output)),
            logs_text: clipLogs(res.logs),
            provider: res.provider ?? null,
            model: res.model ?? null,
            tokens_in: res.tokensIn,
            tokens_out: res.tokensOut,
            token_source: res.tokenSource,
            duration_ms: durationMs,
            finished_at: new Date().toISOString(),
          });

          this.deps.db.updateAutomationRun(runId, {
            total_tokens_in: ledger.tokensIn,
            total_tokens_out: ledger.tokensOut,
            token_source: ledger.tokenSource,
          });

          this.deps.broadcastEvent('automation:step:updated', {
            automationId: auto.id,
            runId,
            stepId: step.id,
            stepIndex: i,
            status: stepStatus,
            tokensIn: res.tokensIn,
            tokensOut: res.tokensOut,
            runTokensUsed: ledger.tokensUsed,
            runTokenLimit: resolvedLimit?.maxTokens,
            durationMs,
          });
        } catch (err) {
          const durationMs = Date.now() - stepStartMs;
          const isLimitAbort = ledger.isExceeded() && !runController.signal.aborted;
          const isCancelled = runController.signal.aborted;
          const errMsg = redactSecrets(err instanceof Error ? err.message : String(err));
          const stepStatus = isCancelled ? 'cancelled' : isLimitAbort ? 'limit_reached' : 'failed';

          if (isLimitAbort) emitLimitReached(step.id, limiter?.allowZeroTokenCleanup !== false);

          this.deps.db.updateAutomationStepRun(stepRow.id, {
            status: stepStatus,
            error: isLimitAbort ? `Token limit reached (${ledger.estimatedTotal()} / ${resolvedLimit?.maxTokens ?? 0})` : errMsg,
            duration_ms: durationMs,
            finished_at: new Date().toISOString(),
          });

          this.deps.broadcastEvent('automation:step:updated', {
            automationId: auto.id,
            runId,
            stepId: step.id,
            stepIndex: i,
            status: stepStatus,
            runTokensUsed: ledger.tokensUsed,
            runTokenLimit: resolvedLimit?.maxTokens,
            durationMs,
            error: errMsg,
          });

          if (isCancelled) break;
          if (isLimitAbort) continue;

          anyFailed = true;
          runError = errMsg;
          if (!step.continueOnError) break;
        } finally {
          if (activeEntry) activeEntry.currentStep = undefined;
        }
      }

      const durationMs = Date.now() - startedMs;
      let finalStatus: AutomationRunStatus;
      if (runController.signal.aborted) {
        finalStatus = 'cancelled';
      } else if (ledger.isExceeded()) {
        finalStatus = 'limit_reached';
      } else if (anyFailed) {
        finalStatus = hasChanges ? 'partial' : 'failed';
      } else {
        finalStatus = 'succeeded';
      }

      const summary =
        finalStatus === 'limit_reached'
          ? `Stopped — token limit reached (${ledger.estimatedTotal().toLocaleString()} / ${(resolvedLimit?.maxTokens ?? 0).toLocaleString()} · ${resolvedLimit?.preset ?? 'custom'})`
          : finalStatus === 'cancelled'
            ? 'Run cancelled'
            : finalStatus === 'failed'
              ? `Failed: ${runError ?? 'Unknown error'}`
              : finalStatus === 'partial'
                ? `Completed with errors: ${runError ?? ''}`
                : hasChanges
                  ? 'Completed with updates'
                  : 'Completed (no changes)';

      const finishedAt = new Date().toISOString();
      this.deps.db.updateAutomationRun(runId, {
        status: finalStatus,
        has_changes: hasChanges ? 1 : 0,
        summary: redactSecrets(summary),
        error: runError,
        total_tokens_in: ledger.tokensIn,
        total_tokens_out: ledger.tokensOut,
        token_source: ledger.tokenSource,
        limit_reached: ledger.isExceeded() ? 1 : 0,
        limit_reached_step_id: limitReachedStepId,
        duration_ms: durationMs,
        finished_at: finishedAt,
      });

      const unreadIncrement = finalStatus === 'failed' || finalStatus === 'partial' ? 1 : 0;
      this.deps.db.updateAutomation(auto.id, {
        last_run_at: finishedAt,
        last_run_status: finalStatus,
        last_run_id: runId,
        unread_failures: auto.unread_failures + unreadIncrement,
      });

      this.clearActiveRun(auto.id, runId);
      this.deps.broadcastEvent('automation:run:done', {
        automationId: auto.id,
        runId,
        status: finalStatus,
        hasChanges,
        limitReached: ledger.isExceeded(),
        totalTokensIn: ledger.tokensIn,
        totalTokensOut: ledger.tokensOut,
        tokenLimitMax: resolvedLimit?.maxTokens,
        summary: redactSecrets(summary),
        durationMs,
        error: runError ?? undefined,
      });

      // Notify policy
      const shouldNotify =
        auto.notify_policy === 'always' ||
        (auto.notify_policy === 'on_error' && (finalStatus === 'failed' || finalStatus === 'partial' || finalStatus === 'limit_reached')) ||
        (auto.notify_policy === 'on_change' && hasChanges);

      if (shouldNotify) {
        const workDetails = process.env.DISCORD_WORK_DETAILS === '1';
        const title = auto.domain === 'WORK' && !workDetails ? `WORK Automation (${auto.id})` : `Automation: ${auto.name}`;
        const body = auto.domain === 'WORK' && !workDetails
          ? `Status: ${finalStatus} (${durationMs}ms)`
          : `${summary} (${durationMs}ms, ${ledger.tokensUsed.toLocaleString()} tokens)`;
        await this.deps.discord.postBrief({ title, summary: body, source: `automation:${auto.id}`, domain: auto.domain });
      }
    } catch (err) {
      const durationMs = Date.now() - startedMs;
      const errMsg = redactSecrets(err instanceof Error ? err.message : String(err));
      const finishedAt = new Date().toISOString();
      const summary = `Failed: ${errMsg}`;
      this.deps.db.updateAutomationRun(runId, {
        status: 'failed',
        summary,
        error: errMsg,
        duration_ms: durationMs,
        finished_at: finishedAt,
      });
      const auto = this.deps.db.getAutomation(automationId);
      if (auto) {
        this.deps.db.updateAutomation(auto.id, {
          last_run_at: finishedAt,
          last_run_status: 'failed',
          last_run_id: runId,
          unread_failures: auto.unread_failures + 1,
        });
      }
      this.clearActiveRun(automationId, runId);
      this.deps.broadcastEvent('automation:run:done', {
        automationId,
        runId,
        status: 'failed',
        hasChanges: false,
        limitReached: false,
        totalTokensIn: 0,
        totalTokensOut: 0,
        summary,
        durationMs,
        error: errMsg,
      });
    } finally {
      this.releaseGlobalSlot();
    }
  }
}
