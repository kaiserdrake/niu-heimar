import type { RunActivityDiff } from './HerdrChat';

// Types matching apps/hub/src/types.ts

export type BuiltInProviderId = 'claude' | 'gemini-neon' | 'codex' | 'opencode' | 'ollama' | 'gemini-api';
export type ProviderId = BuiltInProviderId | (string & {});
export type DomainName = 'WORK' | 'PERSONAL' | 'EXTRAS';
export type VcsType = 'github' | 'gitlab' | 'other';
export type ProposalStatus = 'draft' | 'review' | 'approved' | 'changes_requested' | 'rejected' | 'evergreen';
export type NavId = 'workspace' | 'pty' | 'tmux' | 'notes' | 'skills' | 'automation' | 'plugins' | 'research' | 'routing' | 'usage' | 'notifications' | 'providers' | 'settings';
/** "focus" hides both sidebars. */
export type IdeLayout = 'default' | 'focus';

export type ViewId = 'chat' | 'tui' | 'diff' | 'git';
export type TuiLayoutId = 'single' | 'split-h' | 'split-v' | 'lead-stack' | 'grid-2x2';

export interface TuiSessionPaneState {
  openHerdrIds: string[];
  pinnedHerdrIds: string[];
  maximizedHerdrId: string | null;
}

export interface WorkspaceMachine {
  id: string;
  name: string;
  host: string;
  type: 'local' | 'ssh';
  sshAlias?: string;
  domains: Array<{
    name: DomainName;
    vcs: VcsType;
    allowPersonalMcps: boolean;
    projects: Array<{ id: string; name: string; path: string }>;
  }>;
}

export interface ProjectConfig {
  id: string;
  name: string;
  path: string;
  machineId: string;
  host: string;
  type: 'local' | 'ssh';
  domain: DomainName;
  vcs: VcsType;
  allowPersonalMcps: boolean;
}

export interface SessionRecord {
  workspace_mode?: 'project' | 'directory';
  machine_id?: string | null;
  machine_target?: string | null;
  project_domain?: DomainName | null;
  id: string;
  title: string;
  description?: string;
  description_locked?: number;
  lead_provider?: ProviderId | null;
  lead_model?: string | null;
  project_id: string;
  worktree_enabled: number;
  worktree_branch: string | null;
  worktree_path: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  last_active_at?: string | null;
}

export interface AgentNode {
  error_acked_at?: string | null;
  id: string;
  session_id: string;
  herdr_id: string;
  parent_agent_id: string | null;
  name: string;
  role: string;
  provider: ProviderId;
  model: string;
  status: 'idle' | 'working' | 'blocked' | 'done' | 'error';
  hc_state?: string;
  restartRequired?: boolean;
  tokens_in: number;
  tokens_out: number;
  summary: string;
  /** Last time the agent entered or left a busy/failed state (hub-set, UTC). */
  updated_at?: string;
  /** Optional MCP runtime metadata populated by the hub when available. */
  mcp_builtins_json?: string | null;
  mcp_builtins?: string[];
  mcpBuiltins?: string[];
  mcp_grants?: string[];
  mcpGrants?: string[];
  mcp_warnings?: string[];
  mcpWarnings?: string[];
  mcp_isolation_enforced?: boolean;
  mcpIsolationEnforced?: boolean;
}

export interface AgentEdge {
  id: string;
  from_agent_id: string;
  to_agent_id: string;
  edge_type: 'spawn' | 'message';
  label: string;
}

export interface RouteTarget {
  provider: ProviderId;
  model: string;
  effort?: string;
}

export type RouteTargetStatus =
  | 'ok'
  | 'disabled'
  | 'unknown-model'
  | 'provider-disabled'
  | 'unsupported-effort'
  | 'api-key-missing'
  | 'research-unsupported';

export interface RoutingProblem {
  provider: string;
  model: string;
  effort?: string;
  supported?: string[];
  /** Dot-separated location in routing, or providers.<id>.defaultModel. */
  path: string;
  reason: Exclude<RouteTargetStatus, 'ok'>;
}

