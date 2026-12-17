import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { codexRequest } from './codexRpc.js';
import type { DependencyManager, DependencyStatusItem } from './deps.js';
import { buildHcEnv } from './herdr.js';
import type {
  ProviderConfig,
  ProviderEntry,
  ProviderModelOption,
  ProviderRuntimeStatus,
  ProvidersConfigFile,
  ProviderTransport,
} from './types.js';

const execFileAsync = promisify(execFile);

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{1,31}$/;

const BUILTIN_PRESET_MODELS: Record<string, ProviderModelOption[]> = {
  claude: [
    { value: 'sonnet', label: 'Claude Sonnet (default)', kind: 'model' },
    { value: 'opus', label: 'Claude Opus', kind: 'model' },
    { value: 'haiku', label: 'Claude Haiku', kind: 'model' },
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
};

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
      const retiring = Boolean(m.upgrade || m.upgradeInfo) || /^legacy\b/i.test(m.description || '');
      if (m.model && !m.hidden && !retiring) models.push({ value: m.model, label: m.displayName || m.model, kind: 'model' });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return models.length > 0 ? [{ value: 'default', label: 'Default', kind: 'model' }, ...models] : [];
}

/**
 * Models offered to the signed-in Claude Code account, read from the Anthropic models endpoint with
 * the same OAuth token Claude Code uses. Each model line (sonnet, opus, haiku, ...) first gets its
 * alias, which Claude Code resolves to the newest model of that line, then the pinned model ids.
 */
