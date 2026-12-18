import type { DomainName, PermissionMode, ResearchCitation, ResearchGroundingMode, TaskComplexity } from '../types.js';

export type AutomationTrigger =
  | { kind: 'manual' }
  | {
      kind: 'cron';
      /** Standard 5-field cron: "min hour dom month dow" (e.g. "0 8 * * 1-5") */
      expression: string;
      /** IANA timezone (e.g. "Asia/Tokyo") or "local" (host timezone) */
      timezone?: string;
      /** Behavior if hub was offline during a scheduled slot */
      catchUp?: 'none' | 'latest';
    }
  | {
      kind: 'interval';
      everyMinutes: number; // min 5, max 10080 (7 days)
      catchUp?: 'none' | 'latest';
    }
  | {
      kind: 'event';
      event:
        | 'research:topic:refreshed'
        | 'vault:proposal:approved'
        | 'session:archived';
      /** Optional filters, e.g. { topicId, projectId, hasNewInfo: true } */
      filter?: Record<string, string | boolean>;
    };

export type TokenLimitPreset = 'low' | 'medium' | 'high' | 'custom';
export type TokenLimitScope = 'per_run' | 'daily' | 'weekly';

export interface AutomationLimiter {
  /** Off by default; opt-in per automation */
  enabled: boolean;
  /** Preset tier or explicit custom token cap */
  preset: TokenLimitPreset;
  /** Required when preset === 'custom' (validated integer: 1_000 .. config.maxCustomTokenLimit) */
  customMaxTokens?: number;
  /**
   * Budget accounting window:
   * - 'per_run' (default): resets on every execution of the automation
   * - 'daily': rolling 24-hour sum across all non-dry runs of this automation + current run
   * - 'weekly': rolling 7-day sum across all non-dry runs of this automation + current run
   */
  scope: TokenLimitScope;
  /**
   * Optional secondary rolling 24h cap when scope === 'per_run'
   * (e.g. per-run Low 50K + daily cap 200K for high-frequency schedules).
   */
  dailyMaxTokens?: number;
  /**
   * When true (default), hitting the token cap cancels/skips remaining LLM/agent steps
   * while still allowing zero-token cleanup & delivery steps (`vault.write_note`,
   * `session.stop`, `notify.discord`) to run so partial work is persisted and PTYs aren't stranded.
   */
  allowZeroTokenCleanup?: boolean;
}

export type AutomationTokenLimiter = AutomationLimiter;

export interface AutomationStepBase {
  /** Stable slug within the workflow (^[a-z][a-z0-9_-]{0,39}$), referenced via {{steps.<id>.*}} */
  id: string;
  name: string;
  enabled?: boolean;
  /** 'on_previous_change' skips this step if no prior step reported hasChanges=true */
  condition?: 'always' | 'on_previous_change';
  continueOnError?: boolean;
  timeoutSec?: number; // default from config/automations.json (300s)
}

export type AutomationStep = AutomationStepBase & (
  | {
      type: 'research.refresh';
      topicIds?: string[];
      matchTags?: string[];
      allTracked?: boolean;
      queryOverride?: string;
      provider?: string;
      model?: string;
      concurrency?: number;
    }
  | {
      type: 'research.ask';
      mode: 'resume' | 'create';
      topicId?: string;
      titleTemplate?: string;
      promptTemplate: string;
      tags?: string[];
      trackingEnabled?: boolean;
      provider?: string;
      model?: string;
      grounding?: ResearchGroundingMode;
    }
  | {
      type: 'skill.invoke';
      skillSlug: string;
      promptTemplate?: string;
      target: 'headless' | 'session_lead' | 'session_worker';
      sessionId?: string;
      projectId?: string;
      roleOverride?: string;
      complexity?: TaskComplexity;
      waitForDone?: boolean;
    }
  | {
      type: 'agent.run';
      role?: string;
      taskType?: string;
      complexity?: TaskComplexity;
      provider?: string;
      model?: string;
      effort?: string;
      execution: 'headless_http' | 'headless_cli' | 'session_worker';
      sessionId?: string;
      promptTemplate: string;
      systemPrompt?: string;
      waitForDone?: boolean;
    }
  | {
      type: 'vault.write_note';
      domain?: DomainName;
      folder: string;
      targetMode: 'by_slug' | 'by_id';
      noteId?: string;
      slugTemplate?: string;
      titleTemplate?: string;
      writeMode: 'upsert' | 'create_only' | 'append' | 'replace_section';
      sectionHeading?: string;
      bodyTemplate: string;
      tags?: string[];
      isProposal?: boolean;
      projectId?: string;
    }
  | {
      type: 'session.resume';
      targetMode: 'by_id' | 'latest_for_project' | 'create_new';
      sessionId?: string;
      projectId?: string;
      unarchiveIfArchived?: boolean;
      permissionMode?: PermissionMode;
      initialPromptTemplate?: string;
      skillSlug?: string;
      waitForReadySec?: number;
    }
  | {
      type: 'session.stop';
      targetMode: 'by_id' | 'all_in_project' | 'idle_older_than';
      sessionId?: string;
      projectId?: string;
      idleMinutes?: number;
      stopMode: 'interrupt' | 'terminate' | 'archive';
    }
  | {
      type: 'notify.discord';
      channel: 'briefs' | 'alerts';
      titleTemplate: string;
      bodyTemplate: string;
    }
);

export type AutomationRunStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'limit_reached' | 'failed' | 'cancelled' | 'skipped';
export type AutomationStepStatus = Exclude<AutomationRunStatus, 'queued' | 'partial'> | 'pending';
export type TokenSource = 'exact' | 'estimated' | 'mixed';
export type AutomationStepType = AutomationStep['type'];