/** Informational only. Shares routing paths with RoutingProblem. */
export interface RoutingInfo extends Pick<RoutingProblem, 'path' | 'provider' | 'model'> {
  reason: 'not-latest';
}

export interface RoutingPreset {
  id: string;
  name: string;
  roles: Record<string, RoleRoutingRule>;
  taskRoutes?: Record<string, RoleRoutingRule>;
}

export interface RoleRoutingRule {
  label: string;
  description: string;
  default: RouteTarget;
  fallback?: RouteTarget;
  rationale?: string;
  keywords?: string[];
  byComplexity?: Partial<Record<'low' | 'medium' | 'high', RouteTarget>>;
  /** Used by the hub itself, never delegated to. */
  hubOnly?: boolean;
}

export type ResearchGroundingMode = 'auto' | 'always' | 'off';

export interface ResearchRouteTarget {
  provider: string;
  model: string;
}

export interface ResearchDefaultConfig extends ResearchRouteTarget {
  fallback?: ResearchRouteTarget;
  grounding?: ResearchGroundingMode;
  /** @deprecated Saved topics no longer auto-expire; retained optional for backward-compatible parsing. */
  autoDeleteDays?: number;
}

export interface EmbeddingRoute {
  provider: ProviderId;
  model: string;
  searchThreshold?: number;
  duplicateThreshold?: number;
}

export interface RoutingConfig {
  version: number;
  allowAgentOverride: boolean;
  autoFallbackOnQuota?: boolean;
  defaultOrchestrator: RouteTarget;
  defaultOrchestratorFallback?: RouteTarget;
  researchDefault: ResearchDefaultConfig;
  /** Model for vault embeddings; unset means `config/ollama.json` decides. */
  embeddingDefault?: EmbeddingRoute;
  roles: Record<string, RoleRoutingRule>;
  taskRoutes?: Record<string, RoleRoutingRule>;
  /** Saved copies of `roles` + `taskRoutes`; the active one mirrors the live tables above. */
  presets?: RoutingPreset[];
  activePresetId?: string;
}

export interface DepStatusItem {
  id: string;
  name: string;
  category: string;
  required: boolean;
  installed: boolean;
  version: string;
  authOk: boolean | null;
  authHint?: string;
  canInstall: boolean;
  canUpdate: boolean;
  requiresSudo?: boolean;
  terminalCmd?: string;
  updateAvailable: boolean | null;
  latestVersion?: string;
}

export interface McpRegistry {
  connections: McpServerConfig[];
  builtins: { id: string; domains: DomainName[]; kind: 'tool' | 'mcp'; available: boolean; reason: string | null }[];
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  args?: string[];
  envKeys?: string[];
  headerKeys?: string[];
  createdAt: string;
  command?: string;
  url?: string;
  workAllowed: boolean;
  enabled: boolean;
  description: string;
  tokenEstimate?: number;
}

export interface SessionMcpRequest {
  id: string;
  session_id: string;
  connection_id: string;
  source: 'lead' | 'user' | 'skill';
  requested_by: string;
  reason: string;
  status: 'pending' | 'confirmed' | 'declined';
  created_at: string;
  decided_at: string | null;
}

export interface SessionAgentMcpInfo {
  herdrId: string;
  mcpBuiltins: string[];
  mcpGrants: string[];
  mcpWarnings: string[];
}

export interface SessionMcpState {
  selected: string[];
  pending: SessionMcpRequest[];
  agents?: SessionAgentMcpInfo[];
}

export type ProviderTransport = 'cli' | 'ollama-http' | 'openai-http' | 'gemini-http';
export type ProviderCapability = 'agent' | 'research';

export interface ProviderApiKeyInfo {
  supported: boolean;
  required: boolean;
  configured: boolean;
  source: 'store' | 'env' | 'none';
  masked?: string;
  envVar?: string;
  updatedAt?: string | null;
}

