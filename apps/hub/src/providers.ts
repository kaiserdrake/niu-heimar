import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { codexRequest } from './codexRpc.js';
import type { DependencyManager, DependencyStatusItem } from './deps.js';
import { redactSecrets } from './guard.js';
import { buildHcEnv, resolveOpencodeBin } from './herdr.js';
import { applyLatestOnly, parseModelFamily } from './modelFamily.js';
import { ProviderSecretStore } from './providerSecrets.js';
import { openAiUrl } from './openaiUrl.js';
import type {
  DomainName,
  ModelVariant,
  ProviderApiKeyInfo,
  ProviderCapability,
  ProviderConfig,
  ProviderEntry,
  ProviderModelOption,
  ProviderModelPref,
  ProviderPatch,
  ProviderRuntimeStatus,
  ProvidersConfigFile,
  ProviderTransport,
  RouteTargetStatus,
  RoutingConfigFile,
  RoutingInfo,
  RoutingModelInfo,
  RoutingProblem,
} from './types.js';
import { RESEARCH_CLIS } from './researchCli.js';

const execFileAsync = promisify(execFile);

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{1,31}$/;
const MODEL_ALIAS_RE = /^[A-Za-z0-9._-]{1,40}$/;
const VARIANT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EFFORT_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const AGY_EFFORT_SUFFIX = /-(?:none|low|medium|high|xhigh|max)$/i;
const MAX_MODEL_USAGE_LENGTH = 300;
const MODEL_SENTINELS = new Set(['default', 'auto']);

// Until a live model can be pinned, Claude's CLI accepts these offline synonyms.
const CLAUDE_LEGACY_SYNONYMS = new Map([
  ['sonnet', /^claude-(?:\d+(?:[.-]\d+)*-)?sonnet(?:-|$)/i],
  ['opus', /^claude-(?:\d+(?:[.-]\d+)*-)?opus(?:-|$)/i],
  ['haiku', /^claude-(?:\d+(?:[.-]\d+)*-)?haiku(?:-|$)/i],
  ['fable', /^claude-(?:\d+(?:[.-]\d+)*-)?fable(?:-|$)/i],
]);

