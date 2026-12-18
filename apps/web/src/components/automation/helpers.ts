import type {
  Automation,
  AutomationConcurrencyPolicy,
  AutomationLimiter,
  AutomationNotifyPolicy,
  AutomationOnLockPolicy,
  AutomationRun,
  AutomationRunStatus,
  AutomationStep,
  AutomationStepRun,
  AutomationStepStatus,
  AutomationStepType,
  AutomationTrigger,
  DomainName,
  TokenLimitPreset,
  TokenLimitScope,
} from '../../types';
import type { ThemeTokens } from '../../theme';

export const DEFAULT_LIMITER_PRESETS: Record<Exclude<TokenLimitPreset, 'custom'>, number> = {
  low: 50_000,
  medium: 200_000,
  high: 750_000,
};

export const DEFAULT_MAX_CUSTOM_TOKEN_LIMIT = 10_000_000;

export function safeJsonParse<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeAutomation(raw: Automation): {
  id: string;
  name: string;
  description: string;
  domain?: DomainName;
  projectId: string | null;
  enabled: boolean;
  trigger: AutomationTrigger;
  steps: AutomationStep[];
  limiter: AutomationLimiter;
  concurrencyPolicy: AutomationConcurrencyPolicy;
  onLockPolicy: AutomationOnLockPolicy;
  notifyPolicy: AutomationNotifyPolicy;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: AutomationRunStatus | null;
  lastRunId: string | null;
  unreadFailures: number;
  running: boolean;
  windowTokensUsed: number;
  createdAt: string;
  updatedAt: string;
} {
  const trigger: AutomationTrigger =
    raw.trigger ??
    safeJsonParse<AutomationTrigger>(raw.trigger_json, { kind: 'manual' });
  const steps: AutomationStep[] =
    Array.isArray(raw.steps)
      ? raw.steps
      : safeJsonParse<AutomationStep[]>(raw.steps_json, []);
  const rawLimiter =
    raw.limiter ??
    safeJsonParse<Partial<AutomationLimiter>>(raw.limiter_json, {});
  const limiter: AutomationLimiter = {
    enabled: Boolean(rawLimiter?.enabled),
    preset: rawLimiter?.preset ?? 'medium',
    customMaxTokens: rawLimiter?.customMaxTokens,
    scope: rawLimiter?.scope ?? 'per_run',
    dailyMaxTokens: rawLimiter?.dailyMaxTokens,
    allowZeroTokenCleanup: rawLimiter?.allowZeroTokenCleanup !== false,
  };

  return {
    id: raw.id,
    name: raw.name || 'Untitled Automation',
    description: raw.description || '',
    domain: raw.domain,
    projectId: raw.projectId ?? raw.project_id ?? null,
    enabled: Boolean(raw.enabled),
    trigger,
    steps,
    limiter,
    concurrencyPolicy: raw.concurrencyPolicy ?? raw.concurrency_policy ?? 'skip',
    onLockPolicy: raw.onLockPolicy ?? raw.on_lock_policy ?? 'run_non_agent',
    notifyPolicy: raw.notifyPolicy ?? raw.notify_policy ?? 'on_error',
    nextRunAt: raw.nextRunAt ?? raw.next_run_at ?? null,
    lastRunAt: raw.lastRunAt ?? raw.last_run_at ?? null,
    lastRunStatus: raw.lastRunStatus ?? raw.last_run_status ?? null,
    lastRunId: raw.lastRunId ?? raw.last_run_id ?? null,
    unreadFailures: Number(raw.unreadFailures ?? raw.unread_failures ?? 0),
    running: Boolean(raw.running || (raw.lastRunStatus ?? raw.last_run_status) === 'running'),
    windowTokensUsed: Number(
      raw.windowTokensUsed ??
        raw.limiterSummary?.windowTokensUsed ??
        raw.limiterSummary?.windowUsed ??
        raw.limiterSummary?.priorWindowTokens ??
        0
    ),
    createdAt: raw.createdAt ?? raw.created_at ?? '',
    updatedAt: raw.updatedAt ?? raw.updated_at ?? '',
  };
}