export interface ProviderModelOption {
  value: string;
  label: string;
  kind?: 'model' | 'agent';
  description?: string;
  /** Model family from the provider, when supplied. */
  line?: string | null;
  family?: string;
  version?: number[];
  /** Date-derived versions are only comparable with other date-derived versions. */
  versionFromDate?: boolean;
  createdAt?: string;
  qualifier?: 'preview' | 'dated' | 'latest';
  effortSuffix?: string;
  notLatest?: boolean;
  efforts?: string[];
  defaultEffort?: string;
}

export interface ProviderModelPref {
  alias?: string;
  usage?: string;
  effort?: string;
  enabled: boolean;
}

export type ProviderModelPrefsPatch = Record<string, Partial<ProviderModelPref>>;

export interface ModelVariant {
  id: string;
  model: string;
  effort: string;
  alias: string;
  usage?: string;
  enabled: boolean;
}

/** Merge by stable ID. New IDs need model, effort and alias. Null deletes an entry. */
export type ProviderVariantsPatch = Record<string, Partial<Omit<ModelVariant, 'id'>> | null>;

export interface RoutingModelInfo {
  value: string;
  label: string;
  alias?: string;
  usage?: string;
  enabled: boolean;
  stale?: boolean;
  notLatest?: boolean;
  description?: string;
  efforts?: string[];
  defaultEffort?: string;
  effort?: string;
  variants?: ModelVariant[];
  variantId?: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  builtIn: boolean;
  enabled: boolean;
  transport: ProviderTransport;
  capabilities?: ProviderCapability[];
  depId?: string;
  command?: string;
  args?: string[];
  baseUrl?: string;
  apiKeyEnv?: string;
  modelsCmd?: string;
  allowInWorkDomain: boolean;
  latestOnly?: boolean;
  defaultModel: string;
  defaultEffort?: string;
  cachedModels: ProviderModelOption[];
  /** Models absent from the last live fetch or retained for routing, a default, an alias or a variant. */
  staleModels?: ProviderModelOption[];
  /** Missing entries are enabled by default. */
  modelPrefs?: Record<string, ProviderModelPref>;
  variants?: ModelVariant[];
  /** Legacy input folded into modelPrefs when the hub loads this config. */
  readonly disabledModels?: string[];
  modelsFetchedAt: string | null;
  modelsSource: 'live' | 'preset';
}

export type ProviderPatch = Partial<Omit<ProviderConfig, 'modelPrefs' | 'variants' | 'disabledModels'>> & {
  modelPrefs?: ProviderModelPrefsPatch;
  variants?: ProviderVariantsPatch;
};

export interface ProviderRuntimeStatus {
  installed: boolean;
  version: string | null;
  endpointReachable?: boolean;
  authOk: boolean | null;
  authHint?: string;
  canLogin: boolean;
  canInstall: boolean;
  canUpdate: boolean;
  ready: boolean;
  checkedAt: string;
  error?: string;
}

export interface ProviderEntry extends ProviderConfig {
  supportsLatestOnly: boolean;
  supportsLatestOnlyReason?: string;
  supportsEffort: boolean;
  supportsEffortReason?: string;
  apiKey?: ProviderApiKeyInfo;
  status?: ProviderRuntimeStatus;
}

export interface ProvidersStatePayload {
  onboardingCompleted: boolean;
  onboardingCompletedAt: string | null;
  providers: ProviderEntry[];
  checkedAt: string | null;
}

export interface NewProviderInput {
  id: string;
  name: string;
  transport: ProviderTransport;
  command?: string;
  baseUrl?: string;
  modelsCmd?: string;
  defaultModel?: string;
  allowInWorkDomain?: boolean;
}