export interface AutomationConfig {
  schemaVersion: 1;
  enabled: boolean;
  timezone: string;
  maxConcurrentRuns: number;
  defaultStepTimeoutSec: number;
  runHistoryRetentionDays: number;
  limiterPresets: Record<Exclude<TokenLimitPreset, 'custom'>, number>;
  maxCustomTokenLimit: number;
}

export interface AutomationRecord {
  id: string;
  name: string;
  description: string;
  domain: DomainName;
  project_id: string | null;
  enabled: number;
  trigger_json: string;
  steps_json: string;
  limiter_json: string;
  concurrency_policy: 'skip' | 'queue' | 'cancel_previous';
  on_lock_policy: 'skip' | 'defer' | 'run_non_agent';
  notify_policy: 'never' | 'on_error' | 'on_change' | 'always';
  next_run_at: string | null;
  last_run_at: string | null;
  last_run_status: AutomationRunStatus | null;
  last_run_id: string | null;
  unread_failures: number;
  created_at: string;
  updated_at: string;
}

export interface AutomationRunRecord {
  id: string;
  automation_id: string;
  trigger_kind: 'manual' | 'schedule' | 'catchup' | 'event';
  trigger_meta_json: string;
  status: AutomationRunStatus;
  dry_run: number;
  has_changes: number;
  summary: string;
  error: string | null;
  total_tokens_in: number;
  total_tokens_out: number;
  token_source: TokenSource;
  token_limit_preset: TokenLimitPreset | null;
  token_limit_scope: TokenLimitScope | null;
  token_limit_max: number | null;
  token_limit_prior_used: number;
  limit_reached: number;
  limit_reached_step_id: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

export interface AutomationStepRunRecord {
  id: string;
  run_id: string;
  step_id: string;
  step_index: number;
  step_name: string;
  step_type: AutomationStepType;
  status: AutomationStepStatus;
  input_json: string;
  output_json: string;
  logs_text: string;
  provider: string | null;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  token_source: 'exact' | 'estimated';
  duration_ms: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

interface AgentOutput {
  text: string;
  summary: string;
  sessionId?: string;
  herdrId?: string;
  provider: string;
  model: string;
  hasChanges: boolean;
}

export interface AutomationStepOutputs {
  'research.refresh': {
    topics: Array<{ topicId: string; title: string; runId: string; hasNewInfo: boolean;
      deltaSummary: string; briefMarkdown: string; newSourcesCount: number }>;
    combinedDeltaMarkdown: string;
    combinedBriefMarkdown: string;
    hasChanges: boolean;
  };
  'research.ask': { topicId: string; title: string; text: string; citations: ResearchCitation[];
    provider: string; model: string; hasChanges: boolean };
  'skill.invoke': AgentOutput;
  'agent.run': AgentOutput & { effort?: string; usedFallback: boolean };
  'vault.write_note': { noteId: string; relPath: string; title: string; version: number;
    created: boolean; updated: boolean; hasChanges: boolean };
  'session.resume': { sessionId: string; projectId: string; leadHerdrId: string;
    wasArchived: boolean; promptSent: boolean; hasChanges: boolean };
  'session.stop': { stoppedSessionIds: string[]; count: number;
    stopMode: 'interrupt' | 'terminate' | 'archive'; hasChanges: boolean };
  'notify.discord': { sent: boolean; hasChanges: false };
}

export interface StarterTemplate {
  id: string;
  name: string;
  description: string;
  domain?: DomainName;
  enabled: boolean;
  projectId?: string;
  trigger: AutomationTrigger;
  limiter?: AutomationLimiter;
  onLockPolicy?: AutomationRecord['on_lock_policy'];
  notifyPolicy?: AutomationRecord['notify_policy'];
  concurrencyPolicy?: AutomationRecord['concurrency_policy'];
  steps: AutomationStep[];
}

export interface DryRunResult {
  automationId: string;
  steps: Array<{ stepId: string; type: AutomationStepType; target: string;
    preview: Record<string, unknown>; estimatedTokens: number; warnings: string[] }>;
  estimatedTokens: number;
  tokenLimitMax?: number;
  priorWindowTokens: number;
  wouldExceedLimit: boolean;
  warnings: string[];
}

interface RunEvent { automationId: string; runId: string }

export interface AutomationEventPayloads {
  'automation:updated': { automationId: string; action: 'created' | 'updated' | 'deleted' | 'toggled' };
  'automation:run:start': RunEvent & {
    triggerKind: AutomationRunRecord['trigger_kind']; startedAt: string; tokenLimitMax?: number;
    tokenLimitPreset?: TokenLimitPreset; tokenLimitScope?: TokenLimitScope; priorWindowTokens?: number;
  };
  'automation:step:updated': RunEvent & {
    stepId: string; stepIndex: number; status: AutomationStepStatus; tokensIn?: number;
    tokensOut?: number; runTokensUsed: number; runTokenLimit?: number; durationMs?: number; error?: string;
  };
  'automation:limit:reached': RunEvent & {
    stepId: string | null; preset: TokenLimitPreset; scope: TokenLimitScope;
    tokensUsed: number; tokenLimitMax: number; cleanupRunning: boolean;
  };
  'automation:run:done': RunEvent & {
    status: AutomationRunStatus; hasChanges: boolean; limitReached: boolean;
    totalTokensIn: number; totalTokensOut: number; tokenLimitMax?: number;
    summary: string; durationMs: number; error?: string;
  };
}