export type NormalizedAutomation = ReturnType<typeof normalizeAutomation>;

export function normalizeRun(raw: AutomationRun) {
  const tokensIn = Number(raw.totalTokensIn ?? raw.total_tokens_in ?? 0);
  const tokensOut = Number(raw.totalTokensOut ?? raw.total_tokens_out ?? 0);
  const priorUsed = Number(raw.tokenLimitPriorUsed ?? raw.token_limit_prior_used ?? 0);
  const limitMaxRaw = raw.tokenLimitMax ?? raw.token_limit_max;
  const limitMax = typeof limitMaxRaw === 'number' && limitMaxRaw > 0 ? limitMaxRaw : null;
  const scope = (raw.tokenLimitScope ?? raw.token_limit_scope ?? null) as TokenLimitScope | null;
  const effectiveTokensUsed =
    scope === 'daily' || scope === 'weekly' ? priorUsed + tokensIn + tokensOut : tokensIn + tokensOut;

  return {
    id: raw.id,
    automationId: raw.automationId ?? raw.automation_id ?? '',
    automationName: raw.automationName ?? raw.automation_name ?? '',
    domain: raw.domain,
    triggerKind: raw.triggerKind ?? raw.trigger_kind ?? 'manual',
    status: raw.status,
    dryRun: Boolean(raw.dryRun ?? raw.dry_run),
    hasChanges: Boolean(raw.hasChanges ?? raw.has_changes),
    summary: raw.summary || '',
    error: raw.error ?? null,
    tokensIn,
    tokensOut,
    runTokensTotal: tokensIn + tokensOut,
    effectiveTokensUsed,
    tokenSource: raw.tokenSource ?? raw.token_source ?? 'exact',
    tokenLimitPreset: (raw.tokenLimitPreset ?? raw.token_limit_preset ?? null) as TokenLimitPreset | null,
    tokenLimitScope: scope,
    tokenLimitMax: limitMax,
    tokenLimitPriorUsed: priorUsed,
    limitReached: Boolean(raw.limitReached ?? raw.limit_reached) || raw.status === 'limit_reached',
    limitReachedStepId: raw.limitReachedStepId ?? raw.limit_reached_step_id ?? null,
    durationMs: Number(raw.durationMs ?? raw.duration_ms ?? 0),
    startedAt: raw.startedAt ?? raw.started_at ?? '',
    finishedAt: raw.finishedAt ?? raw.finished_at ?? null,
    steps: raw.steps,
  };
}

export type NormalizedRun = ReturnType<typeof normalizeRun>;

export function normalizeStepRun(raw: AutomationStepRun) {
  const input = raw.input ?? safeJsonParse<Record<string, unknown>>(raw.input_json, {});
  const output = raw.output ?? safeJsonParse<Record<string, unknown>>(raw.output_json, {});
  const tokensIn = Number(raw.tokensIn ?? raw.tokens_in ?? 0);
  const tokensOut = Number(raw.tokensOut ?? raw.tokens_out ?? 0);
  return {
    id: raw.id,
    runId: raw.runId ?? raw.run_id ?? '',
    stepId: raw.stepId ?? raw.step_id ?? '',
    stepIndex: Number(raw.stepIndex ?? raw.step_index ?? 0),
    stepName: raw.stepName ?? raw.step_name ?? raw.stepId ?? raw.step_id ?? 'Step',
    stepType: (raw.stepType ?? raw.step_type ?? 'agent.run') as AutomationStepType,
    status: raw.status,
    input,
    output,
    logsText: raw.logsText ?? raw.logs_text ?? '',
    provider: raw.provider ?? null,
    model: raw.model ?? null,
    tokensIn,
    tokensOut,
    totalTokens: tokensIn + tokensOut,
    tokenSource: raw.tokenSource ?? raw.token_source ?? 'exact',
    durationMs: Number(raw.durationMs ?? raw.duration_ms ?? 0),
    error: raw.error ?? null,
    startedAt: raw.startedAt ?? raw.started_at ?? null,
    finishedAt: raw.finishedAt ?? raw.finished_at ?? null,
  };
}