export interface VaultNoteRecord {
  id: string;
  folder: string;
  title: string;
  is_proposal: number;
  domain: DomainName;
  project_id: string | null;
  author: string;
  status: ProposalStatus;
  version: number;
  tags_json: string;
  markdown: string;
  updated_at: string;
}

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description?: string;
  version: string;
  source: string;
  role: string;
  domains_json: string;
  required_mcps_json: string;
  prompt_template: string;
  enabled: number;
  verified: number;
  review_score: string;
  review_notes: string;
  runs_count: number;
  success_count: number;
  last_used_at: string | null;
  updated_at?: string;
  source_sha?: string | null;
}

export type SkillsSyncState =
  | 'idle'
  | 'synced'
  | 'syncing'
  | 'pending_push'
  | 'offline'
  | 'conflict'
  | 'error';

export interface SkillsSyncConflict {
  files: string[];
  backupBranch: string;
  localSha?: string | null;
  remoteSha?: string | null;
}

export interface SkillsSyncStatus {
  state: SkillsSyncState;
  repoUrl: string;
  branch: string;
  headSha: string | null;
  aheadCount: number;
  behindCount: number;
  lastSyncedAt: string | null;
  lastMetricsFlushAt: string | null;
  lastMetricsFlushDate: string | null;
  pendingMetricsRuns: number;
  eodLocalTime: string;
  metricsSyncEnabled: boolean;
  lastError: string | null;
  conflict: SkillsSyncConflict | null;
}

export interface SkillCommitEntry {
  sha: string;
  shortSha: string;
  date: string;
  author: string;
  subject: string;
  version?: string | null;
}

export interface SkillsConfigFile {
  schemaVersion: number;
  repoUrl: string;
  branch: string;
  localPath: string;
  autoSyncOnStartup: boolean;
  autoPushOnEdit: boolean;
  metricsSync: {
    enabled: boolean;
    eodLocalTime: string;
    catchUpOnStartup: boolean;
  };
  gitAuthor: {
    name: string;
    email: string;
  };
}

export interface ResearchSessionRecord {
  id: string;
  title: string;
  provider: ProviderId;
  model: string;
  archived: number;
  messages_json: string;
  expires_at: string;
  updated_at: string;
}

export interface ResearchCitation {
  title: string;
  url: string;
  domain?: string;
  snippet?: string;
  publishedAt?: string;
}

export interface ResearchSourceRecord {
  url: string;
  title: string;
  domain: string;
  firstSeenAt: string;
  lastSeenAt: string;
  runId: string;
}

export interface ResearchAutomationMeta {
  schedule?: string;
  notifyOnUpdate?: boolean;
  lastTrigger?: 'manual' | 'automation';
  lastAutomationJobId?: string;
}

export type ResearchModelSlot = 'primary' | 'secondary';

export interface ResearchTopicSummary {
  id: string;
  title: string;
  query_prompt: string;
  provider: string;
  model: string;
  model_slot: ResearchModelSlot | '';
  grounding_enabled: number;
  tracking_enabled: number;
  pinned: number;
  archived: number;
  tags: string[];
  last_refreshed_at: string | null;
  unread_updates: number;
  automation_meta: ResearchAutomationMeta;
  message_count?: number;
  source_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ResearchTopicRecord extends ResearchTopicSummary {
  brief_markdown: string;
  sources: ResearchSourceRecord[];
}

export interface ResearchMessageRecord {
  id: string;
  topic_id: string;
  run_id: string | null;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: ChatAttachment[];
  citations: ResearchCitation[];
  search_queries: string[];
  provider: string | null;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  created_at: string;
}

export interface ResearchRunRecord {
  id: string;
  topic_id: string;
  trigger: 'manual' | 'refresh' | 'automation';
  status: 'running' | 'done' | 'no_changes' | 'error';
  provider: string;
  model: string;
  grounding_used: number;
  since_at: string | null;
  has_new_info: number;
  delta_summary: string;
  brief_snapshot: string;
  new_sources: ResearchSourceRecord[];
  tokens_in: number;
  tokens_out: number;
  duration_ms: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  path: string;
  url: string;
  isImage: boolean;
}

export interface RunActivityItem {
  id: string;
  kind: 'tool' | 'worker' | 'thinking' | 'status' | 'text';
  label: string;
  toolVerb?: string;
  command?: string;
  target?: string;
  detail?: string;
  outputPreview?: string;
  outputFull?: string;
  outputLineCount?: number;
  diff?: RunActivityDiff;
  /** Headline argument, e.g. the command, relative path or search pattern. */
  headArg?: string;
  /** Plain-language note from the agent on what the call does. */
  description?: string;
  /** One-line outcome shown in place of raw output. */
  resultSummary?: string;
  /** Files a shell command edited. */
  diffs?: RunActivityDiff[];
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  provider?: ProviderId;
  herdrId?: string;
}

export interface TranscriptBlock {
  id: string;
  kind: 'prompt' | 'tool' | 'hc-report' | 'text' | 'approval' | 'run';
  runId?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  status?: 'running' | 'done' | 'error';
  activities?: RunActivityItem[];
  workerName?: string;
  workerProvider?: ProviderId;
  workerModel?: string;
  workerHerdrId?: string;
  createdAt?: number;
  herdrId?: string;
  pendingMessage?: string;
  pendingAttachments?: ChatAttachment[];
  resolved?: 'approved' | 'denied';
  title?: string;
  detail?: string;
  from?: string;
  text?: string;
  noteId?: string;
  attachments?: ChatAttachment[];
}

export interface FileEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink';
  size?: number;
  mtimeMs?: number;
  ignored: boolean;
  /** `.git` and protected paths: no destructive actions. */
  locked?: boolean;
}