async function fetchClaudeModels(): Promise<ProviderModelOption[]> {
  type ClaudeModel = {
    id?: string;
    display_name?: string;
    line?: string;
    created_at?: string;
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
    .filter((m) => m.id && !m.retires_at && (!m.lifecycle || m.lifecycle === 'active'))
    .sort((a, b) => Date.parse(b.created_at || '') - Date.parse(a.created_at || ''));
  const out: ProviderModelOption[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    const line = m.line;
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out.push({ value: line, label: `Claude ${line.charAt(0).toUpperCase()}${line.slice(1)} (latest)`, kind: 'model' });
  }
  for (const m of models) out.push({ value: m.id as string, label: m.display_name || (m.id as string), kind: 'model' });
  return out;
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
function bearer(key: string): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/** A refused key, told apart from an endpoint that cannot be reached at all. */
function keyProblem(status: number, key: string): string | null {
  if (status !== 401 && status !== 403) return null;
  return key ? `API key rejected (HTTP ${status})` : `API key required: set OLLAMA_API_KEY in .env (HTTP ${status})`;
}

export class ProviderRegistry {
  private readonly configPath: string;
  private readonly examplePath: string;
  private readonly ollamaConfigPath: string;
  private readonly depsManager: DependencyManager;
  private config: ProvidersConfigFile;
  private statusById = new Map<string, ProviderRuntimeStatus>();
  private checkedAt: string | null = null;

  private readonly ollamaKey: string;

  constructor(rootDir: string, depsManager: DependencyManager, hasExistingSessions: boolean, ollamaKey = '') {
    this.ollamaKey = ollamaKey.trim();
    this.configPath = path.join(rootDir, 'config/providers.json');
    this.examplePath = path.join(rootDir, 'config/providers.example.json');
    this.ollamaConfigPath = path.join(rootDir, 'config/ollama.json');
    this.depsManager = depsManager;
    this.config = this.loadInitialConfig(hasExistingSessions);
  }

  private loadInitialConfig(hasExistingSessions: boolean): ProvidersConfigFile {
    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as ProvidersConfigFile;
        if (Array.isArray(parsed.providers)) {
          return this.hydrateOllamaUrl(this.dropRetiredProviders(parsed));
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

    const hydrated = this.hydrateOllamaUrl(base);
    this.persist(hydrated);
    return hydrated;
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
    fs.writeFileSync(this.configPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  }

  private toEntry(p: ProviderConfig): ProviderEntry {
    const status = this.statusById.get(p.id);
    return status ? { ...p, status } : { ...p };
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

        // HTTP reachability check for ollama-http / openai-http
        if (prov.transport === 'ollama-http' || prov.transport === 'openai-http') {
          const base = normalizeBaseUrl(prov.baseUrl);
          if (base) {
            const probeUrl =
              prov.transport === 'ollama-http' ? `${base}/api/tags` : `${base}/v1/models`;
            try {
              const key = prov.transport === 'ollama-http' ? this.ollamaKey : '';
              const res = await fetch(probeUrl, { headers: bearer(key), signal: AbortSignal.timeout(3_000) });
              endpointReachable = res.ok;
              if (!res.ok) {
                error =
                  (prov.transport === 'ollama-http' && keyProblem(res.status, key)) ||
                  `HTTP ${res.status} from ${probeUrl}`;
              }
            } catch (err) {
              endpointReachable = false;
              error = err instanceof Error ? err.message : String(err);
            }
          } else {
            endpointReachable = false;
          }
        }

        const ready =
          prov.transport === 'ollama-http' || prov.transport === 'openai-http'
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

  updateProvider(id: string, patch: Partial<ProviderConfig>): ProviderEntry | null {
    const prov = this.config.providers.find((p) => p.id === id);
    if (!prov) return null;

    if (typeof patch.name === 'string' && patch.name.trim()) prov.name = patch.name.trim();
    if (typeof patch.enabled === 'boolean') prov.enabled = patch.enabled;
    if (typeof patch.command === 'string') prov.command = patch.command.trim() || undefined;
    if (Array.isArray(patch.args)) prov.args = patch.args.map((a) => String(a));
    if (typeof patch.baseUrl === 'string') prov.baseUrl = normalizeBaseUrl(patch.baseUrl);
    if (typeof patch.modelsCmd === 'string') prov.modelsCmd = patch.modelsCmd.trim() || undefined;
    if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim()) {
      prov.defaultModel = patch.defaultModel.trim();
    }
    if (Array.isArray(patch.disabledModels)) {
      prov.disabledModels = patch.disabledModels.map(String);
    }
    if (typeof patch.allowInWorkDomain === 'boolean') {
      prov.allowInWorkDomain = patch.allowInWorkDomain;
    }

    if (prov.id === 'ollama') {
      this.syncOllamaConfig(prov.baseUrl, prov.defaultModel);
    }

    this.persist();
    return this.toEntry(prov);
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
      input.transport === 'ollama-http' || input.transport === 'openai-http' ? input.transport : 'cli';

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
      command: input.command?.trim() || undefined,
      args: Array.isArray(input.args) ? input.args.map(String) : [],
      baseUrl: normalizeBaseUrl(input.baseUrl),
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
        }
      } else if (prov.id === 'claude') {
        discovered = await fetchClaudeModels();
      } else if (prov.id === 'codex') {
        discovered = await fetchCodexModels();
      } else if (prov.id === 'opencode') {
        const parsedCmd = splitSimpleCommand(prov.modelsCmd || 'opencode models');
        if (parsedCmd) {
          const { stdout } = await execFileAsync(parsedCmd[0], parsedCmd[1], { timeout: 10_000, env });
          const parsed: ProviderModelOption[] = [{ value: 'default', label: 'Default', kind: 'model' }];
          for (const rawLine of stdout.split('\n')) {
            const line = rawLine.trim();
            if (!line || !line.includes('/')) continue;
            parsed.push({ value: line, label: line, kind: 'model' });
          }
          if (parsed.length > 1) discovered = parsed;
        }
      } else if (prov.transport === 'ollama-http') {
        const base = normalizeBaseUrl(prov.baseUrl || 'http://127.0.0.1:11434');
        let httpOk = false;
        let refused: string | null = null;
        if (base) {
          try {
            const res = await fetch(`${base}/api/tags`, {
              headers: bearer(this.ollamaKey),
              signal: AbortSignal.timeout(5_000),
            });
            if (!res.ok) {
              // Listing the local daemon instead would hide that this endpoint refused us.
              refused = keyProblem(res.status, this.ollamaKey);
              fetchError = refused ?? `HTTP ${res.status} from ${base}/api/tags`;
            } else {
              httpOk = true;
              const data = (await res.json()) as { models?: Array<{ name?: string }> };
              for (const m of data.models || []) {
                if (m.name) discovered.push({ value: m.name, label: m.name, kind: 'model' });
              }
            }
          } catch (err) {
            fetchError = err instanceof Error ? err.message : String(err);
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
            if (!fetchError) fetchError = err instanceof Error ? err.message : String(err);
          }
        }
      } else if (prov.transport === 'openai-http') {
        const base = normalizeBaseUrl(prov.baseUrl);
        if (base) {
          const res = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(5_000) });
          if (!res.ok) throw new Error(`HTTP ${res.status} from ${base}/v1/models`);
          const data = (await res.json()) as { data?: Array<{ id?: string }> };
          for (const item of data.data || []) {
            if (item.id) discovered.push({ value: item.id, label: item.id, kind: 'model' });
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
      fetchError = err instanceof Error ? err.message : String(err);
    }

    if (discovered.length > 0) {
      prov.cachedModels = discovered;
      prov.modelsSource = 'live';
      prov.modelsFetchedAt = now;
      if (!discovered.some((m) => m.value === prov.defaultModel)) {
        prov.defaultModel = (discovered.find((m) => !prov.disabledModels?.includes(m.value)) || discovered[0]).value;
      }
      this.persist();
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
    prov.modelsSource = 'preset';
    prov.modelsFetchedAt = now;
    this.persist();

    return {
      id: prov.id,
      models: prov.cachedModels,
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

  getAllRoutingModels(): Record<string, Array<{ value: string; label: string }>> {
    const out: Record<string, Array<{ value: string; label: string }>> = {};
    for (const p of this.config.providers) {
      const list =
        p.cachedModels.length > 0
          ? p.cachedModels
          : BUILTIN_PRESET_MODELS[p.id] || [{ value: p.defaultModel || 'default', label: p.defaultModel || 'Default' }];
      const disabled = new Set(p.disabledModels);
      out[p.id] = list.filter((m) => !disabled.has(m.value)).map((m) => ({ value: m.value, label: m.label }));
    }
    return out;
  }
}
