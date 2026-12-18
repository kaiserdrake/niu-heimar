import { estimateTokens } from '../usageLimits.js';
import { DEFAULT_AUTOMATION_CONFIG } from './config.js';
import type { HubDatabase } from '../db.js';
import type { AutomationConfig, AutomationLimiter, AutomationStep, TokenLimitScope, TokenSource } from './types.js';

function count(n: number, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError('Invalid token count');
  return n;
}

export function resolveTokenLimit(limiter?: AutomationLimiter, config = DEFAULT_AUTOMATION_CONFIG) {
  if (!limiter?.enabled) return null;
  const { preset = 'medium', scope = 'per_run', dailyMaxTokens } = limiter;
  if (!['per_run', 'daily', 'weekly'].includes(scope)) throw new Error('Invalid token limit scope');
  if (dailyMaxTokens !== undefined) {
    if (scope !== 'per_run') throw new Error('Secondary daily limit requires per_run scope');
    count(dailyMaxTokens, 1000, config.maxCustomTokenLimit);
  }
  const maxTokens = preset === 'custom'
    ? count(limiter.customMaxTokens!, 1000, config.maxCustomTokenLimit)
    : count(config.limiterPresets[preset], 1);
  return { preset, scope, maxTokens, dailyMaxTokens };
}

export function allowZeroTokenCleanup(step: AutomationStep, limiter?: AutomationLimiter): boolean {
  if (limiter?.allowZeroTokenCleanup === false) return false;
  return step.type === 'vault.write_note' || step.type === 'session.stop' || step.type === 'notify.discord';
}

export interface LedgerOptions {
  limiter?: AutomationLimiter;
  config?: AutomationConfig;
  history?: { db: Pick<HubDatabase, 'sumAutomationTokensSince'>; automationId: string; runId?: string };
  now?: Date;
  /** Abort token-consuming work only. Cleanup must use a separate signal. */
  controller?: AbortController;
}

export class RunTokenLedger {
  readonly limit: ReturnType<typeof resolveTokenLimit>;
  readonly priorUsed: number;
  readonly dailyUsed: number;
  readonly controller: AbortController;
  private readonly limiter?: AutomationLimiter;
  private reached: TokenLimitScope | null = null;
  private input = 0;
  private output = 0;
  private exact = false;
  private estimated = false;
  private readonly live = new Map<string, { input: number; output: number }>();

  constructor({ limiter, config, history, now = new Date(), controller = new AbortController() }: LedgerOptions = {}) {
    this.controller = controller;
    this.limiter = limiter;
    this.limit = resolveTokenLimit(limiter, config);
    function prior(days: number) {
      if (!history) throw new Error('Rolling token limits require automation run history');
      const since = new Date(now.getTime() - days * 86400000).toISOString();
      return count(history.db.sumAutomationTokensSince(history.automationId, since, history.runId));
    }
    this.priorUsed = this.limit?.scope === 'weekly' ? prior(7) : this.limit?.scope === 'daily' ? prior(1) : 0;
    this.dailyUsed = this.limit?.dailyMaxTokens === undefined ? 0 : prior(1);
    this.check();
  }

  get tokensIn() { return this.input; }
  get tokensOut() { return this.output; }
  get tokensUsed() { return this.input + this.output; }
  get reachedScope() { return this.reached; }
  get tokenSource(): TokenSource {
    return this.estimated || this.live.size ? (this.exact ? 'mixed' : 'estimated') : 'exact';
  }

  estimatedTotal() { return this.priorUsed + this.tokensUsed; }
  isExceeded() { return this.reached !== null; }
  canStartStep(step: AutomationStep) {
    return !this.isExceeded() || allowZeroTokenCleanup(step, this.limiter);
  }

  private check() {
    if (!this.limit || this.reached) return;
    if (this.estimatedTotal() >= this.limit.maxTokens) this.reached = this.limit.scope;
    else if (this.limit.dailyMaxTokens !== undefined && this.dailyUsed + this.tokensUsed >= this.limit.dailyMaxTokens) {
      this.reached = 'daily';
    }
    // Keep the stop latched even if later exact counts are lower.
    if (this.reached) this.controller.abort(new Error('Token limit reached'));
  }

  /** Replace cumulative streaming estimates per turn, including concurrent fan-out. */
  updateEstimate(turnId: string, prompt: string, streamedText: string) {
    const input = estimateTokens(prompt);
    const output = estimateTokens(streamedText);
    const old = this.live.get(turnId);
    this.input += input - (old?.input ?? 0);
    this.output += output - (old?.output ?? 0);
    this.live.set(turnId, { input, output });
    this.check();
  }

  /** Record a completed turn once. Supply its streaming key to reconcile estimates. */
  recordUsage(tokensIn: number, tokensOut: number, source: 'exact' | 'estimated' = 'exact', turnId?: string) {
    count(tokensIn);
    count(tokensOut);
    const old = turnId === undefined ? undefined : this.live.get(turnId);
    if (turnId !== undefined) this.live.delete(turnId);
    this.input += tokensIn - (old?.input ?? 0);
    this.output += tokensOut - (old?.output ?? 0);
    if (source === 'exact') this.exact = true;
    else this.estimated = true;
    this.check();
  }
}