export interface FileStatusEntry {
  path: string;
  x: string;
  y: string;
  kind: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';
  origPath?: string;
}

// ============================================================================
// Automation Engine, Pipelines & Scheduled Workflows
// ============================================================================

export type PermissionMode = 'ask' | 'accept-edits' | 'plan' | 'auto';
export type TaskComplexity = 'low' | 'medium' | 'high';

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
  enabled: boolean;
  preset: TokenLimitPreset;
  customMaxTokens?: number;
  scope: TokenLimitScope;
  dailyMaxTokens?: number;
  allowZeroTokenCleanup?: boolean;
}

export type AutomationTokenLimiter = AutomationLimiter;

export interface AutomationStepBase {
  id: string;
  name: string;
  enabled?: boolean;
  condition?: 'always' | 'on_previous_change';
  continueOnError?: boolean;
  timeoutSec?: number;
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

export type VaultWriteNoteStep = Extract<AutomationStep, { type: 'vault.write_note' }>;
export type AutomationStepType = AutomationStep['type'];
export type AutomationRunStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'limit_reached' | 'failed' | 'cancelled' | 'skipped';
export type AutomationStepStatus = Exclude<AutomationRunStatus, 'queued' | 'partial'> | 'pending';
export type TokenSource = 'exact' | 'estimated' | 'mixed';
export type AutomationConcurrencyPolicy = 'skip' | 'queue' | 'cancel_previous';
export type AutomationOnLockPolicy = 'skip' | 'defer' | 'run_non_agent';
export type AutomationNotifyPolicy = 'never' | 'on_error' | 'on_change' | 'always';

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

export interface AutomationLimiterSummary {
  enabled?: boolean;
  preset?: TokenLimitPreset;
  maxTokens?: number;
  scope?: TokenLimitScope;
  windowTokensUsed?: number;
  windowUsed?: number;
  priorWindowTokens?: number;
}

export interface Automation {
  id: string;
  name: string;
  description: string;
  domain?: DomainName;
  project_id?: string | null;
  projectId?: string | null;
  enabled: boolean | number;
  trigger?: AutomationTrigger;
  trigger_json?: string;
  steps?: AutomationStep[];
  steps_json?: string;
  limiter?: AutomationLimiter | null;
  limiter_json?: string;
  concurrency_policy?: AutomationConcurrencyPolicy;
  concurrencyPolicy?: AutomationConcurrencyPolicy;
  on_lock_policy?: AutomationOnLockPolicy;
  onLockPolicy?: AutomationOnLockPolicy;
  notify_policy?: AutomationNotifyPolicy;
  notifyPolicy?: AutomationNotifyPolicy;
  next_run_at?: string | null;
  nextRunAt?: string | null;
  last_run_at?: string | null;
  lastRunAt?: string | null;
  last_run_status?: AutomationRunStatus | null;
  lastRunStatus?: AutomationRunStatus | null;
  last_run_id?: string | null;
  lastRunId?: string | null;
  unread_failures?: number;
  unreadFailures?: number;
  running?: boolean;
  limiterSummary?: AutomationLimiterSummary | null;
  windowTokensUsed?: number;
  latestRun?: AutomationRun | null;
  created_at?: string;
  createdAt?: string;
  updated_at?: string;
  updatedAt?: string;
}

export interface AutomationRun {
  id: string;
  automation_id?: string;
  automationId?: string;
  automation_name?: string;
  automationName?: string;
  domain?: DomainName;
  trigger_kind?: 'manual' | 'schedule' | 'catchup' | 'event';
  triggerKind?: 'manual' | 'schedule' | 'catchup' | 'event';
  trigger_meta_json?: string;
  status: AutomationRunStatus;
  dry_run?: number | boolean;
  dryRun?: boolean;
  has_changes?: number | boolean;
  hasChanges?: boolean;
  summary: string;
  error?: string | null;
  total_tokens_in?: number;
  totalTokensIn?: number;
  total_tokens_out?: number;
  totalTokensOut?: number;
  token_source?: TokenSource;
  tokenSource?: TokenSource;
  token_limit_preset?: TokenLimitPreset | null;
  tokenLimitPreset?: TokenLimitPreset | null;
  token_limit_scope?: TokenLimitScope | null;
  tokenLimitScope?: TokenLimitScope | null;
  token_limit_max?: number | null;
  tokenLimitMax?: number | null;
  token_limit_prior_used?: number;
  tokenLimitPriorUsed?: number;
  limit_reached?: number | boolean;
  limitReached?: boolean;
  limit_reached_step_id?: string | null;
  limitReachedStepId?: string | null;
  duration_ms?: number;
  durationMs?: number;
  started_at?: string;
  startedAt?: string;
  finished_at?: string | null;
  finishedAt?: string | null;
  steps?: AutomationStepRun[];
}

export interface AutomationStepRun {
  id: string;
  run_id?: string;
  runId?: string;
  step_id?: string;
  stepId?: string;
  step_index?: number;
  stepIndex?: number;
  step_name?: string;
  stepName?: string;
  step_type?: AutomationStepType;
  stepType?: AutomationStepType;
  status: AutomationStepStatus;
  input_json?: string;
  input?: Record<string, unknown>;
  output_json?: string;
  output?: Record<string, unknown>;
  logs_text?: string;
  logsText?: string;
  provider?: string | null;
  model?: string | null;
  tokens_in?: number;
  tokensIn?: number;
  tokens_out?: number;
  tokensOut?: number;
  token_source?: 'exact' | 'estimated';
  tokenSource?: 'exact' | 'estimated';
  duration_ms?: number;
  durationMs?: number;
  error?: string | null;
  started_at?: string | null;
  startedAt?: string | null;
  finished_at?: string | null;
  finishedAt?: string | null;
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
  onLockPolicy?: AutomationOnLockPolicy;
  notifyPolicy?: AutomationNotifyPolicy;
  concurrencyPolicy?: AutomationConcurrencyPolicy;
  steps: AutomationStep[];
}

export interface DryRunStepPreview {
  stepId: string;
  type: AutomationStepType;
  target: string;
  preview: Record<string, unknown>;
  estimatedTokens: number;
  warnings: string[];
}

export interface DryRunResult {
  automationId: string;
  steps: DryRunStepPreview[];
  estimatedTokens: number;
  tokenLimitMax?: number;
  priorWindowTokens: number;
  wouldExceedLimit: boolean;
  warnings: string[];
}
