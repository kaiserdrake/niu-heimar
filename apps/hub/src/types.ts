export type ProviderId = 'claude' | 'gemini-neon' | 'codex' | 'opencode' | 'ollama';
export type DomainName = 'WORK' | 'PERSONAL' | 'EXTRAS';
export type VcsType = 'github' | 'gitlab' | 'other';
export type MachineType = 'local' | 'ssh';
export type TaskComplexity = 'low' | 'medium' | 'high';
export type PermissionMode = 'ask' | 'accept-edits' | 'plan' | 'auto';
export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'error';
export type ProposalStatus = 'draft' | 'review' | 'approved' | 'changes_requested' | 'rejected' | 'evergreen';

export interface RouteTarget {
  provider: ProviderId;
  model: string;
}

export type RouteTargetStatus = 'ok' | 'disabled' | 'unknown-model' | 'provider-disabled';

export interface RoutingProblem {
  provider: string;
  model: string;
  /** Dot-separated location in routing, or providers.<id>.defaultModel. */
  path: string;
  reason: Exclude<RouteTargetStatus, 'ok'>;
}

export interface RoutingPreset {
  id: string;
  name: string;
  roles: Record<string, RoleRoutingRule>;
  taskRoutes?: Record<string, RoleRoutingRule>;
}

export interface RoleRoutingRule {
  hubOnly?: boolean;
  label: string;
  description: string;
  default: RouteTarget;
  fallback?: RouteTarget;
  rationale?: string;
  keywords?: string[];
  byComplexity?: Partial<Record<TaskComplexity, RouteTarget>>;
}

export interface RoutingConfigFile {
  version: number;
  allowAgentOverride: boolean;
  autoFallbackOnQuota?: boolean;
  defaultOrchestrator: RouteTarget;
  defaultOrchestratorFallback?: RouteTarget;
  researchDefault: {
    provider: ProviderId;
    model: string;
    autoDeleteDays: number;
  };
  roles: Record<string, RoleRoutingRule>;
  taskRoutes?: Record<string, RoleRoutingRule>;
  /** Saved copies of `roles` + `taskRoutes`; the active one mirrors the live tables above. */
  presets?: RoutingPreset[];
  activePresetId?: string;
}

export interface ResolvedRoute {
  provider: ProviderId;
  model: string;
  fallback?: RouteTarget;
  normalizedRole: string;
  matchedRouteType?: 'workflow' | 'task' | 'override' | 'fallback';
  complexity?: TaskComplexity;
  usedFallback?: boolean;
  fallbackReason?: string;
  source: 'override' | 'role+complexity' | 'role' | 'task' | 'task-auto' | 'fallback';
}

export interface ProjectConfig {
  id: string;
  name: string;
  path: string;
  machineId: string;
  host: string;
  type: MachineType;
  sshAlias?: string;
  domain: DomainName;
  vcs: VcsType;
  allowPersonalMcps: boolean;
}

