import type { DomainName, ProviderEntry, ProviderId, ProviderModelOption, RouteTarget, RoutingConfig, RoutingModelInfo } from '../types';

export function allowedLeadProviders(providers: ProviderEntry[], domain: DomainName | undefined) {
  return domain === 'WORK' ? providers.filter(p => p.allowInWorkDomain === true) : providers;
}

export function newSessionLead(
  routing: RoutingConfig | null, providers: ProviderEntry[], domain: DomainName | undefined, lead: RouteTarget | null,
  remoteDirectory = false,
) {
  const { primaryLead, secondaryLead } = resolveLeadTargets(routing);
  const allowed = allowedLeadProviders(providers, domain);
  const canSelect = (target: RouteTarget) => !(remoteDirectory && target.provider === 'codex') &&
    (domain !== 'WORK' || allowed.some(p => p.id === target.provider));
  const chosenLead = lead && canSelect(lead) ? lead : undefined;
  const selectedLead = chosenLead ?? (canSelect(primaryLead) ? primaryLead :
    routing?.defaultOrchestratorFallback && canSelect(secondaryLead) ? secondaryLead : undefined);
  const notice = remoteDirectory && !selectedLead ? 'Choose a lead available for this SSH directory.' :
    remoteDirectory && !chosenLead && primaryLead.provider === 'codex' ? 'Using the fallback lead because Codex is unavailable over SSH.' :
    !selectedLead ? 'Choose a lead allowed in WORK.' :
    !chosenLead && selectedLead === secondaryLead ? 'Using the fallback lead because WORK blocks the default.' : undefined;
  return { primaryLead, secondaryLead, chosenLead, selectedLead, notice };
}

export interface LeadProviderPreset {
  provider: ProviderId;
  label: string;
  models: Array<{ value: string; label: string }>;
}