export type NormalizedStepRun = ReturnType<typeof normalizeStepRun>;

export function formatTokensCompact(n: number | null | undefined): string {
  if (!n || n <= 0) return '0';
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return `${v >= 10 ? Math.round(v) : Number(v.toFixed(1))}M`;
  }
  if (n >= 1_000) {
    const v = n / 1_000;
    return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}K`;
  }
  return String(Math.round(n));
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export function formatNextRunRelative(iso?: string | null, nowMs = Date.now()): string {
  if (!iso) return 'Manual';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMs = ts - nowMs;
  if (diffMs <= 0) return 'Due now';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `in ${hrs}h ${remMins}m` : `in ${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `in ${days}d ${remHrs}h` : `in ${days}d`;
}

export function resolveLimiterMaxTokens(
  limiter: AutomationLimiter | null | undefined,
  presets: Record<Exclude<TokenLimitPreset, 'custom'>, number> = DEFAULT_LIMITER_PRESETS
): number | null {
  if (!limiter || !limiter.enabled) return null;
  if (limiter.preset === 'custom') {
    return typeof limiter.customMaxTokens === 'number' && limiter.customMaxTokens > 0
      ? limiter.customMaxTokens
      : null;
  }
  return presets[limiter.preset] ?? DEFAULT_LIMITER_PRESETS.medium;
}

export function getLimiterBadgeLabel(
  limiter: AutomationLimiter | null | undefined,
  presets: Record<Exclude<TokenLimitPreset, 'custom'>, number> = DEFAULT_LIMITER_PRESETS
): string | null {
  if (!limiter || !limiter.enabled) return null;
  const max = resolveLimiterMaxTokens(limiter, presets);
  const presetName =
    limiter.preset === 'low'
      ? 'Low'
      : limiter.preset === 'medium'
        ? 'Med'
        : limiter.preset === 'high'
          ? 'High'
          : 'Custom';
  return max ? `${presetName} ${formatTokensCompact(max)}` : presetName;
}

export function getBudgetBarColor(used: number, limit: number, limitReached: boolean, t: ThemeTokens): string {
  if (limitReached) return t.red;
  if (limit <= 0) return t.blue;
  const ratio = used / limit;
  if (ratio >= 0.9) return t.red;
  if (ratio >= 0.75) return t.yellow;
  return t.blue;
}

export function getRunStatusStyle(
  status: AutomationRunStatus | AutomationStepStatus | null | undefined,
  t: ThemeTokens
): { label: string; color: string; bg: string } {
  switch (status) {
    case 'running':
      return { label: 'Running', color: t.blue, bg: `${t.blue}20` };
    case 'queued':
      return { label: 'Queued', color: t.cyan, bg: `${t.cyan}20` };
    case 'pending':
      return { label: 'Pending', color: t.textMuted, bg: t.bgElevated };
    case 'succeeded':
      return { label: 'Succeeded', color: t.green, bg: `${t.green}20` };
    case 'partial':
      return { label: 'Partial', color: t.yellow, bg: `${t.yellow}20` };
    case 'limit_reached':
      return { label: 'Limit Reached', color: t.yellow, bg: `${t.yellow}24` };
    case 'failed':
      return { label: 'Failed', color: t.red, bg: `${t.red}20` };
    case 'cancelled':
      return { label: 'Cancelled', color: t.textSecondary, bg: t.bgElevated };
    case 'skipped':
      return { label: 'Skipped', color: t.textMuted, bg: t.bgElevated };
    default:
      return { label: 'Idle', color: t.textMuted, bg: t.bgElevated };
  }
}