export interface WorkspaceConfigFile {
  machines: Array<{
    id: string;
    name: string;
    host: string;
    type: MachineType;
    sshAlias?: string;
    hiddenProjects?: string[];
    domains: Array<{
      name: DomainName;
      vcs: VcsType;
      allowPersonalMcps: boolean;
      projects: Array<{ id: string; name: string; path: string }>;
    }>;
  }>;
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

export interface UiPluginConfig {
  id: string;
  title: string;
  kind: 'iframe' | 'react';
  url: string;
  allowInWorkDomain?: boolean;
  observeTitleAlerts?: boolean;
  sandbox?: string;
  description?: string;
}

export type ProviderTransport = 'cli' | 'ollama-http' | 'openai-http';

export interface ProviderModelOption {
  value: string;
  label: string;
  kind?: 'model' | 'agent';
  description?: string;
  /** Model family from the provider, when supplied. */
  line?: string | null;
}

export interface ProviderModelPref {
  alias?: string;
  enabled: boolean;
}

export type ProviderModelPrefsPatch = Record<string, Partial<ProviderModelPref>>;

export interface RoutingModelInfo {
  value: string;
  label: string;
  alias?: string;
  enabled: boolean;
  stale?: boolean;
  description?: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  builtIn: boolean;
  enabled: boolean;
  transport: ProviderTransport;
  depId?: string;
  command?: string;
  args?: string[];
  baseUrl?: string;
  modelsCmd?: string;
  allowInWorkDomain: boolean;
  defaultModel: string;
  cachedModels: ProviderModelOption[];
  /** Models absent from the last live fetch. */
  staleModels?: ProviderModelOption[];
  /** Missing entries are enabled by default. */
  modelPrefs?: Record<string, ProviderModelPref>;
  /** Legacy input folded into modelPrefs when the hub loads this config. */
  readonly disabledModels?: string[];
  modelsFetchedAt: string | null;
  modelsSource: 'live' | 'preset';
}

export type ProviderPatch = Partial<Omit<ProviderConfig, 'modelPrefs' | 'disabledModels'>> & {
  modelPrefs?: ProviderModelPrefsPatch;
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
  status?: ProviderRuntimeStatus;
}

export interface ProvidersConfigFile {
  schemaVersion: number;
  onboardingCompleted: boolean;
  onboardingCompletedAt: string | null;
  providers: ProviderConfig[];
  /** Keep Claude's migrated synonyms pinned across fetches and user alias edits. */
  claudeLegacyModelPins?: Record<string, string>;
}

export interface SessionRecord {
  id: string;
  title: string;
  description: string;
  description_locked?: number;
  project_domain?: DomainName | null;
  lead_provider?: ProviderId | null;
  lead_model?: string | null;
  project_id: string;
  worktree_enabled: number;
  worktree_branch: string | null;
  worktree_path: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  archived_at?: string | null;
  last_active_at?: string | null;
}

export interface AgentRunRecord {
  error_acked_at?: string | null;
  id: string;
  session_id: string;
  herdr_id: string;
  parent_agent_id: string | null;
  name: string;
  role: string;
  provider: ProviderId;
  model: string;
  status: AgentStatus;
  tokens_in: number;
  tokens_out: number;
  summary: string;
  created_at: string;
  updated_at: string;
}

export interface AgentEdgeRecord {
  id: string;
  session_id: string;
  from_agent_id: string;
  to_agent_id: string;
  edge_type: 'spawn' | 'message';
  label: string;
  created_at: string;
}

/** `UNASSIGNED`: a file outside the domain folders; never synced. */
export type NoteDomain = DomainName | 'UNASSIGNED';

export interface VaultNoteRecord {
  id: string;
  folder: string;
  title: string;
  is_proposal: number;
  domain: NoteDomain;
  project_id: string | null;
  author: string;
  status: ProposalStatus;
  version: number;
  autosave_stamp: string | null;
  tags_json: string;
  markdown: string;
  updated_at: string;
  /** Vault-relative path; null only for rows that predate files being canonical. */
  rel_path: string | null;
  disk_sha: string | null;
  /** Status last declared by the file's frontmatter. */
  file_status: string | null;
  aliases_json?: string | null;
  origin_session_id?: string | null;
  header_error?: string | null;
  deleted_at: string | null;
  conflict: number;
  conflict_copy?: number;
  written_version?: number | null;
  repair_at?: number | null;
  status_warning?: number | null;
  delete_pending?: number | null;
  returned_path?: string | null;
  returned_sha?: string | null;
  /** Where the hub moved the file when it soft-deleted the note (vault-relative, under .trash). */
  trash_path?: string | null;
}

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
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
}

export interface ResearchSessionRecord {
  id: string;
  title: string;
  provider: ProviderId;
  model: string;
  archived: number;
  messages_json: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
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

export interface RunActivityDiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface RunActivityDiff {
  filePath: string;
  additions: number;
  removals: number;
  lines: RunActivityDiffLine[];
  truncated?: boolean;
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

export interface ProviderQuotaLimit {
  id: string;
  label: string;
  window: '5h' | 'weekly' | 'monthly' | 'other';
  usedPct: number;
  remainingPct: number;
  resetsAt: string | null;
  severity: 'normal' | 'warning' | 'critical';
  note?: string;
}

export interface ProviderUsageLimitSnapshot {
  provider: ProviderId;
  displayName: string;
  planLabel?: string;
  available: boolean;
  limits: ProviderQuotaLimit[];
  note?: string;
  error?: string;
  checkedAt: string;
}

export interface UsageEventRecord {
  id: number;
  session_id: string | null;
  herdr_id: string | null;
  role: string | null;
  provider: ProviderId;
  model: string;
  domain: DomainName;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  duration_ms: number;
  source: 'exact' | 'estimated';
  created_at: string;
}

export interface FileEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink';
  size?: number;
  mtimeMs?: number;
  ignored: boolean;
  /** `.git` and protected paths: no expansion or destructive actions. */
  locked?: boolean;
}

export type FileStatusKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';

export interface FileStatusEntry {
  path: string;
  x: string;
  y: string;
  kind: FileStatusKind;
  origPath?: string;
}