const BUILTIN_PRESET_MODELS: Record<string, ProviderModelOption[]> = {
  claude: [
    { value: 'sonnet', label: 'Claude Sonnet', kind: 'model' },
    { value: 'opus', label: 'Claude Opus', kind: 'model' },
    { value: 'haiku', label: 'Claude Haiku', kind: 'model' },
    { value: 'fable', label: 'Claude Fable', kind: 'model' },
  ],
  'gemini-neon': [
    { value: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)', kind: 'model' },
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', kind: 'model' },
    { value: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', kind: 'model' },
    { value: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)', kind: 'model' },
    { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', kind: 'model' },
    { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', kind: 'agent' },
  ],
  codex: [{ value: 'default', label: 'Default', kind: 'model' }],
  opencode: [
    { value: 'default', label: 'Default', kind: 'model' },
    { value: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek v4.1 Flash (Free)', kind: 'model' },
    { value: 'opencode/glm-5.3-flash-free', label: 'GLM 5.3 Flash (Free)', kind: 'model' },
    { value: 'opencode/big-pickle', label: 'Big Pickle', kind: 'model' },
  ],
  ollama: [
    { value: 'qwen2.5-coder:32b', label: 'qwen2.5-coder:32b', kind: 'model' },
    { value: 'deepseek-r1:32b', label: 'deepseek-r1:32b', kind: 'model' },
  ],
  'gemini-api': [
    { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', kind: 'model' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', kind: 'model' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', kind: 'model' },
  ],
};

function defaultCapabilitiesForTransport(transport: ProviderTransport): ProviderCapability[] {
  switch (transport) {
    case 'gemini-http':
      return ['research'];
    case 'ollama-http':
      return ['agent', 'research'];
    case 'openai-http':
      return ['research'];
    default:
      return ['agent'];
  }
}

function defaultGeminiApiProvider(enabled: boolean): ProviderConfig {
  return {
    id: 'gemini-api',
    name: 'Google Gemini API',
    builtIn: true,
    enabled,
    transport: 'gemini-http',
    capabilities: ['research'],
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKeyEnv: 'GEMINI_API_KEY',
    allowInWorkDomain: true,
    defaultModel: 'gemini-4-hydrogen',
    cachedModels: BUILTIN_PRESET_MODELS['gemini-api'].map((m) => ({ ...m })),
    modelsFetchedAt: null,
    modelsSource: 'preset',
  };
}

/**
 * Current models for the signed-in Codex account; `default` stays first so Codex may pick its own.
 * Codex publishes no retirement date, so a model counts as on its way out when it names a
 * replacement (`upgrade`) or describes itself as legacy.
 */
async function fetchCodexModels(): Promise<ProviderModelOption[]> {
  type CodexModel = {
    model?: string;
    displayName?: string;
    description?: string;
    hidden?: boolean;
    upgrade?: string | null;
    upgradeInfo?: object | null;
  };
  type Page = { data?: CodexModel[]; nextCursor?: string | null };
  const models: ProviderModelOption[] = [];
  let cursor: string | null | undefined;
  do {
    const page: Page = await codexRequest<Page>('model/list', cursor ? { cursor } : {});
    for (const m of page.data || []) {
      const description = typeof m.description === 'string' ? m.description.trim().slice(0, 200).trimEnd() : '';
      const retiring = Boolean(m.upgrade || m.upgradeInfo) || /^legacy\b/i.test(description);
      if (m.model && !m.hidden && !retiring && !MODEL_SENTINELS.has(m.model)) {
        models.push({ value: m.model, label: m.displayName || m.model, kind: 'model', description: description || undefined });
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (!models.length) return [];
  const metadata = await fetchCodexEfforts();
  return [
    { value: 'default', label: 'Default', kind: 'model' },
    ...models.map((model) => ({ ...model, ...metadata.get(model.value) })),
  ];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isEffort(value: unknown): value is string {
  return typeof value === 'string' && EFFORT_RE.test(value);
}

type OpenCodeVariantFlags = { tui: boolean; run: boolean; reason?: string };
let openCodeVariantProbe: Promise<OpenCodeVariantFlags> | undefined;

function probeOpenCodeVariant(): Promise<OpenCodeVariantFlags> {
  // This path is unverified until a real installation advertises the flag.
  return openCodeVariantProbe ??= (async () => {
    const probe = async (args: string[]) => {
      try {
        const { stdout, stderr } = await execFileAsync(resolveOpencodeBin(), args, {
          env: buildHcEnv(), timeout: 5_000, maxBuffer: 256 * 1024,
        });
        return { variant: /^\s*(?:-\w,\s*)?--variant(?=\s|[=<])/m.test(`${stdout}\n${stderr}`) };
      } catch (err) {
        return { variant: false, missing: (err as NodeJS.ErrnoException).code === 'ENOENT' };
      }
    };
    const [run, tui] = await Promise.all([probe(['run', '--help']), probe(['--help'])]);
    // Do not cache a missing binary, so installing OpenCode later is picked up without a hub restart.
    if (run.missing && tui.missing) openCodeVariantProbe = undefined;
    return {
      run: run.variant,
      tui: tui.variant,
      reason: run.variant || tui.variant ? undefined : run.missing && tui.missing
        ? 'OpenCode is not installed here. The probe could not verify --variant.'
        : 'The installed OpenCode help did not verify --variant.',
    };
  })();
}

async function fetchOpenCodeEfforts(): Promise<Map<string, string[]>> {
  const efforts = new Map<string, string[]>();
  try {
    const { stdout } = await execFileAsync(resolveOpencodeBin(), ['models', '--verbose'], {
      env: buildHcEnv(), timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
    });
    // The v1 verbose catalog prints an unindented provider/model followed by its JSON record.
    const records = stdout.split(/^([\w.-]+\/[\w./:@+-]+)[ \t]*\r?\n/gm);
    for (let i = 1; i + 1 < records.length; i += 2) {
      try {
        const model = asRecord(JSON.parse(records[i + 1]));
        const variants = asRecord(model?.variants);
        const levels = Object.entries(variants ?? {})
          .filter(([id, settings]) => {
            const variant = asRecord(settings);
            return isEffort(id) && variant !== undefined && variant.disabled !== true;
          })
          .map(([id]) => id);
        efforts.set(records[i], levels);
      } catch { /* Unrecognized metadata leaves this model unverified. */ }
    }
  } catch { /* Older versions may not expose a verbose catalog. */ }
  return efforts;
}

const OLLAMA_THINK_LEVELS = ['low', 'medium', 'high'] as const;

async function probeOllamaThinking(base: string, key: string, model: string, signal: AbortSignal): Promise<{
  efforts?: string[];
  toggleOnly?: boolean;
}> {
  // Unverified against a real install here. Require thinking capability from the actual endpoint.
  try {
    const res = await fetch(`${base}/api/show`, {
      method: 'POST',
      headers: { ...bearer(key), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal,
    });
    if (!res.ok) return {};
    const data = asRecord(await res.json());
    if (!Array.isArray(data?.capabilities)) return {};
    if (!data.capabilities.includes('thinking')) return { efforts: [] };
    const values = asRecord(data.thinking)?.values;
    if (Array.isArray(values)) {
      const efforts = OLLAMA_THINK_LEVELS.filter((level) => values.includes(level));
      return { efforts, toggleOnly: values.includes(true) && values.every((value) => typeof value === 'boolean') };
    }
    // Older Ollama responses omit thinking.values. GPT-OSS supports the documented named levels.
    const family = asRecord(data.details)?.family;
    const architecture = asRecord(data.model_info)?.['general.architecture'];
    return family === 'gptoss' || architecture === 'gptoss'
      ? { efforts: [...OLLAMA_THINK_LEVELS] }
      : { efforts: [], toggleOnly: true };
  } catch {
    return {};
  }
}

async function fetchCodexEfforts(): Promise<Map<string, Pick<ProviderModelOption, 'efforts' | 'defaultEffort'>>> {
  function parseCatalog(raw: string) {
    const models = asRecord(JSON.parse(raw))?.models;
    const result = new Map<string, Pick<ProviderModelOption, 'efforts' | 'defaultEffort'>>();
    if (!Array.isArray(models)) return result;
    for (const item of models) {
      const model = asRecord(item);
      if (typeof model?.slug !== 'string') continue;
      const levels = model.supported_reasoning_levels;
      const efforts = Array.isArray(levels)
        ? levels.map((level) => asRecord(level)?.effort).filter(isEffort)
        : undefined;
      const defaultEffort = isEffort(model.default_reasoning_level) ? model.default_reasoning_level : undefined;
      if (efforts !== undefined || defaultEffort !== undefined) {
        result.set(model.slug, { efforts, defaultEffort });
      }
    }
    return result;
  }

  const env = buildHcEnv();
  try {
    const { stdout } = await execFileAsync('codex', ['debug', 'models'], { env, timeout: 5_000, maxBuffer: 8 * 1024 * 1024 });
    const models = parseCatalog(stdout);
    if (models.size) return models;
  } catch { /* Older Codex versions may only expose the on-disk catalog. */ }
  try {
    return parseCatalog(fs.readFileSync(path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'), 'utf8'));
  } catch {
    return new Map();
  }
}

async function cliEfforts(command: string): Promise<string[] | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(command, ['--help'], { env: buildHcEnv(), timeout: 4_000 });
    const help = `${stdout}\n${stderr}`;
    const match = /^\s*--effort\b[^\n(]*(?:\n[ \t]+)?\(([^\n)]+)\)/m.exec(help);
    const levels = match?.[1].split(/[,|]/).map((level) => level.trim());
    if (levels?.length && levels.every(isEffort)) return levels;
  } catch { /* Leave capability unknown when help is unavailable. */ }
  return undefined;
}

function claudeModelEfforts(capabilities: unknown): string[] | undefined {
  const effort = asRecord(asRecord(capabilities)?.effort);
  if (!effort) return undefined;
  if (effort.supported === false) return [];
  const levels = Object.entries(effort).filter(([level, capability]) =>
    isEffort(level) && typeof asRecord(capability)?.supported === 'boolean');
  return levels.length ? levels.filter(([, capability]) => asRecord(capability)?.supported === true)
    .map(([level]) => level) : undefined;
}

function claudeModelDescription(capabilities: unknown, maxInputTokens: unknown, createdAt: unknown): string | undefined {
  const caps = asRecord(capabilities);
  const parts: string[] = [];
  for (const [capability, label] of [[caps?.image_input ?? caps?.vision, 'Vision'], [caps?.thinking, 'Thinking']] as const) {
    if (capability === true || asRecord(capability)?.supported === true) parts.push(label);
  }
  const context = maxInputTokens ?? caps?.max_input_tokens ?? caps?.context_window;
  if (typeof context === 'number' && Number.isSafeInteger(context) && context > 0) {
    const size = context % 1_000_000 === 0 ? `${context / 1_000_000}M`
      : context % 1_000 === 0 ? `${context / 1_000}K` : String(context);
    parts.push(`${size} ${maxInputTokens != null || caps?.max_input_tokens != null ? 'input tokens' : 'context'}`);
  }
  if (typeof createdAt === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(createdAt) && Number.isFinite(Date.parse(createdAt))) {
    parts.push(`Released ${createdAt.slice(0, 10)}`);
  }
  return parts.join(', ') || undefined;
}

/** Pinned models offered to the signed-in Claude Code account via the Anthropic models endpoint. */
async function fetchClaudeModels(): Promise<ProviderModelOption[]> {
  type ClaudeModel = {
    id?: string;
    display_name?: string;
    line?: unknown;
    created_at?: string;
    capabilities?: unknown;
    max_input_tokens?: unknown;
    lifecycle?: string;
    retires_at?: string | null;
  };
  const credPath = path.join(os.homedir(), '.claude', '.credentials.json');
  let token = '';
  try {
    const raw = JSON.parse(fs.readFileSync(credPath, 'utf8')) as { claudeAiOauth?: { accessToken?: string } };
    token = raw.claudeAiOauth?.accessToken || '';
  } catch {
    throw new Error('Not signed in to Claude Code (~/.claude/.credentials.json unreadable)');
  }
  if (!token) throw new Error('No OAuth token found in ~/.claude/.credentials.json');
  const live: ClaudeModel[] = [];
  let after: string | undefined;
  do {
    const url = new URL('https://api.anthropic.com/v1/models');
    url.searchParams.set('limit', '100');
    if (after) url.searchParams.set('after_id', after);
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`Anthropic models endpoint returned HTTP ${res.status}`);
    const page = (await res.json()) as { data?: ClaudeModel[]; has_more?: boolean; last_id?: string };
    live.push(...(page.data || []));
    after = page.has_more ? page.last_id : undefined;
  } while (after);

  const models = live
    .filter((m): m is ClaudeModel & { id: string } =>
      typeof m?.id === 'string' && m.id.length > 0 && !MODEL_SENTINELS.has(m.id) &&
      !CLAUDE_LEGACY_SYNONYMS.has(m.id) && !m.retires_at && (!m.lifecycle || m.lifecycle === 'active'))
    .sort((a, b) => (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0));
  if (models.length === 0) return [];
  const effortsByModel = new Map(models.map((model) => [model.id, claudeModelEfforts(model.capabilities)]));
  const fallbackEfforts = [...effortsByModel.values()].includes(undefined) ? await cliEfforts('claude') : undefined;
  return [
    { value: 'default', label: 'Default', kind: 'model' },
    ...models.map((m): ProviderModelOption => ({
      value: m.id,
      label: m.display_name || m.id,
      kind: 'model',
      description: claudeModelDescription(m.capabilities, m.max_input_tokens, m.created_at),
      line: typeof m.line === 'string' || m.line === null ? m.line : undefined,
      createdAt: typeof m.created_at === 'string' ? m.created_at : undefined,
      efforts: effortsByModel.get(m.id) ?? fallbackEfforts,
    })),
  ];
}

function splitSimpleCommand(cmd: string): [string, string[]] | null {
  const tokens = cmd
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const bin = tokens[0];
  // Reject shell metacharacters so execFile stays safe
  if (/[;&|`$<>\\]/.test(cmd)) return null;
  return [bin, tokens.slice(1)];
}

function normalizeBaseUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return `http://${trimmed}`;
  return trimmed;
}

export interface RegisterProviderInput {
  id: string;
  name: string;
  transport: ProviderTransport;
  command?: string;
  args?: string[];
  baseUrl?: string;
  modelsCmd?: string;
  defaultModel?: string;
  allowInWorkDomain?: boolean;
}

/** Header for an Ollama endpoint behind a gateway; a plain local Ollama ignores it. */
export function bearer(key: string): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/** A refused key, told apart from an endpoint that cannot be reached at all. */
function keyProblem(status: number, key: string, transport: ProviderTransport): string | null {
  if (status !== 401 && status !== 403) return null;
  if (key) return `API key rejected (HTTP ${status})`;
  const fix = transport === 'ollama-http' ? 'set OLLAMA_API_KEY in .env' : 'add one on the provider card';
  return `API key required: ${fix} (HTTP ${status})`;
}

function* routingTargets(routing: RoutingConfigFile): Generator<[string, { provider: string; model: string; effort?: string }]> {
  if (routing.defaultOrchestrator) yield ['defaultOrchestrator', routing.defaultOrchestrator];
  if (routing.defaultOrchestratorFallback) yield ['defaultOrchestratorFallback', routing.defaultOrchestratorFallback];
  if (routing.researchDefault) yield ['researchDefault', routing.researchDefault];
  if (routing.researchDefault?.fallback) yield ['researchDefault.fallback', routing.researchDefault.fallback];
  const tables = [['', routing], ...(routing.presets ?? []).map((preset, i) =>
    [`presets.${i}.`, preset] as const)] as const;
  for (const [prefix, table] of tables) {
    for (const section of ['roles', 'taskRoutes'] as const) {
      for (const [key, rule] of Object.entries(table[section] ?? {})) {
        const location = `${prefix}${section}.${key}`;
        if (rule.default) yield [`${location}.default`, rule.default];
        if (rule.fallback) yield [`${location}.fallback`, rule.fallback];
        for (const [level, target] of Object.entries(rule.byComplexity ?? {})) {
          if (target) yield [`${location}.byComplexity.${level}`, target];
        }
      }
    }
  }
}

function writeJson(file: string, value: unknown): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function foldLegacyModelPrefs(cfg: ProvidersConfigFile): ProvidersConfigFile {
  cfg.providers = cfg.providers.map(({ disabledModels, ...provider }) => {
    // Hand-written configs may leave the model cache out.
    provider.cachedModels ??= [];
    if (provider.id === 'claude') {
      provider.cachedModels = provider.cachedModels.filter((m) =>
        !CLAUDE_LEGACY_SYNONYMS.has(m.value) || !m.label.endsWith(' (latest)'));
    }
    if (!Array.isArray(disabledModels) || disabledModels.length === 0) return provider;
    const legacyPrefs = Object.fromEntries(disabledModels.map((value) => [value, { enabled: false }]));
    return { ...provider, modelPrefs: { ...legacyPrefs, ...provider.modelPrefs } };
  });
  return cfg;
}

function getModelPref(provider: ProviderConfig, value: string): ProviderModelPref | undefined {
  const prefs = provider.modelPrefs;
  return prefs && Object.hasOwn(prefs, value) ? prefs[value] : undefined;
}

function hasModelOverrides(pref: ProviderModelPref): boolean {
  return Boolean(pref.alias || pref.usage || pref.effort || pref.enabled === false);
}

function latestOnlyReason(provider: ProviderConfig): string | undefined {
  if (provider.id === 'ollama' || provider.transport === 'ollama-http') {
    return "Local models are installed by you. Size tags like :32b aren't versions.";
  }
  return undefined;
}

function withModelFamily(provider: ProviderConfig, model: ProviderModelOption): ProviderModelOption {
  if (latestOnlyReason(provider) || MODEL_SENTINELS.has(model.value) || model.kind === 'agent' ||
      (model.family && model.version)) return model;
  const family = parseModelFamily(provider.id, model.value, model);
  return family ? { ...model, ...family } : model;
}

function referencesModel(provider: ProviderConfig, model: string, routes: ReadonlySet<string>): boolean {
  const alias = getModelPref(provider, model)?.alias;
  return routes.has(model) ||
    (alias !== undefined && routes.has(alias.toLowerCase())) ||
    (provider.variants?.some((variant) => variant.model === model && routes.has(variant.alias.toLowerCase())) ?? false);
}

type EffortDiscovery = {
  models: Map<string, string[] | undefined>;
  reason: string;
  baseUrl?: string;
  openCode?: OpenCodeVariantFlags;
};

function effortReason(provider: ProviderConfig, discovery?: EffortDiscovery): string | undefined {
  if (!provider.builtIn) return 'No effort levels are advertised by this endpoint.';
  switch (provider.id) {
    case 'opencode':
    case 'ollama':
      if (discovery && [...discovery.models.values()].some((levels) => levels?.length)) return undefined;
      return discovery?.reason ?? `${provider.name} effort support is unverified until a live model probe succeeds.`;
    case 'claude':
    case 'codex':
    case 'gemini-neon':
      return provider.cachedModels?.some((model) => model.efforts?.length)
        ? undefined : 'No effort levels were discovered for the current models.';
    default: return 'No effort levels are advertised by this provider.';
  }
}

type ProviderUpdateError =
  | { ok: false; code: 400; error: 'invalid-model-prefs' | 'invalid-alias' | 'invalid-usage' | 'invalid-default-model' | 'invalid-variants' | 'invalid-effort' | 'latest-only-unsupported' }
  | { ok: false; code: 409; error: 'alias-conflict' | 'variant-conflict'; with: string };

type ProviderUpdateResult =
  | { ok: true; provider: ProviderEntry }
  | ProviderUpdateError;

type RouteValidation = { reason: 'ok' } | Pick<RoutingProblem, 'reason' | 'effort' | 'supported'>;

export class ProviderRegistry {
  private readonly configPath: string;
  private readonly examplePath: string;
  private readonly ollamaConfigPath: string;
  private readonly routingPath: string;
  private readonly routingExamplePath: string;
  private readonly depsManager: DependencyManager;
  private config: ProvidersConfigFile;
  private statusById = new Map<string, ProviderRuntimeStatus>();
  private checkedAt: string | null = null;
  private readonly warnedUnknownEfforts = new Set<string>();
  // Only live discovery in this hub run can authorize effort for these two providers.
  private readonly effortDiscoveries = new WeakMap<ProviderModelOption[], EffortDiscovery>();

  private readonly secretStore: ProviderSecretStore;

  constructor(
    rootDir: string,
    depsManager: DependencyManager,
    hasExistingSessions: boolean,
    secretStoreOrOllamaKey: ProviderSecretStore | string = new ProviderSecretStore(),
    private readonly onRoutingMigrated?: () => void,
  ) {
    if (typeof secretStoreOrOllamaKey === 'string') {
      const envKeys = new Map<string, { key: string; envVar: string }>();
      if (secretStoreOrOllamaKey.trim()) {
        envKeys.set('ollama', { key: secretStoreOrOllamaKey.trim(), envVar: 'OLLAMA_API_KEY' });
      }
      this.secretStore = new ProviderSecretStore(undefined, envKeys);
    } else {
      this.secretStore = secretStoreOrOllamaKey;
    }
    this.configPath = path.join(rootDir, 'config/providers.json');
    this.examplePath = path.join(rootDir, 'config/providers.example.json');
    this.ollamaConfigPath = path.join(rootDir, 'config/ollama.json');
    this.routingPath = path.join(rootDir, 'config/routing.json');
    this.routingExamplePath = path.join(rootDir, 'config/routing.example.json');
    this.depsManager = depsManager;
    this.config = this.loadInitialConfig(hasExistingSessions);
    this.migrateLegacyRouting();
  }

  private getProviderKey(providerId: string): string {
    return this.secretStore.getKey(providerId);
  }

  private getProviderCapabilities(p: ProviderConfig): ProviderCapability[] {
    const capabilities = Array.isArray(p.capabilities) && p.capabilities.length > 0
      ? p.capabilities
      : defaultCapabilitiesForTransport(p.transport);
    // Added here so configs saved before Research could run these CLIs pick it up.
    return p.transport === 'cli' && (RESEARCH_CLIS as readonly string[]).includes(p.id) && !capabilities.includes('research')
      ? [...capabilities, 'research']
      : capabilities;
  }

  private getProviderApiKeyInfo(p: ProviderConfig): ProviderApiKeyInfo {
    const supported = p.transport !== 'cli';
    const required = p.transport === 'gemini-http';
    const envVar =
      p.apiKeyEnv ||
      (p.id === 'gemini-api' ? 'GEMINI_API_KEY' : p.id === 'ollama' ? 'OLLAMA_API_KEY' : undefined);
    return this.secretStore.getMetadata(p.id, { supported, required, envVar });
  }

  private loadInitialConfig(hasExistingSessions: boolean): ProvidersConfigFile {
    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as ProvidersConfigFile;
        if (Array.isArray(parsed.providers)) {
          return this.ensureBuiltInDefaults(this.hydrateOllamaUrl(this.dropRetiredProviders(foldLegacyModelPrefs(parsed))));
        }
      } catch {
        // Fall through to example template
      }
    }

    let base: ProvidersConfigFile;
    if (fs.existsSync(this.examplePath)) {
      base = JSON.parse(fs.readFileSync(this.examplePath, 'utf8')) as ProvidersConfigFile;
    } else {
      base = {
        schemaVersion: 1,
        onboardingCompleted: false,
        onboardingCompletedAt: null,
        providers: [],
      };
    }

    // Existing installs upgrading with sessions already present shouldn't be interrupted by onboarding
    if (hasExistingSessions) {
      base.onboardingCompleted = true;
      base.onboardingCompletedAt = new Date().toISOString();
    }

    const hydrated = this.ensureBuiltInDefaults(this.hydrateOllamaUrl(foldLegacyModelPrefs(base)), false);
    this.persist(hydrated);
    return hydrated;
  }

  private ensureBuiltInDefaults(cfg: ProvidersConfigFile, persistOnChange = true): ProvidersConfigFile {
    let changed = false;
    if (!cfg.providers.some((p) => p.id === 'gemini-api')) {
      const enabled = Boolean(this.getProviderKey('gemini-api'));
      cfg.providers.push(defaultGeminiApiProvider(enabled));
      changed = true;
    }
    for (const p of cfg.providers) {
      if (!Array.isArray(p.capabilities) || p.capabilities.length === 0) {
        p.capabilities = defaultCapabilitiesForTransport(p.transport);
        changed = true;
      }
      if (p.id === 'ollama' && !p.apiKeyEnv) {
        p.apiKeyEnv = 'OLLAMA_API_KEY';
        changed = true;
      }
      if (p.id === 'gemini-api' && !p.apiKeyEnv) {
        p.apiKeyEnv = 'GEMINI_API_KEY';
        changed = true;
      }
    }
    if (changed && persistOnChange) {
      this.persist(cfg);
    }
    return cfg;
  }

  /** The built-in `gemini` provider duplicated Antigravity (both drove `agy`) and was removed. */
  private dropRetiredProviders(cfg: ProvidersConfigFile): ProvidersConfigFile {
    const kept = cfg.providers.filter((p) => !(p.id === 'gemini' && p.builtIn));
    if (kept.length !== cfg.providers.length) {
      cfg.providers = kept;
      this.persist(cfg);
    }
    return cfg;
  }

  private hydrateOllamaUrl(cfg: ProvidersConfigFile): ProvidersConfigFile {
    try {
      if (fs.existsSync(this.ollamaConfigPath)) {
        const ollamaCfg = JSON.parse(fs.readFileSync(this.ollamaConfigPath, 'utf8')) as {
          endpoints?: Array<{ baseUrl?: string; defaultModel?: string }>;
        };
        const first = ollamaCfg.endpoints?.[0];
        const ollamaProv = cfg.providers.find((p) => p.id === 'ollama');
        if (ollamaProv && first?.baseUrl && !ollamaProv.baseUrl) {
          ollamaProv.baseUrl = normalizeBaseUrl(first.baseUrl);
        }
      }
    } catch {
      // ignore malformed ollama.json
    }
    return cfg;
  }

  private syncOllamaConfig(baseUrl?: string, defaultModel?: string): void {
    if (!baseUrl) return;
    try {
      if (!fs.existsSync(this.ollamaConfigPath)) return;
      const ollamaCfg = JSON.parse(fs.readFileSync(this.ollamaConfigPath, 'utf8')) as {
        endpoints?: Array<{ baseUrl?: string; defaultModel?: string }>;
      };
      if (Array.isArray(ollamaCfg.endpoints) && ollamaCfg.endpoints.length > 0) {
        ollamaCfg.endpoints[0].baseUrl = baseUrl;
        if (defaultModel) ollamaCfg.endpoints[0].defaultModel = defaultModel;
        fs.writeFileSync(this.ollamaConfigPath, `${JSON.stringify(ollamaCfg, null, 2)}\n`, 'utf8');
      }
    } catch {
      // best-effort sync
    }
  }

  private persist(cfg: ProvidersConfigFile = this.config): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    writeJson(this.configPath, cfg);
  }

  private migrateLegacyRouting(): boolean {
    const claude = this.config.providers.find((p) => p.id === 'claude');
    if (!claude) return false;
    const pinnedByLine = new Map<string, string>();
    for (const [line, pattern] of CLAUDE_LEGACY_SYNONYMS) {
      const newest = claude.cachedModels.find((m) => m.line === undefined ? pattern.test(m.value) : m.line === line);
      if (newest) pinnedByLine.set(line, newest.value);
    }
    const pins = { ...this.config.claudeLegacyModelPins };
    if (pinnedByLine.size === 0 && Object.keys(pins).length === 0) return false;
    // Without a routing.json the template is in use; the built-in synonyms keep it valid, so do not create an override.
    const source = this.routingPath;
    if (!fs.existsSync(source)) return false;
    let raw: string;
    let routing: RoutingConfigFile;
    try {
      raw = fs.readFileSync(source, 'utf8');
      routing = JSON.parse(raw) as RoutingConfigFile;
    } catch {
      return false;
    }
    const prefs = { ...claude.modelPrefs };
    let routingChanged = false;
    let pinsChanged = false;
    for (const [, target] of routingTargets(routing)) {
      if (target.provider !== 'claude' || !CLAUDE_LEGACY_SYNONYMS.has(target.model)) continue;
      const legacy = target.model;
      const pinned = pins[legacy] ?? pinnedByLine.get(legacy);
      if (!pinned) continue;
      if (!pins[legacy]) {
        const aliasTaken = Object.entries(prefs).some(([value, pref]) =>
          value !== pinned && pref.alias?.toLowerCase() === legacy) ||
          claude.variants?.some((variant) => variant.alias.toLowerCase() === legacy);
        const alias = prefs[pinned]?.alias ?? (aliasTaken ? undefined : legacy);
        const usage = prefs[pinned]?.usage ?? prefs[legacy]?.usage;
        const effort = prefs[pinned]?.effort ?? prefs[legacy]?.effort;
        const enabled = prefs[pinned]?.enabled !== false && prefs[legacy]?.enabled !== false;
        const pref = { alias, usage, effort, enabled };
        if (hasModelOverrides(pref)) prefs[pinned] = pref;
        else delete prefs[pinned];
        pins[legacy] = pinned;
        pinsChanged = true;
      }
      target.model = pinned;
      routingChanged = true;
    }
    if (!routingChanged) return false;

    // Persist pins before routing so an interrupted rewrite can retry with the same IDs.
    if (pinsChanged) {
      const next = {
        ...this.config,
        claudeLegacyModelPins: pins,
        providers: this.config.providers.map((p) => p === claude ? { ...claude, modelPrefs: prefs } : p),
      };
      this.persist(next);
      claude.modelPrefs = prefs;
      this.config.claudeLegacyModelPins = pins;
    }
    const timestamp = new Date().toISOString().replaceAll(':', '-');
    try {
      fs.writeFileSync(`${this.routingPath}.bak-${timestamp}`, raw, { mode: 0o600, flag: 'wx' });
    } catch (err) {
      // An identical backup from the same instant already holds this text.
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    writeJson(this.routingPath, routing);
    return true;
  }

  private toEntry(p: ProviderConfig): ProviderEntry {
    const status = this.statusById.get(p.id);
    const supportsLatestOnlyReason = latestOnlyReason(p);
    const supportsEffortReason = effortReason(p, this.effortDiscovery(p));
    return {
      ...p,
      capabilities: this.getProviderCapabilities(p),
      apiKey: this.getProviderApiKeyInfo(p),
      cachedModels: p.cachedModels.map((model) => this.withDiscoveredEfforts(p, model)),
      staleModels: p.staleModels?.map((model) => this.withDiscoveredEfforts(p, model)),
      supportsLatestOnly: supportsLatestOnlyReason === undefined,
      supportsLatestOnlyReason,
      supportsEffort: supportsEffortReason === undefined,
      supportsEffortReason,
      ...(status ? { status } : {}),
    };
  }

  private effortDiscovery(provider: ProviderConfig): EffortDiscovery | undefined {
    const discovery = this.effortDiscoveries.get(provider.cachedModels);
    if (provider.id === 'ollama' && discovery?.baseUrl !== normalizeBaseUrl(provider.baseUrl || 'http://127.0.0.1:11434')) {
      return undefined;
    }
    return discovery;
  }

  private withDiscoveredEfforts(provider: ProviderConfig, model: ProviderModelOption): ProviderModelOption {
    if (provider.id !== 'opencode' && provider.id !== 'ollama') return model;
    const efforts = this.effortDiscovery(provider)?.models.get(model.value);
    return { ...model, efforts, defaultEffort: undefined };
  }

  /** Launches require a verified level for this exact model and CLI entry point. */
  getProbedEffortLaunch(provider: string, model: string, effort: string | undefined, mode: 'tui' | 'run'):
    { opencodeVariant?: boolean; ollamaBaseUrl?: string } {
    const entry = this.config.providers.find((p) => p.id === provider);
    if (!entry?.builtIn || !entry.enabled || !isEffort(effort)) return {};
    const discovery = this.effortDiscovery(entry);
    if (!discovery?.models.get(model.trim())?.includes(effort)) return {};
    if (provider === 'opencode' && discovery.openCode?.[mode]) return { opencodeVariant: true };
    if (provider === 'ollama') return { ollamaBaseUrl: discovery.baseUrl };
    return {};
  }

  private routedModels(): Map<string, Set<string>> {
    const models = new Map<string, Set<string>>();
    try {
      const file = fs.existsSync(this.routingPath) ? this.routingPath : this.routingExamplePath;
      const routing = JSON.parse(fs.readFileSync(file, 'utf8')) as RoutingConfigFile;
      for (const [, target] of routingTargets(routing)) {
        if (typeof target.model !== 'string') continue;
        const model = target.model.trim();
        const routed = models.get(target.provider) ?? new Set<string>();
        routed.add(model);
        routed.add(model.toLowerCase());
        const pinned = target.provider === 'claude' ? this.config.claudeLegacyModelPins?.[model.toLowerCase()] : undefined;
        if (pinned) routed.add(pinned);
        models.set(target.provider, routed);
      }
    } catch { /* A routing file may be unavailable. */ }
    return models;
  }

  getState(): {
    onboardingCompleted: boolean;
    onboardingCompletedAt: string | null;
    providers: ProviderEntry[];
    checkedAt: string | null;
  } {
    return {
      onboardingCompleted: this.config.onboardingCompleted,
      onboardingCompletedAt: this.config.onboardingCompletedAt,
      providers: this.config.providers.map((p) => this.toEntry(p)),
      checkedAt: this.checkedAt,
    };
  }

  isProviderAllowed(providerId: string, domain: DomainName): boolean {
    return domain !== 'WORK' || this.config.providers.find(p => p.id === providerId)?.allowInWorkDomain === true;
  }

  getProvider(id: string): ProviderEntry | undefined {
    const p = this.config.providers.find((x) => x.id === id);
    return p ? this.toEntry(p) : undefined;
  }

  async checkAll(ids?: string[]): Promise<{
    providers: ProviderEntry[];
    checkedAt: string;
  }> {
    const targetIds = ids && ids.length > 0 ? new Set(ids) : null;
    const targets = targetIds
      ? this.config.providers.filter((p) => targetIds.has(p.id))
      : this.config.providers;

    let depById = new Map<string, DependencyStatusItem>();
    try {
      const depReport = await this.depsManager.checkAll();
      depById = new Map(depReport.dependencies.map((d) => [d.id, d]));
    } catch {
      // ignore if deps check fails
    }

    const env = buildHcEnv();
    const now = new Date().toISOString();

    await Promise.all(
      targets.map(async (prov) => {
        const dep = prov.depId ? depById.get(prov.depId) : undefined;
        let installed = dep ? dep.installed : false;
        let version: string | null = dep && dep.installed ? dep.version : null;
        let authOk: boolean | null = dep ? dep.authOk : null;
        const authHint = dep?.authHint;
        const canInstall = dep ? dep.canInstall : false;
        const canUpdate = dep ? dep.canUpdate : false;
        let endpointReachable: boolean | undefined;
        let error: string | undefined;

        // If custom command or no depId, probe CLI directly via execFile
        if (!dep && prov.transport === 'cli' && prov.command) {
          const parsed = splitSimpleCommand(prov.command);
          if (parsed) {
            try {
              const { stdout, stderr } = await execFileAsync(parsed[0], [...parsed[1], '--version'], {
                env,
                timeout: 4_000,
              });
              installed = true;
              version = ((stdout || stderr || 'ok').split('\n')[0] || 'ok').trim();
            } catch {
              installed = false;
              version = null;
            }
          }
        }

        // HTTP reachability check for gemini-http
        if (prov.transport === 'gemini-http') {
          const base = normalizeBaseUrl(prov.baseUrl || 'https://generativelanguage.googleapis.com');
          const key = this.getProviderKey(prov.id);
          if (!key) {
            endpointReachable = false;
            authOk = false;
            error = 'API key required: configure GEMINI_API_KEY in Providers or .env';
          } else if (base) {
            const probeUrl = `${base}/v1beta/models?pageSize=1`;
            try {
              const res = await fetch(probeUrl, {
                headers: { 'x-goog-api-key': key },
                signal: AbortSignal.timeout(3_000),
              });
              if (res.ok) {
                endpointReachable = true;
                authOk = true;
              } else if (res.status === 400 || res.status === 401 || res.status === 403) {
                endpointReachable = false;
                authOk = false;
                error = redactSecrets(`API key rejected (HTTP ${res.status})`);
              } else {
                endpointReachable = false;
                error = redactSecrets(`HTTP ${res.status} from ${probeUrl}`);
              }
            } catch (err) {
              endpointReachable = false;
              error = redactSecrets(err instanceof Error ? err.message : String(err));
            }
          } else {
            endpointReachable = false;
          }
        }

        // HTTP reachability check for ollama-http / openai-http
        if (prov.transport === 'ollama-http' || prov.transport === 'openai-http') {
          const base = normalizeBaseUrl(prov.baseUrl);
          if (base) {
            const probeUrl =
              prov.transport === 'ollama-http' ? `${base}/api/tags` : openAiUrl(base, 'models');
            try {
              const key = this.getProviderKey(prov.id);
              const res = await fetch(probeUrl, { headers: bearer(key), signal: AbortSignal.timeout(3_000) });
              endpointReachable = res.ok;
              if (!res.ok) {
                error = redactSecrets(
                  keyProblem(res.status, key, prov.transport) ||
                  `HTTP ${res.status} from ${probeUrl}`,
                );
              }
            } catch (err) {
              endpointReachable = false;
              error = redactSecrets(err instanceof Error ? err.message : String(err));
            }
          } else {
            endpointReachable = false;
          }
        }

        const ready =
          prov.transport === 'gemini-http'
            ? endpointReachable === true && authOk === true
            : prov.transport === 'ollama-http' || prov.transport === 'openai-http'
              ? endpointReachable === true || (installed && authOk !== false)
              : installed && authOk !== false;

        this.statusById.set(prov.id, {
          installed,
          version,
          endpointReachable,
          authOk,
          authHint,
          canLogin: dep ? dep.canLogin : false,
          canInstall,
          canUpdate,
          ready,
          checkedAt: now,
          error,
        });
      })
    );

    this.checkedAt = now;
    return {
      providers: this.config.providers.map((p) => this.toEntry(p)),
      checkedAt: now,
    };
  }

  updateProvider(id: string, patch: ProviderPatch): ProviderUpdateResult | null {
    const existing = this.config.providers.find((p) => p.id === id);
    if (!existing) return null;
    if (patch.latestOnly === true && latestOnlyReason(existing)) {
      return { ok: false, code: 400, error: 'latest-only-unsupported' };
    }
    const prov = { ...existing };

    if (typeof patch.name === 'string' && patch.name.trim()) prov.name = patch.name.trim();
    if (typeof patch.enabled === 'boolean') prov.enabled = patch.enabled;
    if (typeof patch.command === 'string') prov.command = patch.command.trim() || undefined;
    if (Array.isArray(patch.args)) prov.args = patch.args.map((a) => String(a));
    if (typeof patch.baseUrl === 'string') prov.baseUrl = normalizeBaseUrl(patch.baseUrl);
    if (typeof patch.modelsCmd === 'string') prov.modelsCmd = patch.modelsCmd.trim() || undefined;
    const editedAliases = new Set<string>();
    if (patch.modelPrefs !== undefined) {
      const updates = asRecord(patch.modelPrefs);
      if (!updates) return { ok: false, code: 400, error: 'invalid-model-prefs' };
      const prefs = new Map(Object.entries(prov.modelPrefs ?? {}));
      for (const [value, input] of Object.entries(updates)) {
        const update = asRecord(input);
        if (!value.trim() || !update || ('enabled' in update && typeof update.enabled !== 'boolean')) {
          return { ok: false, code: 400, error: 'invalid-model-prefs' };
        }
        const pref: ProviderModelPref = { enabled: true, ...prefs.get(value) };
        if ('alias' in update) {
          if (typeof update.alias !== 'string') return { ok: false, code: 400, error: 'invalid-alias' };
          const alias = update.alias.trim();
          pref.alias = alias && alias.toLowerCase() !== value.toLowerCase() ? alias : undefined;
          if (pref.alias && !MODEL_ALIAS_RE.test(pref.alias)) return { ok: false, code: 400, error: 'invalid-alias' };
          editedAliases.add(value);
        }
        if ('usage' in update) {
          if (typeof update.usage !== 'string') return { ok: false, code: 400, error: 'invalid-usage' };
          const usage = update.usage.trim();
          if (usage.length > MAX_MODEL_USAGE_LENGTH) return { ok: false, code: 400, error: 'invalid-usage' };
          pref.usage = usage || undefined;
        }
        if ('effort' in update) {
          if (update.effort === '') pref.effort = undefined;
          else if (isEffort(update.effort) && this.isSupportedEffort(prov, value, update.effort)) {
            pref.effort = update.effort;
          } else return { ok: false, code: 400, error: 'invalid-effort' };
        }
        if (typeof update.enabled === 'boolean') pref.enabled = update.enabled;
        prefs.set(value, pref);
      }
      for (const [value, pref] of prefs) {
        if (!hasModelOverrides(pref)) prefs.delete(value);
      }

      prov.modelPrefs = Object.fromEntries(prefs);
    }
    const editedVariantAliases = new Set<string>();
    if (patch.variants !== undefined) {
      const error = this.patchVariants(prov, patch.variants, editedVariantAliases);
      if (error) return error;
    }
    const aliasError = this.checkAliases(prov, editedAliases, editedVariantAliases);
    if (aliasError) return aliasError;

    if (patch.defaultModel !== undefined || patch.defaultEffort !== undefined) {
      const requested = patch.defaultModel === undefined ? prov.defaultModel : patch.defaultModel;
      if (typeof requested !== 'string' || !requested.trim()) {
        return { ok: false, code: 400, error: 'invalid-default-model' };
      }
      const model = this.resolveModel(id, requested, prov);
      if (!model.known || (!MODEL_SENTINELS.has(model.value) && getModelPref(prov, model.value)?.enabled === false) ||
          (patch.modelPrefs !== undefined && !this.resolveModel(id, model.value).known)) {
        return { ok: false, code: 400, error: 'invalid-default-model' };
      }
      const effort = patch.defaultEffort === '' ? undefined
        : patch.defaultEffort === undefined ? model.effort : patch.defaultEffort;
      if (effort !== undefined) {
        if (!this.isSupportedEffort(prov, model.value, effort)) return { ok: false, code: 400, error: 'invalid-effort' };
        if (!prov.variants?.some((variant) => variant.model === model.value && variant.effort === effort && variant.enabled)) {
          return { ok: false, code: 400, error: 'invalid-default-model' };
        }
      }
      prov.defaultModel = model.value;
      prov.defaultEffort = effort;
    } else if (patch.variants !== undefined && prov.defaultEffort !== undefined &&
        !prov.variants?.some((variant) => variant.model === prov.defaultModel && variant.effort === prov.defaultEffort)) {
      prov.defaultEffort = undefined;
    }
    if (typeof patch.allowInWorkDomain === 'boolean') {
      prov.allowInWorkDomain = patch.allowInWorkDomain;
    }
    if (typeof patch.latestOnly === 'boolean') prov.latestOnly = patch.latestOnly;

    const next = { ...this.config, providers: this.config.providers.map((p) => p === existing ? prov : p) };
    this.persist(next);
    if (prov.id === 'ollama' && prov.baseUrl !== existing.baseUrl) {
      this.effortDiscoveries.delete(existing.cachedModels);
    }
    Object.assign(existing, prov);
    if (prov.id === 'ollama') {
      this.syncOllamaConfig(prov.baseUrl, prov.defaultModel);
    }

    return { ok: true, provider: this.toEntry(existing) };
  }

  private patchVariants(
    provider: ProviderConfig,
    input: unknown,
    editedAliases: Set<string>,
  ): ProviderUpdateError | undefined {
    const updates = asRecord(input);
    if (!updates) return { ok: false, code: 400, error: 'invalid-variants' };
    const variants = new Map<string, ModelVariant>(provider.variants?.map((variant) => [variant.id, variant]));
    for (const [id, change] of Object.entries(updates)) {
      if (!VARIANT_ID_RE.test(id)) return { ok: false, code: 400, error: 'invalid-variants' };
      if (change === null) {
        variants.delete(id);
        continue;
      }
      const update = asRecord(change);
      if (!update || ('enabled' in update && typeof update.enabled !== 'boolean')) {
        return { ok: false, code: 400, error: 'invalid-variants' };
      }
      const previous = variants.get(id);
      const modelInput = 'model' in update ? update.model : previous?.model;
      if (typeof modelInput !== 'string' || !modelInput.trim()) return { ok: false, code: 400, error: 'invalid-variants' };
      let model = modelInput;
      if ('model' in update || !previous) {
        const resolved = this.resolveModel(provider.id, modelInput, provider);
        if (!resolved.known || resolved.effort !== undefined) return { ok: false, code: 400, error: 'invalid-variants' };
        model = resolved.value;
      }
      const effort = 'effort' in update ? update.effort : previous?.effort;
      if (!isEffort(effort) || ((model !== previous?.model || effort !== previous?.effort) &&
          !this.isSupportedEffort(provider, model, effort))) return { ok: false, code: 400, error: 'invalid-effort' };
      const aliasInput = 'alias' in update ? update.alias : previous?.alias;
      if (typeof aliasInput !== 'string' || !MODEL_ALIAS_RE.test(aliasInput.trim())) {
        return { ok: false, code: 400, error: 'invalid-alias' };
      }
      const alias = aliasInput.trim();
      if (alias !== previous?.alias || model !== previous?.model) editedAliases.add(id);
      const usageInput = 'usage' in update ? update.usage : previous?.usage ?? '';
      if (typeof usageInput !== 'string' || usageInput.trim().length > MAX_MODEL_USAGE_LENGTH) {
        return { ok: false, code: 400, error: 'invalid-usage' };
      }
      const enabled = typeof update.enabled === 'boolean' ? update.enabled : previous?.enabled ?? true;
      variants.set(id, { id, model, effort, alias, usage: usageInput.trim() || undefined, enabled });
    }
    const pairs = new Map<string, string>();
    for (const variant of variants.values()) {
      const pair = JSON.stringify([variant.model, variant.effort]);
      const conflict = pairs.get(pair);
      if (conflict !== undefined) {
        return { ok: false, code: 409, error: 'variant-conflict', with: Object.hasOwn(updates, variant.id) ? conflict : variant.id };
      }
      pairs.set(pair, variant.id);
    }
    provider.variants = [...variants.values()];
    return undefined;
  }

  private checkAliases(
    provider: ProviderConfig,
    editedAliases: Set<string>,
    editedVariants: Set<string>,
  ): ProviderUpdateError | undefined {
    if (!editedAliases.size && !editedVariants.size) return undefined;
    const prefs = Object.entries(provider.modelPrefs ?? {});
    const variants = provider.variants ?? [];
    const realValues = new Set([...this.modelOptions(provider).map((m) => m.value), ...MODEL_SENTINELS]);
    for (const value of [provider.defaultModel, ...prefs.map(([model]) => model), ...variants.map((variant) => variant.model)]) {
      if (provider.id !== 'claude' || !CLAUDE_LEGACY_SYNONYMS.has(value)) realValues.add(value);
    }
    for (const [value, pref] of prefs) {
      if (!editedAliases.has(value) || !pref.alias) continue;
      const alias = pref.alias.toLowerCase();
      const conflict = [...realValues].find((other) => other !== value && other.toLowerCase() === alias) ??
        prefs.find(([other, p]) => other !== value && p.alias?.toLowerCase() === alias)?.[0] ??
        variants.find((variant) => variant.alias.toLowerCase() === alias)?.alias;
      if (conflict !== undefined) return { ok: false, code: 409, error: 'alias-conflict', with: conflict };
    }
    for (const variant of variants) {
      if (!editedVariants.has(variant.id)) continue;
      const alias = variant.alias.toLowerCase();
      const conflict = (variant.model.toLowerCase() === alias ? variant.model : undefined) ??
        [...realValues].find((value) => value.toLowerCase() === alias) ??
        prefs.find(([, pref]) => pref.alias?.toLowerCase() === alias)?.[0] ??
        variants.find((other) => other.id !== variant.id && other.alias.toLowerCase() === alias)?.alias;
      if (conflict !== undefined) return { ok: false, code: 409, error: 'alias-conflict', with: conflict };
    }
    return undefined;
  }

  registerProvider(input: RegisterProviderInput): { ok: true; provider: ProviderEntry } | { ok: false; code: number; error: string } {
    const id = (input.id || '').trim().toLowerCase();
    const name = (input.name || '').trim();
    if (!SLUG_RE.test(id)) {
      return {
        ok: false,
        code: 400,
        error: 'Provider ID must be 2–32 lowercase alphanumeric characters (hyphens/underscores allowed).',
      };
    }
    if (!name) {
      return { ok: false, code: 400, error: 'Display name is required.' };
    }
    if (this.config.providers.some((p) => p.id === id)) {
      return { ok: false, code: 409, error: `Provider "${id}" already exists.` };
    }
    const transport: ProviderTransport =
      input.transport === 'ollama-http' || input.transport === 'openai-http' || input.transport === 'gemini-http'
        ? input.transport
        : 'cli';

    if (transport === 'cli' && !(input.command || '').trim()) {
      return { ok: false, code: 400, error: 'CLI command is required for CLI providers.' };
    }
    if ((transport === 'ollama-http' || transport === 'openai-http') && !(input.baseUrl || '').trim()) {
      return { ok: false, code: 400, error: 'Base URL is required for HTTP providers.' };
    }
    if (input.modelsCmd && !splitSimpleCommand(input.modelsCmd)) {
      return { ok: false, code: 400, error: 'Model list command contains disallowed shell characters.' };
    }

    const created: ProviderConfig = {
      id,
      name,
      builtIn: false,
      enabled: true,
      transport,
      capabilities: defaultCapabilitiesForTransport(transport),
      command: input.command?.trim() || undefined,
      args: Array.isArray(input.args) ? input.args.map(String) : [],
      baseUrl: normalizeBaseUrl(input.baseUrl || (transport === 'gemini-http' ? 'https://generativelanguage.googleapis.com' : undefined)),
      modelsCmd: input.modelsCmd?.trim() || undefined,
      allowInWorkDomain: input.allowInWorkDomain !== false,
      defaultModel: input.defaultModel?.trim() || 'default',
      cachedModels: [{ value: input.defaultModel?.trim() || 'default', label: input.defaultModel?.trim() || 'Default', kind: 'model' }],
      modelsFetchedAt: null,
      modelsSource: 'preset',
    };

    this.config.providers.push(created);
    this.persist();
    return { ok: true, provider: this.toEntry(created) };
  }

  deleteProvider(id: string): { ok: true } | { ok: false; code: number; error: string } {
    const idx = this.config.providers.findIndex((p) => p.id === id);
    if (idx === -1) return { ok: false, code: 404, error: 'Provider not found.' };
    if (this.config.providers[idx].builtIn) {
      return { ok: false, code: 400, error: 'Built-in providers cannot be deleted; disable them instead.' };
    }
    this.config.providers.splice(idx, 1);
    this.statusById.delete(id);
    this.persist();
    return { ok: true };
  }

  async fetchModels(id: string): Promise<{
    id: string;
    models: ProviderModelOption[];
    source: 'live' | 'preset';
    fetchedAt: string;
    error?: string;
  } | null> {
    const prov = this.config.providers.find((p) => p.id === id);
    if (!prov) return null;

    const env = buildHcEnv();
    const now = new Date().toISOString();
    let discovered: ProviderModelOption[] = [];
    let fetchError: string | undefined;
    let effortDiscovery: EffortDiscovery | undefined;

    try {
      if (prov.id === 'gemini-neon') {
        const parsedCmd = splitSimpleCommand(prov.modelsCmd || 'agy models');
        if (parsedCmd) {
          const { stdout } = await execFileAsync(parsedCmd[0], parsedCmd[1], { timeout: 10_000, env });
          for (const rawLine of stdout.replace(/\r/g, '\n').split('\n')) {
            const line = rawLine.trim();
            if (!line || line.startsWith('Fetching') || /^[\u2800-\u28ff]/.test(line)) continue;
            const m = /^([a-zA-Z0-9._:/-]+)(?:\t|\s{2,})\s*(.+)$/.exec(line);
            if (m) {
              const val = m[1].trim();
              const label = m[2].trim();
              discovered.push({
                value: val,
                label,
                kind: val.includes('orchestrator') ? 'agent' : 'model',
              });
            }
          }
          if (discovered.some(({ value }) => !MODEL_SENTINELS.has(value) && !AGY_EFFORT_SUFFIX.test(value))) {
            const efforts = await cliEfforts(parsedCmd[0]);
            for (const model of discovered) {
              if (!MODEL_SENTINELS.has(model.value) && !AGY_EFFORT_SUFFIX.test(model.value)) model.efforts = efforts;
            }
          }
        }
      } else if (prov.id === 'claude') {
        discovered = await fetchClaudeModels();
      } else if (prov.id === 'codex') {
        discovered = await fetchCodexModels();
      } else if (prov.id === 'opencode') {
        const openCode = await probeOpenCodeVariant();
        effortDiscovery = {
          openCode,
          models: new Map(),
          reason: openCode.reason ?? 'OpenCode model variants remain unverified. The verbose catalog did not advertise effort levels.',
        };
        const parsedCmd = splitSimpleCommand(prov.modelsCmd || 'opencode models');
        if (parsedCmd) {
          const bin = parsedCmd[0] === 'opencode' ? resolveOpencodeBin() : parsedCmd[0];
          const { stdout } = await execFileAsync(bin, parsedCmd[1], { timeout: 10_000, env });
          const parsed: ProviderModelOption[] = [{ value: 'default', label: 'Default', kind: 'model' }];
          for (const rawLine of stdout.split('\n')) {
            const line = rawLine.trim();
            if (!line || !line.includes('/')) continue;
            parsed.push({ value: line, label: line, kind: 'model' });
          }
          if (parsed.length > 1) {
            discovered = parsed;
            if (openCode.tui || openCode.run) {
              const levels = await fetchOpenCodeEfforts();
              for (const model of discovered) {
                model.efforts = levels.get(model.value);
                effortDiscovery.models.set(model.value, model.efforts);
              }
            }
          }
        }
      } else if (prov.transport === 'ollama-http') {
        const base = normalizeBaseUrl(prov.baseUrl || 'http://127.0.0.1:11434');
        if (prov.id === 'ollama' && prov.builtIn) {
          effortDiscovery = {
            baseUrl: base, models: new Map(),
            reason: 'Ollama effort levels are unverified. The endpoint has not advertised named thinking levels.',
          };
        }
        let httpOk = false;
        let refused: string | null = null;
        const ollamaKey = this.getProviderKey(prov.id);
        if (base) {
          try {
            const res = await fetch(`${base}/api/tags`, {
              headers: bearer(ollamaKey),
              signal: AbortSignal.timeout(5_000),
            });
            if (!res.ok) {
              // Listing the local daemon instead would hide that this endpoint refused us.
              refused = keyProblem(res.status, ollamaKey, prov.transport);
              fetchError = redactSecrets(refused ?? `HTTP ${res.status} from ${base}/api/tags`);
            } else {
              httpOk = true;
              const data = (await res.json()) as { models?: Array<{ name?: string }> };
              for (const m of data.models || []) {
                if (m.name) discovered.push({ value: m.name, label: m.name, kind: 'model' });
              }
              if (effortDiscovery) {
                let toggleOnly = false;
                const signal = AbortSignal.timeout(5_000);
                for (let i = 0; i < discovered.length && !signal.aborted; i += 8) {
                  await Promise.all(discovered.slice(i, i + 8).map(async (model) => {
                    const thinking = await probeOllamaThinking(base, ollamaKey, model.value, signal);
                    model.efforts = thinking.efforts;
                    toggleOnly ||= thinking.toggleOnly === true;
                  }));
                }
                effortDiscovery.models = new Map(discovered.map((model) => [model.value, model.efforts]));
                if (toggleOnly) effortDiscovery.reason = 'Ollama only verified on/off thinking. Named levels are unverified.';
              }
            }
          } catch (err) {
            fetchError = redactSecrets(err instanceof Error ? err.message : String(err));
          }
        }
        // Fallback to local `ollama list` if HTTP probe failed
        if (!httpOk && !refused && discovered.length === 0) {
          try {
            const { stdout } = await execFileAsync(prov.command || 'ollama', ['list'], { timeout: 5_000, env });
            for (const rawLine of stdout.split('\n').slice(1)) {
              const name = rawLine.trim().split(/\s+/)[0];
              if (name) discovered.push({ value: name, label: name, kind: 'model' });
            }
            if (discovered.length > 0) fetchError = undefined;
          } catch (err) {
            if (!fetchError) fetchError = redactSecrets(err instanceof Error ? err.message : String(err));
          }
        }
      } else if (prov.transport === 'gemini-http') {
        const base = normalizeBaseUrl(prov.baseUrl || 'https://generativelanguage.googleapis.com');
        const key = this.getProviderKey(prov.id);
        if (!key) {
          throw new Error('API key required: configure GEMINI_API_KEY in Providers or .env');
        }
        if (base) {
          type GeminiModelItem = {
            name?: string;
            displayName?: string;
            description?: string;
            supportedGenerationMethods?: string[];
          };
          type GeminiModelsPage = { models?: GeminiModelItem[]; nextPageToken?: string };
          let pageToken: string | undefined;
          let pages = 0;
          do {
            const url = new URL(`${base}/v1beta/models`);
            url.searchParams.set('pageSize', '100');
            if (pageToken) url.searchParams.set('pageToken', pageToken);
            const res = await fetch(url.toString(), {
              headers: { 'x-goog-api-key': key },
              signal: AbortSignal.timeout(8_000),
            });
            if (!res.ok) {
              throw new Error(`HTTP ${res.status} from ${base}/v1beta/models`);
            }
            const page = (await res.json()) as GeminiModelsPage;
            for (const m of page.models || []) {
              const rawName = (m.name || '').trim();
              if (!rawName) continue;
              const modelId = rawName.replace(/^models\//, '');
              const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
              if (!methods.includes('generateContent')) continue;
              if (/(?:embedding|aqa|imagen|veo|tts)/i.test(modelId)) continue;
              discovered.push({
                value: modelId,
                label: m.displayName?.trim() || modelId,
                kind: 'model',
                description: m.description?.trim() || undefined,
              });
            }
            pageToken = page.nextPageToken || undefined;
            pages += 1;
          } while (pageToken && pages < 10);
        }
      } else if (prov.transport === 'openai-http') {
        const base = normalizeBaseUrl(prov.baseUrl);
        if (base) {
          const key = this.getProviderKey(prov.id);
          const url = openAiUrl(base, 'models');
          const res = await fetch(url, {
            headers: bearer(key),
            signal: AbortSignal.timeout(5_000),
          });
          if (!res.ok) throw new Error(keyProblem(res.status, key, prov.transport) ?? `HTTP ${res.status} from ${url}`);
          const data = (await res.json()) as { data?: Array<{ id?: string; created?: number }> };
          for (const item of data.data || []) {
            if (!item.id) continue;
            const created = typeof item.created === 'number' && item.created > 0 ? new Date(item.created * 1000) : undefined;
            const createdAt = created && Number.isFinite(created.getTime()) ? created.toISOString() : undefined;
            discovered.push({ value: item.id, label: item.id, kind: 'model', createdAt });
          }
        }
      } else if (prov.modelsCmd) {
        const parsedCmd = splitSimpleCommand(prov.modelsCmd);
        if (parsedCmd) {
          const { stdout } = await execFileAsync(parsedCmd[0], parsedCmd[1], { timeout: 10_000, env });
          for (const rawLine of stdout.split('\n')) {
            const line = rawLine.trim();
            if (!line) continue;
            const m = /^([a-zA-Z0-9._:/-]+)(?:\t|\s{2,})\s*(.+)$/.exec(line);
            if (m) {
              discovered.push({ value: m[1].trim(), label: m[2].trim(), kind: 'model' });
            } else {
              const tok = line.split(/\s+/)[0];
              if (tok) discovered.push({ value: tok, label: line, kind: 'model' });
            }
          }
        }
      }
    } catch (err) {
      fetchError = redactSecrets(err instanceof Error ? err.message : String(err));
    }

    // A provider may have been deleted and registered again while the fetch was in flight.
    if (!this.config.providers.includes(prov)) return null;
    if (discovered.length > 0) {
      const previous = new Map(this.modelOptions(prov).map((m) => [m.value, m]));
      const live = discovered.map((model) => withModelFamily(prov, model));
      const liveValues = new Set(live.map((m) => m.value));
      const outdated = new Set(applyLatestOnly(live).hidden.map((m) => m.value));
      const latestOnly = prov.latestOnly === true && latestOnlyReason(prov) === undefined;
      const routed = this.routedModels().get(prov.id) ?? new Set<string>();
      const current = live.map((m) => ({
        ...m,
        description: m.description?.trim() ? m.description : previous.get(m.value)?.description,
        notLatest: outdated.has(m.value) || undefined,
      }));
      const cachedModels = latestOnly ? current.filter((m) => !m.notLatest) : current;
      const staleModels: ProviderModelOption[] = [];
      // Use the live catalog as the comparison baseline. A disappeared model
      // cannot make another model outdated.
      const missing = [...previous.values()].filter((m) =>
        !liveValues.has(m.value) && !MODEL_SENTINELS.has(m.value) &&
        !(prov.id === 'claude' && CLAUDE_LEGACY_SYNONYMS.has(m.value)));
      for (const old of missing) {
        const model = withModelFamily(prov, old);
        const peers = live.filter((candidate) => model.family && candidate.family === model.family);
        const notLatest = peers.length > 0 && applyLatestOnly([...peers, model]).hidden.includes(model);
        staleModels.push({ ...model, notLatest: notLatest || undefined });
      }
      if (latestOnly) staleModels.push(...current.filter((m) => m.notLatest));
      const retainedModels = staleModels.filter((m) =>
        !latestOnly || !m.notLatest || referencesModel(prov, m.value, routed) ||
        (liveValues.has(m.value) && m.value === prov.defaultModel) ||
        getModelPref(prov, m.value)?.alias || prov.variants?.some((variant) => variant.model === m.value));
      let defaultModel = prov.defaultModel;
      if (!liveValues.has(defaultModel)) {
        const claudeLine = prov.id === 'claude' ? CLAUDE_LEGACY_SYNONYMS.get(defaultModel) : undefined;
        const pinnedDefault = claudeLine && cachedModels.find((m) =>
          m.line === undefined ? claudeLine.test(m.value) : m.line === defaultModel);
        defaultModel = (pinnedDefault ?? cachedModels.find((m) =>
          MODEL_SENTINELS.has(m.value) || getModelPref(prov, m.value)?.enabled !== false) ??
          cachedModels[0]).value;
      }
      const defaultEffort = defaultModel === prov.defaultModel ? prov.defaultEffort : undefined;
      const next: ProviderConfig = {
        ...prov, defaultModel, defaultEffort, cachedModels, staleModels: retainedModels, modelsSource: 'live', modelsFetchedAt: now,
      };
      this.persist({ ...this.config, providers: this.config.providers.map((p) => p === prov ? next : p) });
      if (effortDiscovery) this.effortDiscoveries.set(cachedModels, effortDiscovery);
      Object.assign(prov, next);
      if (prov.id === 'claude' && this.migrateLegacyRouting()) this.onRoutingMigrated?.();
      return {
        id: prov.id,
        models: prov.cachedModels,
        source: 'live',
        fetchedAt: now,
      };
    }

    // Fallback to existing cachedModels or built-in presets
    const fallback =
      prov.cachedModels.length > 0
        ? prov.cachedModels
        : BUILTIN_PRESET_MODELS[prov.id] || [{ value: prov.defaultModel || 'default', label: prov.defaultModel || 'Default', kind: 'model' }];
    prov.cachedModels = fallback;
    if (prov.modelsSource !== 'live') prov.modelsSource = 'preset';
    prov.modelsFetchedAt = now;
    this.persist();
    // A failed refresh must not wipe levels that an earlier fetch already verified.
    if (effortDiscovery && !this.effortDiscoveries.has(fallback)) this.effortDiscoveries.set(fallback, effortDiscovery);

    return {
      id: prov.id,
      models: prov.cachedModels.map((model) => this.withDiscoveredEfforts(prov, model)),
      source: 'preset',
      fetchedAt: now,
      error: fetchError,
    };
  }

  completeOnboarding(): { onboardingCompleted: boolean; onboardingCompletedAt: string } {
    const now = new Date().toISOString();
    this.config.onboardingCompleted = true;
    this.config.onboardingCompletedAt = now;
    this.persist();
    return { onboardingCompleted: true, onboardingCompletedAt: now };
  }

  private modelOptions(provider: ProviderConfig): ProviderModelOption[] {
    const current = provider.cachedModels.length > 0 ? provider.cachedModels
      : BUILTIN_PRESET_MODELS[provider.id] ?? [{ value: provider.defaultModel || 'default', label: provider.defaultModel || 'Default' }];
    return [...current, ...(provider.staleModels ?? [])];
  }

  private routingModels(provider: ProviderConfig, routed?: ReadonlySet<string>): RoutingModelInfo[] {
    const stale = new Set(provider.staleModels?.map((m) => m.value));
    const models = new Map(this.modelOptions(provider).map((m) => [m.value, m]));
    for (const value of Object.keys(provider.modelPrefs ?? {})) {
      if (models.has(value) || MODEL_SENTINELS.has(value)) continue;
      if (provider.latestOnly && latestOnlyReason(provider) === undefined) continue;
      if (provider.id === 'claude' && CLAUDE_LEGACY_SYNONYMS.has(value)) continue;
      models.set(value, { value, label: value });
      stale.add(value);
    }
    const variantsByModel = new Map<string, ModelVariant[]>();
    for (const variant of provider.variants ?? []) {
      const { model } = variant;
      const variants = variantsByModel.get(model);
      if (variants) variants.push(variant);
      else variantsByModel.set(model, [variant]);
      if (models.has(model)) continue;
      models.set(model, { value: model, label: model });
      stale.add(model);
    }
    return [...models.values()].map((option) => {
      const discovered = this.withDiscoveredEfforts(provider, option);
      const { value, label, description, defaultEffort, notLatest } = discovered;
      // The CLI capability wins: [] rules effort out (unsupported provider, suffixed ids), undefined means unknown.
      const efforts = this.modelEfforts(provider, value) ?? discovered.efforts;
      const pref = getModelPref(provider, value);
      const enabled = MODEL_SENTINELS.has(value) || pref?.enabled !== false;
      const variants = variantsByModel.get(value)?.map((variant) => ({ ...variant, enabled: enabled && variant.enabled }));
      return {
        value, label, description, alias: pref?.alias, usage: pref?.usage,
        enabled, efforts, defaultEffort, effort: pref?.effort,
        variants,
        notLatest,
        stale: (stale.has(value) && (!notLatest || !provider.latestOnly ||
          (routed !== undefined && referencesModel(provider, value, routed)))) || undefined,
      };
    });
  }

  getRoutingModels(): Record<string, RoutingModelInfo[]> {
    const routed = this.routedModels();
    return Object.fromEntries(this.config.providers.map((p) => [p.id, this.routingModels(p, routed.get(p.id))]));
  }

  getEnabledRoutingModels(domain?: DomainName): Record<string, RoutingModelInfo[]> {
    const routed = this.routedModels();
    return Object.fromEntries(this.config.providers
      .filter((p) => p.enabled && (domain !== 'WORK' || p.allowInWorkDomain))
      .map((p) => [p.id, this.routingModels(p, routed.get(p.id)).filter((m) => m.enabled).flatMap((model) => [
        model,
        ...(model.variants ?? []).filter((variant) => variant.enabled).map((variant): RoutingModelInfo => ({
          value: variant.model,
          label: variant.alias,
          alias: variant.alias,
          usage: variant.usage,
          enabled: variant.enabled,
          stale: model.stale,
          notLatest: model.notLatest,
          description: model.description,
          efforts: model.efforts,
          defaultEffort: model.defaultEffort,
          effort: variant.effort,
          variantId: variant.id,
        })),
      ])]));
  }

  getModelCatalog({ enabled, provider, domain }: { enabled: boolean; provider?: string; domain?: DomainName }) {
    const catalog = enabled ? this.getEnabledRoutingModels(domain) : this.getRoutingModels();
    return this.config.providers
      .filter((p) => (provider === undefined || p.id === provider) &&
        (domain !== 'WORK' || p.allowInWorkDomain) && (!enabled || p.enabled))
      .map((p) => {
        const defaultModel = this.resolveModel(p.id, p.defaultModel, p).value;
        return {
          id: p.id,
          name: p.name,
          enabled: p.enabled,
          supportsEffort: effortReason(p, this.effortDiscovery(p)) === undefined,
          supportsLatestOnly: latestOnlyReason(p) === undefined,
          models: catalog[p.id].filter((model) => !model.variantId).map((model) => ({
            value: model.value,
            label: model.label,
            alias: model.alias,
            description: model.description,
            usage: model.usage,
            enabled: model.enabled,
            efforts: model.efforts,
            defaultEffort: model.defaultEffort,
            effort: model.effort,
            isDefault: model.value === defaultModel,
            notLatest: model.notLatest,
            stale: model.stale,
            variants: (model.variants ?? []).filter((variant) => !enabled || variant.enabled)
              .map(({ id, alias, effort, usage, enabled }) => ({ id, alias, effort, usage, enabled })),
          })),
        };
      });
  }

  /** Model-level enablement. Provider/domain availability is checked by validateRouteTarget. */
  resolveModel(
    provider: string,
    input: string,
    entry = this.config.providers.find((p) => p.id === provider),
  ): { value: string; effort?: string; enabled: boolean; known: boolean } {
    const value = input.trim();
    if (MODEL_SENTINELS.has(value)) return { value, enabled: true, known: true };
    if (entry) {
      const key = value.toLowerCase();
      const legacy = provider === 'claude' && CLAUDE_LEGACY_SYNONYMS.has(key);
      const pinned = legacy ? this.config.claudeLegacyModelPins?.[key] : undefined;
      const models = this.routingModels(entry);
      const model = models.find((m) => m.value === value && !pinned) ??
        models.find((m) => m.alias?.toLowerCase() === key);
      if (model) return { value: model.value, enabled: model.enabled, known: true };
      for (const base of models) {
        const variant = base.variants?.find((item) => item.alias.toLowerCase() === key);
        if (variant) return { value: base.value, effort: variant.effort, enabled: variant.enabled, known: true };
      }
      if (legacy) {
        const resolved = pinned ?? key;
        return { value: resolved, enabled: getModelPref(entry, resolved)?.enabled !== false, known: true };
      }
    }
    return { value, enabled: false, known: false };
  }

  /** CLI capability. An empty list rules out effort, while undefined means discovery is unavailable. */
  supportedEfforts(provider: string, model: string): string[] | undefined {
    const entry = this.config.providers.find((p) => p.id === provider);
    return entry ? this.modelEfforts(entry, this.resolveModel(provider, model, entry).value) : [];
  }

  private modelEfforts(provider: ProviderConfig, model: string): string[] | undefined {
    if (!provider.builtIn || MODEL_SENTINELS.has(model) ||
        (provider.id === 'gemini-neon' && AGY_EFFORT_SUFFIX.test(model))) return [];
    if (provider.id === 'opencode' || provider.id === 'ollama') {
      const discovery = this.effortDiscovery(provider);
      return effortReason(provider, discovery) ? [] : discovery?.models.get(model);
    }
    // Preserve the existing unknown-level behavior for the CLIs with established effort flags.
    if (!['claude', 'codex', 'gemini-neon'].includes(provider.id)) return [];
    return this.modelOptions(provider).find(({ value }) => value === model)?.efforts;
  }

  private isSupportedEffort(provider: ProviderConfig, model: string, effort: unknown): boolean {
    if (!isEffort(effort)) return false;
    const supported = this.modelEfforts(provider, model);
    if (supported !== undefined) return supported.includes(effort);
    const key = `${provider.id}/${model}`;
    if (!this.warnedUnknownEfforts.has(key)) {
      this.warnedUnknownEfforts.add(key);
      console.warn(`[providers] Effort levels are unknown for ${key}; allowing any valid level`);
    }
    return true;
  }

  /** A named model uses its configured preference. Omit model to resolve the provider's starred default. */
  defaultEffort(provider: string, model?: string): string | undefined {
    const entry = this.config.providers.find((p) => p.id === provider);
    if (!entry) return undefined;
    const resolved = this.resolveModel(provider, model ?? entry.defaultModel, entry);
    return (model === undefined ? entry.defaultEffort : undefined) ?? resolved.effort ?? getModelPref(entry, resolved.value)?.effort;
  }

  validateRouteTarget(
    target: { provider: string; model: string; effort?: string },
    domain?: DomainName,
    opts?: { capability?: ProviderCapability },
  ): RouteTargetStatus {
    const provider = this.config.providers.find((p) => p.id === target.provider);
    if (!provider?.enabled || (domain === 'WORK' && !provider.allowInWorkDomain)) return 'provider-disabled';
    if (opts?.capability === 'research') {
      if (!this.getProviderCapabilities(provider).includes('research')) return 'research-unsupported';
      const apiKey = this.getProviderApiKeyInfo(provider);
      if (apiKey.required && !apiKey.configured) return 'api-key-missing';
    }
    return this.validateModelTarget(provider, target).reason;
  }

  private validateModelTarget(provider: ProviderConfig, target: { model: string; effort?: string }): RouteValidation {
    if (typeof target.model !== 'string') return { reason: 'unknown-model' };
    const model = this.resolveModel(provider.id, target.model, provider);
    if (!model.known) return { reason: 'unknown-model' };
    const explicit = target.effort === undefined ? model.effort : target.effort;
    const pref = getModelPref(provider, model.value);
    const effort = explicit === undefined ? pref?.effort : explicit;
    if ((!MODEL_SENTINELS.has(model.value) && pref?.enabled === false) ||
        (explicit !== undefined && provider.variants?.some((variant) =>
          variant.model === model.value && variant.effort === explicit && !variant.enabled))) {
      return { reason: 'disabled', effort };
    }
    if (effort !== undefined && !this.isSupportedEffort(provider, model.value, effort)) {
      return { reason: 'unsupported-effort', effort, supported: this.modelEfforts(provider, model.value) };
    }
    return { reason: 'ok' };
  }

  normalizeRoutingModels(routing: RoutingConfigFile): RoutingConfigFile {
    const next = structuredClone(routing);
    for (const [, target] of routingTargets(next)) {
      if (typeof target.model !== 'string') continue;
      const resolved = this.resolveModel(target.provider, target.model);
      if (resolved.known) {
        target.model = resolved.value;
        if (target.effort === undefined && resolved.effort !== undefined) target.effort = resolved.effort;
      }
    }
    return next;
  }

  getRoutingProblems(routing: RoutingConfigFile, domain?: DomainName): RoutingProblem[] {
    const problems: RoutingProblem[] = [];
    for (const [location, target] of routingTargets(routing)) {
      const provider = this.config.providers.find((p) => p.id === target.provider);
      const isResearch = location === 'researchDefault' || location === 'researchDefault.fallback';
      let result: RouteValidation;
      // The wiki curator ignores domains, so WORK restrictions don't apply to its targets.
      const restricted = domain === 'WORK' && !location.includes('.wiki-curator.');
      if (!provider?.enabled || (restricted && !provider.allowInWorkDomain)) {
        result = { reason: 'provider-disabled' };
      } else if (isResearch && !this.getProviderCapabilities(provider).includes('research')) {
        result = { reason: 'research-unsupported' };
      } else if (isResearch) {
        const apiKey = this.getProviderApiKeyInfo(provider);
        result = apiKey.required && !apiKey.configured
          ? { reason: 'api-key-missing' }
          : this.validateModelTarget(provider, target);
      } else {
        result = this.validateModelTarget(provider, target);
      }
      if (result.reason !== 'ok') {
        problems.push({ path: location, provider: target.provider, model: target.model, ...result });
      }
    }
    for (const provider of this.config.providers) {
      const result = this.validateModelTarget(provider, { model: provider.defaultModel, effort: provider.defaultEffort });
      if (result.reason === 'disabled' || result.reason === 'unsupported-effort') {
        problems.push({
          path: `providers.${provider.id}.defaultModel`, provider: provider.id, model: provider.defaultModel, ...result,
        });
      }
    }
    return problems;
  }

  getRoutingInfo(routing: RoutingConfigFile, domain?: DomainName): RoutingInfo[] {
    const outdated = new Map(this.config.providers
      .filter((p) => p.enabled && (domain !== 'WORK' || p.allowInWorkDomain))
      .map((p) => [p.id, new Set(this.modelOptions(p).filter((m) => m.notLatest).map((m) => m.value))] as const));
    const info: RoutingInfo[] = [];
    for (const [path, { provider, model }] of routingTargets(routing)) {
      const models = outdated.get(provider);
      if (!models?.size || typeof model !== 'string') continue;
      if (models.has(this.resolveModel(provider, model).value)) {
        info.push({ path, provider, model, reason: 'not-latest' });
      }
    }
    return info;
  }
}