export function summarizeTrigger(trigger: AutomationTrigger): string {
  switch (trigger.kind) {
    case 'manual':
      return 'Manual only';
    case 'interval':
      if (trigger.everyMinutes % 60 === 0) {
        const hrs = trigger.everyMinutes / 60;
        return hrs === 1 ? 'Every hour' : `Every ${hrs} hours`;
      }
      return `Every ${trigger.everyMinutes} min`;
    case 'cron':
      return `${trigger.expression}${trigger.timezone && trigger.timezone !== 'local' ? ` (${trigger.timezone})` : ''}`;
    case 'event':
      switch (trigger.event) {
        case 'research:topic:refreshed':
          return 'On topic refresh';
        case 'vault:proposal:approved':
          return 'On proposal approved';
        case 'session:archived':
          return 'On session archived';
        default:
          return `On ${trigger.event}`;
      }
  }
}

export interface StepTypeMeta {
  type: AutomationStepType;
  label: string;
  shortLabel: string;
  description: string;
  consumesTokens: 'yes' | 'conditional' | 'no';
  outputFields: string[];
}

export const STEP_TYPE_META: Record<AutomationStepType, StepTypeMeta> = {
  'research.refresh': {
    type: 'research.refresh',
    label: 'Refresh Research Topics',
    shortLabel: 'Research Refresh',
    description: 'Delta-refresh one or more saved Research Topics and collect updates.',
    consumesTokens: 'yes',
    outputFields: ['combinedDeltaMarkdown', 'combinedBriefMarkdown', 'topics', 'hasChanges'],
  },
  'research.ask': {
    type: 'research.ask',
    label: 'Ask / Create Research Topic',
    shortLabel: 'Research Ask',
    description: 'Resume an existing Research Topic with a follow-up prompt or create a new one.',
    consumesTokens: 'yes',
    outputFields: ['text', 'topicId', 'title', 'provider', 'model', 'hasChanges'],
  },
  'skill.invoke': {
    type: 'skill.invoke',
    label: 'Invoke Skill',
    shortLabel: 'Skill',
    description: 'Run a 9hub Skill headlessly or inside a session.',
    consumesTokens: 'yes',
    outputFields: ['text', 'summary', 'sessionId', 'herdrId', 'provider', 'model', 'hasChanges'],
  },
  'agent.run': {
    type: 'agent.run',
    label: 'Run Agent Route',
    shortLabel: 'Agent Route',
    description: 'Execute a routed LLM synthesis, isolated CLI agent, or session worker.',
    consumesTokens: 'yes',
    outputFields: ['text', 'summary', 'sessionId', 'herdrId', 'provider', 'model', 'hasChanges'],
  },
  'vault.write_note': {
    type: 'vault.write_note',
    label: 'Write Vault Note',
    shortLabel: 'Vault Note',
    description: 'Create, upsert, append, or replace a section in a Vault Note (zero-token).',
    consumesTokens: 'no',
    outputFields: ['noteId', 'relPath', 'title', 'version', 'created', 'updated', 'hasChanges'],
  },
  'session.resume': {
    type: 'session.resume',
    label: 'Resume Session',
    shortLabel: 'Resume Session',
    description: 'Resume (and optionally unarchive & prompt) a 9hub workspace session.',
    consumesTokens: 'conditional',
    outputFields: ['sessionId', 'projectId', 'leadHerdrId', 'wasArchived', 'promptSent', 'hasChanges'],
  },
  'session.stop': {
    type: 'session.stop',
    label: 'Stop Session',
    shortLabel: 'Stop Session',
    description: 'Interrupt, terminate PTYs, or archive one or more sessions (zero-token).',
    consumesTokens: 'no',
    outputFields: ['stoppedSessionIds', 'count', 'stopMode', 'hasChanges'],
  },
  'notify.discord': {
    type: 'notify.discord',
    label: 'Discord Notification',
    shortLabel: 'Discord Notify',
    description: 'Post a redacted brief or alert to Discord webhooks (zero-token).',
    consumesTokens: 'no',
    outputFields: ['sent'],
  },
};

