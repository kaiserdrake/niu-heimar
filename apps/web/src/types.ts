import type { RunActivityDiff } from './HerdrChat';

// Types matching apps/hub/src/types.ts

export type BuiltInProviderId = 'claude' | 'gemini-neon' | 'codex' | 'opencode' | 'ollama' | 'gemini-api';
export type ProviderId = BuiltInProviderId | (string & {});
export type DomainName = 'WORK' | 'PERSONAL' | 'EXTRAS';
export type VcsType = 'github' | 'gitlab' | 'other';
export type ProposalStatus = 'draft' | 'review' | 'approved' | 'changes_requested' | 'rejected' | 'evergreen';
export type NavId = 'workspace' | 'tmux' | 'notes' | 'skills' | 'plugins' | 'research' | 'routing' | 'usage' | 'notifications' | 'providers' | 'settings';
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
  tokens_in: number;
  tokens_out: number;
  summary: string;
  /** Last time the agent entered or left a busy/failed state (hub-set, UTC). */
  updated_at?: string;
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

export interface RoutingConfig {
  version: number;
  allowAgentOverride: boolean;
  autoFallbackOnQuota?: boolean;
  defaultOrchestrator: RouteTarget;
  defaultOrchestratorFallback?: RouteTarget;
  researchDefault: ResearchDefaultConfig;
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
  updateAvailable: boolean | null;
  latestVersion?: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  scope: 'hub' | 'workspace' | 'project' | 'user';
  command?: string;
  url?: string;
  workAllowed: boolean;
  enabled: boolean;
  description: string;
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

export interface ResearchTopicSummary {
  id: string;
  title: string;
  query_prompt: string;
  provider: string;
  model: string;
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