export const LEAD_PROVIDER_PRESETS: LeadProviderPreset[] = [
  {
    provider: 'claude',
    label: 'Claude',
    models: [
      { value: 'haiku', label: 'Haiku' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'opus', label: 'Opus' },
    ],
  },
  {
    provider: 'gemini-neon',
    label: 'Antigravity',
    models: [
      { value: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { value: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
      { value: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
      { value: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
      { value: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
      { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
      { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
      { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
      { value: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
      { value: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    ],
  },
  {
    provider: 'codex',
    label: 'Codex CLI',
    models: [],
  },
  {
    provider: 'opencode',
    label: 'OpenCode',
    models: [
      { value: 'default', label: 'Default' },
      { value: 'opencode/big-pickle', label: 'Big Pickle' },
      { value: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek v4.1 Flash (Free)' },
      { value: 'opencode/glm-5.3-flash-free', label: 'GLM 5.3 Flash (Free)' },
      { value: 'opencode/nemotron-3.5-super-vl-free', label: 'Nemotron 3.5 Super (Free)' },
    ],
  },
  {
    provider: 'ollama',
    label: 'Ollama',
    models: [
      { value: 'qwen2.5-coder:32b', label: 'qwen2.5-coder:32b' },
      { value: 'deepseek-r1:32b', label: 'deepseek-r1:32b' },
    ],
  },
];

export function getLeadProviderPreset(provider: string): LeadProviderPreset | undefined {
  return LEAD_PROVIDER_PRESETS.find((p) => p.provider === provider);
}

export function defaultModelForProvider(provider: ProviderId): string {
  const preset = getLeadProviderPreset(provider);
  return preset && preset.models.length > 0 ? preset.models[0].value : 'default';
}

/** Models the user has left enabled; use for pickers. */
export function mergeProviderModels(entry: ProviderEntry): ProviderModelOption[] {
  return providerRoutingModels(entry).filter((m) => m.enabled).map((m) => ({ ...m, label: m.alias ?? m.label }));
}

export function isModelSentinel(value: string): boolean {
  return value === 'default' || value === 'auto';
}

export function supportedModelEfforts(provider: string | Pick<ProviderEntry, 'supportsEffort'>, model: RoutingModelInfo): string[] | undefined {
  if (isModelSentinel(model.value) || (typeof provider !== 'string' && !provider.supportsEffort)) return [];
  return model.efforts;
}

export function applyModelPreferences(entry: ProviderEntry, model: RoutingModelInfo): RoutingModelInfo {
  const pref = Object.hasOwn(entry.modelPrefs ?? {}, model.value) ? entry.modelPrefs?.[model.value] : undefined;
  const enabled = isModelSentinel(model.value) || (pref?.enabled ?? !entry.disabledModels?.includes(model.value));
  return {
    ...model,
    alias: pref?.alias,
    usage: pref?.usage,
    effort: pref?.effort,
    enabled,
    variants: entry.variants?.filter((variant) => variant.model === model.value)
      .map((variant) => ({ ...variant, enabled: enabled && variant.enabled })),
  };
}

/** Catalog fallback when the routing models endpoint is unavailable. */
export function providerRoutingModels(entry: ProviderEntry): RoutingModelInfo[] {
  const models = new Map(allProviderModels(entry).map((model) => [model.value, model]));
  const stale = new Set<string>();
  for (const model of entry.staleModels ?? []) {
    if (models.has(model.value)) continue;
    models.set(model.value, model);
    stale.add(model.value);
  }
  for (const value of [
    ...(!entry.latestOnly ? Object.keys(entry.modelPrefs ?? {}) : []),
    ...(entry.variants ?? []).map((variant) => variant.model),
  ]) {
    if (models.has(value) || isModelSentinel(value)) continue;
    models.set(value, { value, label: value });
    stale.add(value);
  }
  return [...models.values()].map((model) => applyModelPreferences(entry, {
    ...model, enabled: true, stale: stale.has(model.value) || undefined,
  }));
}

/** The latest fetched models, or the provider preset before its first fetch. */
export function allProviderModels(entry: ProviderEntry): ProviderModelOption[] {
  if (entry.cachedModels && entry.cachedModels.length > 0) {
    return entry.cachedModels;
  }
  const preset = getLeadProviderPreset(entry.id);
  if (preset && preset.models.length > 0) {
    return preset.models.map((m) => ({ value: m.value, label: m.label, kind: 'model' }));
  }
  return [{ value: entry.defaultModel || 'default', label: entry.defaultModel || 'Default', kind: 'model' }];
}

export function getEnabledProviders(entries: ProviderEntry[]): ProviderEntry[] {
  return entries.filter((p) => p.enabled);
}

export function isProviderReady(entry: ProviderEntry): boolean {
  return Boolean(entry.status?.ready);
}

export function getModelContextWindow(provider?: string, model?: string): number {
  const p = (provider || '').toLowerCase();
  const m = (model || '').toLowerCase();
  if (m.includes('1m')) return 1_000_000;
  if (p === 'gemini-neon') {
    if (m.includes('claude')) return 200_000;
    return 1_000_000;
  }
  if (p === 'claude' || p === 'codex') return 200_000;
  if (p === 'opencode') return 128_000;
  if (p === 'ollama') return 64_000;
  return 200_000;
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

/** Primary and secondary Lead choices from routing config, with built-in fallbacks. */
export function resolveLeadTargets(routing: RoutingConfig | null): {
  primaryLead: RouteTarget;
  secondaryLead: RouteTarget;
} {
  return {
    primaryLead: routing?.defaultOrchestrator || { provider: 'claude', model: 'sonnet' },
    secondaryLead: routing?.defaultOrchestratorFallback || { provider: 'gemini-neon', model: 'gemini-4-neon-medium' },
  };
}

/**
 * ADE chat (rich transcript + reasoning trace) is officially supported for Lead agents only on
 * Claude Code and on Antigravity with Gemini or Claude models. Anything else should use the TUI.
 */
export function isAdeSupportedLead(provider: string | undefined, model: string | undefined): boolean {
  const p = (provider || '').toLowerCase();
  const m = (model || '').toLowerCase();
  if (p === 'claude') return true;
  if (p === 'gemini-neon' || p === 'antigravity') {
    return /gemini|claude|sonnet|opus|haiku/.test(m);
  }
  return false;
}

/** Display-only: drops the redundant `opencode/` namespace. The raw value is still what gets sent to the CLI. */
export function displayModelName(model: string | undefined | null): string {
  return (model || '').replace(/^opencode\//, '');
}