export const ALL_STEP_TYPES: AutomationStepType[] = [
  'research.refresh',
  'research.ask',
  'skill.invoke',
  'agent.run',
  'vault.write_note',
  'session.resume',
  'session.stop',
  'notify.discord',
];

export const BUILTIN_TEMPLATE_VARS = [
  '{{date}}',
  '{{datetime}}',
  '{{time}}',
  '{{weekday}}',
  '{{automation.name}}',
  '{{run.tokensUsed}}',
  '{{run.tokenLimit}}',
  '{{run.limitReached}}',
];

export function makeUniqueStepId(type: AutomationStepType, existing: AutomationStep[]): string {
  const base = type.replace(/\./g, '_').replace(/[^a-z0-9_-]/g, '');
  const used = new Set(existing.map((s) => s.id));
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function createDefaultStep(type: AutomationStepType, existing: AutomationStep[]): AutomationStep {
  const id = makeUniqueStepId(type, existing);
  const meta = STEP_TYPE_META[type];
  const base = {
    id,
    name: meta.label,
    enabled: true,
    condition: 'always' as const,
  };

  switch (type) {
    case 'research.refresh':
      return {
        ...base,
        type: 'research.refresh',
        allTracked: true,
        concurrency: 2,
      };
    case 'research.ask':
      return {
        ...base,
        type: 'research.ask',
        mode: 'resume',
        promptTemplate: 'Summarize the latest developments since the last refresh.',
        grounding: 'auto',
      };
    case 'skill.invoke':
      return {
        ...base,
        type: 'skill.invoke',
        skillSlug: '',
        target: 'headless',
        promptTemplate: '',
        waitForDone: true,
      };
    case 'agent.run':
      return {
        ...base,
        type: 'agent.run',
        execution: 'headless_http',
        role: 'doc-writer',
        promptTemplate: 'Summarize the previous step outputs for {{date}}.',
        waitForDone: true,
      };
    case 'vault.write_note':
      return {
        ...base,
        type: 'vault.write_note',
        domain: 'PERSONAL',
        folder: 'Notes',
        targetMode: 'by_slug',
        slugTemplate: 'automation-note-{{date}}',
        titleTemplate: 'Automation Note — {{date}}',
        writeMode: 'upsert',
        tags: ['automation'],
        bodyTemplate: '# {{automation.name}} — {{date}}\n\n',
        isProposal: false,
      };
    case 'session.resume':
      return {
        ...base,
        type: 'session.resume',
        targetMode: 'latest_for_project',
        unarchiveIfArchived: false,
        permissionMode: 'ask',
        waitForReadySec: 20,
      };
    case 'session.stop':
      return {
        ...base,
        type: 'session.stop',
        targetMode: 'idle_older_than',
        idleMinutes: 60,
        stopMode: 'terminate',
      };
    case 'notify.discord':
      return {
        ...base,
        type: 'notify.discord',
        channel: 'briefs',
        titleTemplate: '{{automation.name}} ({{date}})',
        bodyTemplate: 'Completed on {{date}}.',
      };
  }
}

export function getTopicIdsReferencedByAutomation(auto: NormalizedAutomation): {
  topicIds: Set<string>;
  tags: Set<string>;
  allTracked: boolean;
} {
  const topicIds = new Set<string>();
  const tags = new Set<string>();
  let allTracked = false;
  for (const step of auto.steps) {
    if (step.enabled === false) continue;
    if (step.type === 'research.refresh') {
      if (step.allTracked) allTracked = true;
      for (const id of step.topicIds || []) topicIds.add(id);
      for (const tag of step.matchTags || []) tags.add(tag.toLowerCase());
    } else if (step.type === 'research.ask' && step.mode === 'resume' && step.topicId) {
      topicIds.add(step.topicId);
    }
  }
  return { topicIds, tags, allTracked };
}
