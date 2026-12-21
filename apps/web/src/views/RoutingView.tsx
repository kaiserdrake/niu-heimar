import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, ArrowLeftRight, CheckCircle2, Database, Globe, Info, Layers, Loader2, Play, ShieldCheck, Sparkles, Wrench, X } from 'lucide-react';
import { getRoutingProblems, hubFetch } from '../api';
import { applyModelPreferences, displayModelName, getLeadProviderPreset, providerRoutingModels } from '../lib/providers';
import {
  buildModelCatalog, formatRouteTarget, resolveCatalogTarget, routeProblemLabel, routingTargets, selectableRoutingModels,
  supportsTextTask,
  isEmbeddingModel,
  validateRouteTarget, type ModelCatalog, type RoutingModels,
} from '../lib/routingTable';
import { ModelAliasSection } from '../components/ModelAliasSection';
import { commitView, syncActivePreset, viewConfig } from '../lib/routingPresets';
import { RoutingPresetBar } from '../components/RoutingPresetBar';
import { RoutingTableTools } from '../components/RoutingTableTools';
import { getProviderColor, type ThemeTokens } from '../theme';
import type {
  ProviderCapability, ProviderEntry, ProviderId, ProviderPatch, ResearchGroundingMode, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfig, RoutingInfo, RoutingProblem,
} from '../types';

export interface RoutingViewProps {
  routing: RoutingConfig;
  providers?: ProviderEntry[];
  onProvidersChange: (providers: ProviderEntry[]) => void;
  /** Applies and saves the change; rejects if saving fails. */
  onChange: (next: RoutingConfig) => Promise<void>;
  t: ThemeTokens;
}

interface RoutingResponse {
  routing: RoutingConfig;
  problems: RoutingProblem[];
  info: RoutingInfo[];
}

function providerCapabilities(provider: ProviderEntry): ProviderCapability[] {
  if (provider.capabilities && provider.capabilities.length > 0) return provider.capabilities;
  if (provider.transport === 'gemini-http' || provider.transport === 'openai-http') return ['research'];
  if (provider.transport === 'ollama-http') return ['agent', 'research'];
  return ['agent'];
}

function hasCapability(provider: ProviderEntry, capability: ProviderCapability): boolean {
  return providerCapabilities(provider).includes(capability);
}

function filterCatalogByCapability(
  catalog: ModelCatalog,
  providers: ProviderEntry[],
  capability: ProviderCapability,
): ModelCatalog {
  const byId = new Map(providers.map((p) => [p.id, p]));
  const filtered: ModelCatalog = {};
  for (const [id, entry] of Object.entries(catalog)) {
    const prov = byId.get(id);
    const allowed = prov
      ? hasCapability(prov, capability)
      : capability === 'research'
        ? id === 'gemini-api' || id === 'ollama'
        : id !== 'gemini-api';
    if (allowed) filtered[id] = entry;
  }
  return filtered;
}

function problemLabelFor(status: RouteTargetStatus, model: string, effort?: string): string | undefined {
  if (status === 'api-key-missing') return 'API key required (configure in Providers)';
  if (status === 'research-unsupported') return 'Provider does not support Research';
  return routeProblemLabel(status, model, effort);
}

function sameTarget(a: RouteTarget | undefined, b: RouteTarget): boolean {
  return a !== undefined && a.provider === b.provider && a.model === b.model && a.effort === b.effort;
}

interface TargetValidation {
  reason: RouteTargetStatus;
  label?: string;
}

function modelOptionKey(model: string, effort?: string): string {
  return JSON.stringify([model, effort]);
}

function NotLatestMarker({ t }: { t: ThemeTokens }) {
  const label = 'A newer version of this model is available';
  return (
    <span className="inline-flex shrink-0 rounded" role="img" tabIndex={0} aria-label={label} title={label}>
      <Info className="h-3.5 w-3.5" style={{ color: t.textMuted }} aria-hidden="true" />
    </span>
  );
}

function TargetSelector({
  ariaPrefix,
  target,
  catalog,
  providers,
  validation,
  notLatest,
  allowVariants = true,
  modelFilter = supportsTextTask,
  onChange,
  t,
}: {
  ariaPrefix: string;
  target: RouteTarget;
  catalog: ModelCatalog;
  providers: ProviderEntry[];
  validation: TargetValidation;
  notLatest?: boolean;
  allowVariants?: boolean;
  modelFilter?: (model: string) => boolean;
  onChange: (next: RouteTarget) => void;
  t: ThemeTokens;
}) {
  const provider = Object.hasOwn(catalog, target.provider) ? catalog[target.provider] : undefined;
  const problem = validation.label;
  const provHasError =
    validation.reason === 'provider-disabled' ||
    validation.reason === 'api-key-missing' ||
    validation.reason === 'research-unsupported';
  const provColor = provHasError ? t.red : getProviderColor(target.provider, t);
  const taskModels = (id: string) => selectableRoutingModels(id, catalog).filter((item) => modelFilter(item.value));
  const options = taskModels(target.provider).filter((item) => allowVariants || !item.variantId);
  const { model, variant, effort } = resolveCatalogTarget(provider?.models ?? [], target.model ?? '', target.effort);
  const modelId = model?.value ?? target.model;
  const selected = modelId ? modelOptionKey(modelId, effort) : '';
  const targetText = modelId ? formatRouteTarget({ ...target, model: modelId, effort }) : '';
  const currentLabel = variant?.alias ?? (effort !== undefined
    ? `${displayModelName(modelId)} @${effort}`
    : model?.alias ?? displayModelName(model?.label ?? modelId));
  const usage = variant ? variant.usage : model?.usage;
  const orderedProviders = Object.entries(catalog).map(([id, entry]) => ({
    id,
    label: providers.find((p) => p.id === id)?.name ?? getLeadProviderPreset(id)?.label ?? id,
    enabled: entry?.enabled ?? false,
  }))
    // Offer only providers that can take this route; keep the current one so a problem stays visible.
    .filter((p) => p.id === target.provider || (p.enabled && taskModels(p.id).length > 0));

  return (
    <div className="flex items-center gap-1.5 min-w-0 w-full">
      <select
        aria-label={`${ariaPrefix} provider`}
        value={target.provider}
        onChange={(e) => {
          const nextProv = e.target.value as ProviderId;
          const nextOptions = taskModels(nextProv);
          const nextModel = nextOptions.find((model) => !model.variantId && model.value === modelId) ?? nextOptions[0];
          onChange({ provider: nextProv, model: nextModel?.value ?? 'default' });
        }}
        className="rounded-lg px-2 py-1.5 text-[11.5px] outline-none shrink-0"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${provColor}66`, color: provColor }}
      >
        {!provider && <option value={target.provider} disabled>{target.provider}</option>}
        {orderedProviders.map((p) => (
          <option key={p.id} value={p.id} disabled={!p.enabled} style={{ backgroundColor: t.bgChrome, color: p.enabled ? t.textPrimary : t.textMuted }}>
            {p.label}{p.enabled ? '' : ' (disabled)'}
          </option>
        ))}
      </select>
      <select
        aria-label={`${ariaPrefix} model`}
        aria-invalid={Boolean(problem)}
        title={[problem, targetText, model?.description, usage && `Recommended Usage: ${usage}`].filter(Boolean).join(' · ')}
        value={selected}
        onChange={(e) => {
          const option = options.find((item) => modelOptionKey(item.value, item.variantId ? item.effort : undefined) === e.target.value);
          if (!option) return;
          const next: RouteTarget = { provider: target.provider, model: option.value };
          if (option.variantId) next.effort = option.effort;
          onChange(next);
        }}
        className="w-0 flex-1 min-w-0 max-w-full rounded-lg px-2 py-1.5 text-[11.5px] font-mono outline-none truncate text-ellipsis overflow-hidden"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${problem ? t.red : t.border}`, color: problem ? t.red : t.textPrimary }}
      >
        <option value="" disabled>Choose model</option>
        {problem && selected && (
          <option value={selected} disabled style={{ backgroundColor: t.bgChrome, color: t.red }}>
            ⚠ {currentLabel} — {problem}
          </option>
        )}
        {!problem && selected && !options.some((item) => modelOptionKey(item.value, item.variantId ? item.effort : undefined) === selected) && (
          <option value={selected}>{currentLabel}</option>
        )}
        {options.map((item) => {
          const level = item.variantId ? item.effort : undefined;
          const key = modelOptionKey(item.value, level);
          if (problem && key === selected) return null;
          const reference = formatRouteTarget({ provider: target.provider, model: item.value, effort: level });
          return (
            <option
              key={key}
              value={key}
              title={[reference, item.description, item.usage && `Recommended Usage: ${item.usage}`].filter(Boolean).join(' · ')}
              style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}
            >
              {item.alias ?? (level !== undefined ? `${displayModelName(item.value)} @${level}` : displayModelName(item.label))}
            </option>
          );
        })}
      </select>
      {notLatest && <NotLatestMarker t={t} />}
    </div>
  );
}

function SwapButton({ label, disabled = false, onClick, t }: { label: string; disabled?: boolean; onClick: () => void; t: ThemeTokens }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="p-1.5 rounded-md niu-hover-surface shrink-0 disabled:opacity-40"
      style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
      title="Swap primary and fallback"
      aria-label={`Swap ${label} primary and fallback`}
    >
      <ArrowLeftRight className="w-3.5 h-3.5" />
    </button>
  );
}

const EMPTY_PROVIDERS: ProviderEntry[] = [];

// Compare the JSON sent to the hub, ignoring object key order but preserving preset order.
function routingKey(config: RoutingConfig): string {
  return JSON.stringify(config, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value
  );
}

export function RoutingView({ routing: live, providers = EMPTY_PROVIDERS, onProvidersChange, onChange, t }: RoutingViewProps) {
  const [saved, setSaved] = useState(live);
  const [edits, setEdits] = useState<{ config: RoutingConfig; base: string }>();
  const savedKey = useMemo(() => routingKey(saved), [saved]);
  const dirty = useMemo(() => !!edits && routingKey(edits.config) !== savedKey, [edits, savedKey]);
  const draft = edits && dirty ? edits.config : saved;
  const changedElsewhere = dirty && edits?.base !== savedKey;

  // App echoes the submitted object optimistically, even if the PUT later fails.
  const submitted = useRef<RoutingConfig>();
  useEffect(() => {
    if (live !== submitted.current) setSaved(live);
  }, [live]);
  useEffect(() => {
    if (!dirty) setEdits(undefined);
  }, [dirty, edits]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Browsing presets leaves the draft untouched. Activate changes the draft’s active preset.
  const [viewedId, setViewedId] = useState<string | undefined>();
  const viewId = draft.presets?.some((p) => p.id === viewedId) ? viewedId : draft.activePresetId;
  const routing = viewConfig(draft, viewId);
  const [activeSection, setActiveSection] = useState<'workflow' | 'tasks'>(() =>
    localStorage.getItem('niu:routingSection') === 'tasks' ? 'tasks' : 'workflow'
  );
  useEffect(() => {
    localStorage.setItem('niu:routingSection', activeSection);
  }, [activeSection]);
  const [liveModels, setLiveModels] = useState<RoutingModels>({});
  const [serverRouting, setServerRouting] = useState<RoutingResponse>();
  const [modelRevision, setModelRevision] = useState(0);
  const [focusRevision, setFocusRevision] = useState(0);
  useEffect(() => {
    if (!dirty) return;
    const refresh = () => setFocusRevision((current) => current + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [dirty]);
  const revision = useRef(0);
  const providerSaveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  useEffect(() => {
    if (!savedOk) return;
    const timer = window.setTimeout(() => setSavedOk(false), 2000);
    return () => window.clearTimeout(timer);
  }, [savedOk]);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [testPrompt, setTestPrompt] = useState('');
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<{
    resolved: RouteTarget & {
      normalizedRole: string;
      source: string;
      usedFallback?: boolean;
      fallbackReason?: string;
      fallback?: RouteTarget;
    };
    exhaustedProviders: string[];
  } | null>(null);

  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    const requestedRevision = revision.current;
    const isCurrent = () => !controller.signal.aborted && requestedRevision === revision.current;
    void hubFetch<{ models: RoutingModels }>('/api/routing/models', init).then(({ models }) => {
      if (isCurrent()) setLiveModels(models);
    }).catch(() => {
      // The provider cache supplies the catalog when the routing models endpoint is unavailable.
    });
    void hubFetch<RoutingResponse>('/api/routing', init).then((response) => {
      if (!isCurrent()) return;
      setServerRouting(response);
      setSaved(response.routing);
    }).catch(() => {
      // Local validation still covers changes when the hub is unavailable.
    });
    return () => controller.abort();
  }, [live, modelRevision, focusRevision, providers, saving]);

  const saveProviderModels = useCallback((providerId: string, patch: Pick<ProviderPatch, 'defaultModel' | 'defaultEffort' | 'modelPrefs' | 'variants'>) => {
    const request = providerSaveQueue.current.then(async () => {
      const response = await hubFetch<{ provider: ProviderEntry; providers: ProviderEntry[] }>(
        `/api/providers/${encodeURIComponent(providerId)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
      );
      const provider = response.provider;
      onProvidersChange(response.providers);
      if (patch.modelPrefs || patch.variants) {
        setLiveModels((previous) => ({
          ...previous,
          [providerId]: previous[providerId]?.map((model) => applyModelPreferences(provider, model))
            ?? providerRoutingModels(provider),
        }));
      }
      setServerRouting(undefined);
      setModelRevision(++revision.current);
    });
    providerSaveQueue.current = request.catch(() => {});
    return request;
  }, [onProvidersChange]);

  const catalog = buildModelCatalog(providers, liveModels);
  const agentCatalog = filterCatalogByCapability(catalog, providers, 'agent');
  // The wiki curator only needs a plain completion, so OpenAI-compatible endpoints qualify too.
  // The hub can only run it on these CLIs and on plain completion endpoints.
  const curatorCatalog: ModelCatalog = Object.fromEntries(Object.entries(catalog).filter(([id]) =>
    id === 'claude' || id === 'gemini-neon' || id === 'ollama' ||
    providers.some((p) => p.id === id && p.transport === 'openai-http')));
  const researchCatalog = filterCatalogByCapability(catalog, providers, 'research');
  const providersById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const savedProblems = getRoutingProblems(saved);
  const serverTargets = new Map(serverRouting ? routingTargets(serverRouting.routing) : []);
  if (serverRouting?.routing.researchDefault?.fallback) {
    serverTargets.set('researchDefault.fallback', serverRouting.routing.researchDefault.fallback);
  }
  const checkedTargets = savedProblems ? new Map(routingTargets(saved)) : serverTargets;
  if (savedProblems && saved.researchDefault?.fallback) {
    checkedTargets.set('researchDefault.fallback', saved.researchDefault.fallback);
  }
  const serverProblems = new Map((savedProblems ?? serverRouting?.problems ?? []).map((problem) => [problem.path, problem]));
  const routingInfo = new Map(serverRouting?.info?.map((item) => [item.path, item]));
  const isNotLatest = (path: string, target?: RouteTarget) => {
    if (!target) return false;
    const provider = catalog[target.provider];
    if (provider?.enabled === false) return false;
    const local = resolveCatalogTarget(provider?.models ?? [], target.model, target.effort);
    if (dirty && local.model) return Boolean(local.model.notLatest);
    const item = routingInfo.get(path);
    return Boolean(local.model?.notLatest) || (item?.reason === 'not-latest' &&
      item.provider === target.provider && item.model === target.model && sameTarget(serverTargets.get(path), target));
  };
  const hasCatalog = Object.keys(catalog).length > 0;
  const validationFor = (path: string, target?: RouteTarget): TargetValidation => {
    if (!target) return { reason: 'ok' };
    const checked = checkedTargets.get(path);
    const problem = (!dirty || !hasCatalog) && sameTarget(checked, target) ? serverProblems.get(path) : undefined;
    const local = resolveCatalogTarget(catalog[target.provider]?.models ?? [], target.model, target.effort);
    let reason: RouteTargetStatus = problem?.reason ?? 'ok';
    if (!problem && hasCatalog) {
      const isResearchPath = path === 'researchDefault' || path === 'researchDefault.fallback';
      const provEntry = providersById.get(target.provider);
      if (isResearchPath && provEntry && !hasCapability(provEntry, 'research')) {
        reason = 'research-unsupported';
      } else if (isResearchPath && provEntry?.enabled && provEntry.apiKey?.required && !provEntry.apiKey.configured) {
        reason = 'api-key-missing';
      } else {
        const status = validateRouteTarget(target, catalog);
        // Some legacy aliases are resolved by the hub using pins absent from the web catalog.
        if (dirty || status !== 'unknown-model' || !sameTarget(checked, target)) reason = status;
      }
    }
    return {
      reason,
      label: problemLabelFor(reason, local.model?.value ?? target.model, problem?.effort ?? local.effort ?? local.model?.effort),
    };
  };
  const targets = new Map(routingTargets(draft));
  if (draft.researchDefault?.fallback) {
    targets.set('researchDefault.fallback', draft.researchDefault.fallback);
  }
  const activePresetIndex = draft.presets?.findIndex((preset) => preset.id === draft.activePresetId) ?? -1;
  const activePrefix = `presets.${activePresetIndex}.`;
  const viewedPresetIndex = draft.presets?.findIndex((preset) => preset.id === viewId) ?? -1;
  const viewedPrefix = viewId === draft.activePresetId || viewedPresetIndex < 0 ? '' : `presets.${viewedPresetIndex}.`;
  const errorCount = [...targets].filter(([path, target]) =>
    !(path.startsWith(activePrefix) && sameTarget(targets.get(path.slice(activePrefix.length)), target)) &&
    validationFor(path, target).reason !== 'ok'
  ).length;

  const edit = (next: RoutingConfig, whole = false) => {
    const config = whole ? syncActivePreset(next) : commitView(draft, viewId, next);
    setEdits({ config, base: edits?.base ?? savedKey });
    setSavedOk(false);
    setSaveError(null);
  };

  const discard = () => {
    setEdits(undefined);
    setViewedId(undefined);
    setSaveError(null);
    setSavedOk(false);
  };

  const save = async () => {
    if (!dirty || saving) return;
    submitted.current = draft;
    setSaving(true);
    setSaveError(null);
    setSavedOk(false);
    try {
      await onChange(draft);
      setSaved(draft);
      setEdits(undefined);
      setSavedOk(true);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const leadFallback: RouteTarget = routing.defaultOrchestratorFallback || {
    provider: 'gemini-neon',
    model: 'gemini-4-neon-high',
  };

  const researchProviders = providers.filter((p) => hasCapability(p, 'research'));
  const hasReadyResearchProvider = researchProviders.some(
    (p) => p.enabled && (!p.apiKey?.required || p.apiKey.configured) && (p.status ? p.status.ready : true),
  );
  const researchPrimaryValidation = validationFor('researchDefault', routing.researchDefault);
  const researchFallbackValidation = validationFor('researchDefault.fallback', routing.researchDefault.fallback);
  const isLegacyAntigravityResearch =
    routing.researchDefault.provider === 'gemini-neon' || routing.researchDefault.provider === 'gemini';
  const fallbackResearchProviderId =
    researchProviders.find((p) => p.enabled && p.id !== routing.researchDefault.provider)?.id ??
    researchProviders.find((p) => p.enabled)?.id ??
    researchProviders[0]?.id ??
    'gemini-api';
  const embeddingCatalog: ModelCatalog = Object.fromEntries(Object.entries(catalog).filter(([id]) =>
    providers.some((p) => p.id === id && (p.transport === 'openai-http' || p.transport === 'ollama-http'))));
  const embeddingTarget: RouteTarget = {
    provider: routing.embeddingDefault?.provider ?? providers.find((p) => p.enabled &&
      embeddingCatalog[p.id]?.models.some((m) => isEmbeddingModel(m.value)))?.id ?? 'ollama',
    model: routing.embeddingDefault?.model ?? '',
  };
  const researchFallbackTarget: RouteTarget = routing.researchDefault.fallback ?? {
    provider: fallbackResearchProviderId,
    model: '',
  };
  const canSwapResearch = Boolean(routing.researchDefault.fallback?.model);
  const researchGrounding: ResearchGroundingMode = routing.researchDefault.grounding ?? 'auto';

  const handleTestRoute = async () => {
    if (!testPrompt.trim()) return;
    setTestBusy(true);
    try {
      const res = await hubFetch<NonNullable<typeof testResult>>('/api/routing/resolve', {
        method: 'POST',
        body: JSON.stringify({ role: 'auto', task: testPrompt.trim() }),
      });
      setTestResult(res);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestBusy(false);
    }
  };

  const updateWorkflowRule = (key: string, nextRule: RoleRoutingRule) => {
    edit({
      ...routing,
      roles: { ...routing.roles, [key]: nextRule },
    });
  };

  const updateTaskRule = (key: string, nextRule: RoleRoutingRule) => {
    edit({
      ...routing,
      taskRoutes: { ...(routing.taskRoutes || {}), [key]: nextRule },
    });
  };

  // The hub-only wiki curator is stored under roles but is presented with the granular task routes.
  const isTaskLike = (key: string, rule: RoleRoutingRule) =>
    key === 'wiki-curator' || (rule as { hubOnly?: boolean }).hubOnly === true;
  const workflowEntries = Object.entries(routing.roles || {}).filter(([k, r]) => !isTaskLike(k, r));
  const movedRoleEntries = Object.entries(routing.roles || {}).filter(([k, r]) => isTaskLike(k, r));
  const taskEntries = [
    ...Object.entries(routing.taskRoutes || {}).filter(([k]) => !movedRoleEntries.some(([m]) => m === k)),
    ...movedRoleEntries,
  ];
  const visibleEntries = activeSection === 'workflow' ? workflowEntries : taskEntries;

  return (
    <div className="flex-1 overflow-y-auto p-6" style={{ backgroundColor: t.bgMain }}>
      <div className="w-full max-w-7xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="text-lg font-semibold" style={{ color: t.textPrimary }}>
            Agent Routing &amp; Delegation Policy
          </h1>
        </div>

        {errorCount > 0 && (
          <div
            role="alert"
            className="rounded-xl p-3 font-mono text-xs flex items-start gap-2"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {errorCount === 1 ? '1 routing entry uses an unavailable model.' : `${errorCount} routing entries use unavailable models.`}
            </span>
          </div>
        )}

        <section className="space-y-1.5">
          <p className="text-xs" style={{ color: t.textSecondary }}>
            Set Alias and provider model preferences are saved automatically, separately from routing changes.
          </p>
          <ModelAliasSection
            providers={providers}
            catalog={catalog}
            hasProblems={errorCount > 0}
            onSave={saveProviderModels}
            t={t}
          />
        </section>

        {/* Enforcement Policy & Default Lead */}
        <fieldset disabled={saving}
          className="min-w-0 rounded-xl p-4 space-y-3"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: t.textPrimary }}>
              <ShieldCheck className="w-4 h-4" style={{ color: t.green }} />
              <span>Default Lead Orchestrator</span>
            </div>
            <div className="flex items-center gap-4 text-[11px]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: t.textSecondary }}>
                <input
                  type="checkbox"
                  checked={routing.autoFallbackOnQuota !== false}
                  onChange={(e) => edit({ ...routing, autoFallbackOnQuota: e.target.checked })}
                />
                <span>Auto-fallback when quota ≥ 95%</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: t.textSecondary }}>
                <input
                  type="checkbox"
                  checked={routing.allowAgentOverride}
                  onChange={(e) => edit({ ...routing, allowAgentOverride: e.target.checked })}
                />
                <span>Allow explicit overrides</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] items-end gap-3 pt-1">
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                Primary
              </div>
              <TargetSelector
                ariaPrefix="Default orchestrator primary"
                target={routing.defaultOrchestrator}
                validation={validationFor('defaultOrchestrator', routing.defaultOrchestrator)}
                notLatest={isNotLatest('defaultOrchestrator', routing.defaultOrchestrator)}
                catalog={agentCatalog}
                providers={providers}
                onChange={(next) => edit({ ...routing, defaultOrchestrator: next })}
                t={t}
              />
            </div>
            <SwapButton
              label="Default orchestrator"
              onClick={() =>
                edit({
                  ...routing,
                  defaultOrchestrator: leadFallback,
                  defaultOrchestratorFallback: routing.defaultOrchestrator,
                })
              }
              t={t}
            />
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                Fallback
              </div>
              <TargetSelector
                ariaPrefix="Default orchestrator fallback"
                target={routing.defaultOrchestratorFallback ?? { ...leadFallback, model: '' }}
                validation={validationFor('defaultOrchestratorFallback', routing.defaultOrchestratorFallback)}
                notLatest={isNotLatest('defaultOrchestratorFallback', routing.defaultOrchestratorFallback)}
                catalog={agentCatalog}
                providers={providers}
                onChange={(next) => edit({ ...routing, defaultOrchestratorFallback: next })}
                t={t}
              />
            </div>
          </div>

          {/* Research Routing Defaults */}
          <div
            className="pt-3 mt-1 space-y-2.5"
            style={{ borderTop: `1px solid ${t.borderSubtle}` }}
          >
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: t.textPrimary }}>
                <Sparkles className="w-4 h-4" style={{ color: t.cyan }} />
                <span>Research</span>
              </div>
              <label className="inline-flex items-center gap-2 text-[11px]" style={{ color: t.textSecondary }}>
                <Globe className="w-3.5 h-3.5" style={{ color: t.cyan }} aria-hidden="true" />
                <span>Web Search Grounding</span>
                <select
                  aria-label="Web Search Grounding"
                  value={researchGrounding}
                  onChange={(e) =>
                    edit({
                      ...routing,
                      researchDefault: {
                        ...routing.researchDefault,
                        grounding: e.target.value as ResearchGroundingMode,
                      },
                    })
                  }
                  className="rounded-lg px-2 py-1 text-[11px] outline-none"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                >
                  <option value="auto" style={{ backgroundColor: t.bgChrome }}>Auto (when supported)</option>
                  <option value="always" style={{ backgroundColor: t.bgChrome }}>Always</option>
                  <option value="off" style={{ backgroundColor: t.bgChrome }}>Off</option>
                </select>
              </label>
            </div>

            {isLegacyAntigravityResearch ? (
              <div
                role="alert"
                className="rounded-lg px-3 py-2 text-[11.5px] flex items-start gap-2"
                style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}44`, color: t.yellow }}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Research now uses direct API-key providers (e.g. Google Gemini API or an OpenAI-compatible provider) instead of Antigravity CLI. Select a Research provider below or configure one in <strong>Providers</strong>.
                </span>
              </div>
            ) : researchPrimaryValidation.reason === 'api-key-missing' ? (
              <div
                role="alert"
                className="rounded-lg px-3 py-2 text-[11.5px] flex items-start gap-2"
                style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}44`, color: t.yellow }}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  The selected Research provider requires an API key. Configure its API key in <strong>Providers</strong>, or switch to another ready Research provider here in <strong>Agent Routing</strong>.
                </span>
              </div>
            ) : researchPrimaryValidation.reason === 'research-unsupported' ? (
              <div
                role="alert"
                className="rounded-lg px-3 py-2 text-[11.5px] flex items-start gap-2"
                style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  The selected Research provider does not support direct Research HTTP calls. Choose a Research-capable provider (such as Google Gemini API or an OpenAI-compatible provider) below.
                </span>
              </div>
            ) : providers.length > 0 && !hasReadyResearchProvider ? (
              <div
                role="status"
                className="rounded-lg px-3 py-2 text-[11.5px] flex items-start gap-2"
                style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}44`, color: t.yellow }}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  No Research-capable provider is enabled and ready yet. Enable <strong>Google Gemini API</strong> (with <code className="font-mono">GEMINI_API_KEY</code>), or a custom HTTP provider in <strong>Providers</strong>, then select it here in <strong>Agent Routing</strong>.
                </span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] items-end gap-3">
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                  Research default
                </div>
                <TargetSelector
                  ariaPrefix="Research default"
                  allowVariants={false}
                  target={routing.researchDefault}
                  validation={researchPrimaryValidation}
                  notLatest={isNotLatest('researchDefault', routing.researchDefault)}
                  catalog={researchCatalog}
                  providers={providers}
                  onChange={(next) =>
                    edit({
                      ...routing,
                      researchDefault: {
                        ...routing.researchDefault,
                        provider: next.provider,
                        model: next.model,
                      },
                    })
                  }
                  t={t}
                />
              </div>
              <SwapButton
                label="Research"
                disabled={!canSwapResearch}
                onClick={() => {
                  if (!routing.researchDefault.fallback?.model) return;
                  edit({
                    ...routing,
                    researchDefault: {
                      ...routing.researchDefault,
                      provider: routing.researchDefault.fallback.provider,
                      model: routing.researchDefault.fallback.model,
                      fallback: {
                        provider: routing.researchDefault.provider,
                        model: routing.researchDefault.model,
                      },
                    },
                  });
                }}
                t={t}
              />
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                    Research fallback (optional)
                  </span>
                  {routing.researchDefault.fallback && (
                    <button
                      type="button"
                      onClick={() => {
                        const { fallback: _removed, ...rest } = routing.researchDefault;
                        edit({ ...routing, researchDefault: rest });
                      }}
                      className="inline-flex items-center gap-0.5 text-[10px] hover:underline"
                      style={{ color: t.textMuted }}
                      title="Clear Research fallback"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                      Clear
                    </button>
                  )}
                </div>
                <TargetSelector
                  ariaPrefix="Research fallback"
                  allowVariants={false}
                  target={researchFallbackTarget}
                  validation={researchFallbackValidation}
                  notLatest={isNotLatest('researchDefault.fallback', routing.researchDefault.fallback)}
                  catalog={researchCatalog}
                  providers={providers}
                  onChange={(next) =>
                    edit({
                      ...routing,
                      researchDefault: {
                        ...routing.researchDefault,
                        fallback: {
                          provider: next.provider,
                          model: next.model,
                        },
                      },
                    })
                  }
                  t={t}
                />
              </div>
            </div>
          </div>

          {/* Vault Embeddings */}
          <div className="pt-3 mt-1 space-y-2.5" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: t.textPrimary }}>
                <Database className="w-4 h-4" style={{ color: t.cyan }} />
                <span>Vault Embeddings</span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] items-end gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                    Embedding model
                  </span>
                  {routing.embeddingDefault && (
                    <button
                      type="button"
                      onClick={() => {
                        const { embeddingDefault: _removed, ...rest } = routing;
                        edit(rest);
                      }}
                      className="inline-flex items-center gap-0.5 text-[10px] hover:underline"
                      style={{ color: t.textMuted }}
                      title="Clear embedding model"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                      Clear
                    </button>
                  )}
                </div>
                <TargetSelector
                  ariaPrefix="Embeddings"
                  allowVariants={false}
                  modelFilter={isEmbeddingModel}
                  target={embeddingTarget}
                  validation={{ reason: 'ok' }}
                  catalog={embeddingCatalog}
                  providers={providers}
                  onChange={(next) =>
                    // Cut-offs belong to a model, so a new model starts from the defaults.
                    edit({ ...routing, embeddingDefault: { provider: next.provider, model: next.model } })
                  }
                  t={t}
                />
              </div>
              {/* Holds the swap button's column so both sides line up with the rows above. */}
              <span className="hidden lg:block w-[28px]" aria-hidden="true" />
              <div className="grid grid-cols-2 gap-3">
                {([
                  ['searchThreshold', 'Search cut-off', 0.72],
                  ['duplicateThreshold', 'Duplicate cut-off', 0.82],
                ] as const).map(([key, label, fallback]) => (
                  <label key={key} className="min-w-0 space-y-1 text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                    <span className="block">{label}</span>
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.01}
                      disabled={!routing.embeddingDefault}
                      placeholder={String(fallback)}
                      value={routing.embeddingDefault?.[key] ?? ''}
                      onChange={(e) => {
                        if (!routing.embeddingDefault) return;
                        const value = e.target.value === '' ? undefined : Math.min(1, Math.max(0, Number(e.target.value)));
                        edit({ ...routing, embeddingDefault: { ...routing.embeddingDefault, [key]: value } });
                      }}
                      className="block w-full rounded-lg px-2 py-1.5 text-[11.5px] font-mono outline-none disabled:opacity-50"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </fieldset>

        {/* Live Route Tester */}
        <div
          className="rounded-xl p-3.5 space-y-2.5"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleTestRoute();
              }}
              placeholder="Test auto-routing (e.g. 'Audit auth JWT middleware for SQL injection' or 'Fix eslint errors')"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-xs outline-none"
              style={{ backgroundColor: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` }}
            />
            <button
              type="button"
              disabled={testBusy || !testPrompt.trim()}
              onClick={() => void handleTestRoute()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-45 shrink-0"
              style={{ backgroundColor: t.bgElevated, color: t.cyan, border: `1px solid ${t.border}` }}
            >
              {testBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Test Route
            </button>
          </div>

          {dirty && <p className="text-xs" style={{ color: t.textSecondary }}>Test Route uses saved routing.</p>}
          {testResult && (
            <div
              className="px-3 py-2 rounded-lg text-[11px] font-mono flex items-center justify-between gap-2 flex-wrap"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span style={{ color: t.textMuted }}>Matched:</span>
                <span className="font-semibold" style={{ color: t.cyan }}>
                  {testResult.resolved.normalizedRole}
                </span>
                <span style={{ color: t.textMuted }}>({testResult.resolved.source}) →</span>
                <span className="font-semibold" style={{ color: getProviderColor(testResult.resolved.provider, t) }}>
                  {formatRouteTarget(testResult.resolved)}
                </span>
              </div>
              {testResult.resolved.usedFallback && (
                <span className="px-1.5 py-0.5 rounded text-[10px]" style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}>
                  Fallback active: {testResult.resolved.fallbackReason}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Presets cover the two route tables below, not the lead orchestrator */}
        <fieldset disabled={saving} className="min-w-0 flex items-center justify-between gap-3 flex-wrap">
          <RoutingPresetBar
            routing={draft}
            viewId={viewId}
            onView={setViewedId}
            onChange={(next) => edit(next, true)}
            t={t}
          />
          <RoutingTableTools
            routing={routing}
            catalog={catalog}
            onApply={(next) => {
              // Importing into another preset or a new one also activates it (the import dialog says so).
              const other = Boolean(next.activePresetId && next.activePresetId !== viewId);
              if (other) setViewedId(next.activePresetId);
              edit(next, other);
            }}
            t={t}
          />
        </fieldset>

        {/* Route Mode Tabs */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSection('workflow')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
            style={{
              backgroundColor: activeSection === 'workflow' ? `${t.blue}22` : t.bgChrome,
              color: activeSection === 'workflow' ? t.blue : t.textSecondary,
              border: `1px solid ${activeSection === 'workflow' ? `${t.blue}55` : t.border}`,
            }}
          >
            <Layers className="w-3.5 h-3.5" />
            1. Development Workflow ({workflowEntries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('tasks')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
            style={{
              backgroundColor: activeSection === 'tasks' ? `${t.cyan}22` : t.bgChrome,
              color: activeSection === 'tasks' ? t.cyan : t.textSecondary,
              border: `1px solid ${activeSection === 'tasks' ? `${t.cyan}55` : t.border}`,
            }}
          >
            <Wrench className="w-3.5 h-3.5" />
            2. Granular Task &amp; Tool Execution ({taskEntries.length})
          </button>
        </div>

        {/* Wide Clean Routing Table */}
        <fieldset disabled={saving}
          className="min-w-0 rounded-xl overflow-hidden"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr
                  className="text-[10.5px] uppercase tracking-wider"
                  style={{ color: t.textMuted, borderBottom: `1px solid ${t.borderSubtle}` }}
                >
                  <th className="px-4 py-2.5 font-semibold w-[28%]">
                    {activeSection === 'workflow' ? 'Workflow Stage' : 'Task Type'}
                  </th>
                  <th className="px-4 py-2.5 font-semibold w-[36%]">Primary Tool &amp; Model</th>
                  <th className="py-2.5 w-px" />
                  <th className="px-4 py-2.5 font-semibold w-[36%]">Fallback / Secondary</th>
                </tr>
              </thead>
              <tbody>
                {visibleEntries.map(([key, rule]) => {
                  const section = routing.roles?.[key] === rule ? 'roles' : 'taskRoutes';
                  const onUpdate = section === 'roles' ? updateWorkflowRule : updateTaskRule;
                  const path = `${viewedPrefix}${section}.${key}`;
                  const primaryValidation = validationFor(`${path}.default`, rule.default);
                  const fallbackValidation = validationFor(`${path}.fallback`, rule.fallback);
                  const complexityTargets = Object.entries(rule.byComplexity ?? {});
                  const notLatest = isNotLatest(`${path}.default`, rule.default) ||
                    isNotLatest(`${path}.fallback`, rule.fallback) ||
                    complexityTargets.some(([level, target]) => isNotLatest(`${path}.byComplexity.${level}`, target));
                  const rowProblems = [
                    primaryValidation.label,
                    fallbackValidation.label,
                    ...complexityTargets.map(([level, target]) => {
                      const reason = validationFor(`${path}.byComplexity.${level}`, target).label;
                      return reason && `${level}: ${reason}`;
                    }),
                  ].filter(Boolean).join(' · ');
                  const fallback = rule.fallback || {
                    provider: 'gemini-neon' as ProviderId,
                    model: 'gemini-4-neon-medium',
                  };
                  return (
                    <tr key={key} style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
                      <td className="px-4 py-3 align-middle">
                        <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: t.textPrimary }}>
                          {rowProblems && (
                            <span role="img" aria-label={rowProblems} title={rowProblems}>
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: t.red }} />
                            </span>
                          )}
                          {rule.label}
                          {notLatest && <NotLatestMarker t={t} />}
                        </div>
                        <span
                          className="inline-block mt-0.5 text-[10px] font-mono px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: t.bgElevated, color: t.cyan }}
                        >
                          {key}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-middle">
                        <TargetSelector
                          ariaPrefix={`${key} primary`}
                          target={rule.default}
                          validation={primaryValidation}
                          catalog={key === 'wiki-curator' ? curatorCatalog : agentCatalog}
                          providers={providers}
                          onChange={(next) => onUpdate(key, { ...rule, default: next })}
                          t={t}
                        />
                      </td>
                      <td className="py-3 align-middle">
                        <SwapButton
                          label={key}
                          onClick={() => onUpdate(key, { ...rule, default: fallback, fallback: rule.default })}
                          t={t}
                        />
                      </td>
                      <td className="px-4 py-3 align-middle">
                        <TargetSelector
                          ariaPrefix={`${key} fallback`}
                          target={rule.fallback ?? { ...fallback, model: '' }}
                          validation={fallbackValidation}
                          catalog={key === 'wiki-curator' ? curatorCatalog : agentCatalog}
                          providers={providers}
                          onChange={(next) => onUpdate(key, { ...rule, fallback: next })}
                          t={t}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </fieldset>

        {/* Save bar: stays at the bottom of the viewport while the page scrolls */}
        <div
          className="sticky -bottom-6 z-20 -mx-2 px-2 py-3 space-y-2"
          style={{ backgroundColor: t.bgMain, borderTop: `1px solid ${t.border}` }}
        >
          {changedElsewhere && (
            <div role="status" className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
              Routing changed elsewhere. Saving will overwrite those changes.
              <button type="button" disabled={saving} onClick={discard} className="underline"
                title="Discard your draft and reload the latest routing" style={{ color: t.blue }}>
                Reload
              </button>
            </div>
          )}
          {saveError && (
            <div
              role="alert"
              className="rounded-xl p-3 font-mono text-xs flex items-start gap-2"
              style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}
          <div className="flex items-center justify-end gap-2 flex-wrap">
            <span role="status" aria-live="polite" className="text-xs inline-flex items-center gap-1"
              style={{ color: saving ? t.textMuted : dirty ? t.yellow : t.green }}>
              {saving ? (
                <><Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Saving…</>
              ) : dirty ? 'Unsaved changes' : savedOk ? (
                <><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Saved</>
              ) : null}
            </span>
            <button type="button" disabled={!dirty || saving} onClick={discard}
              className="px-3 py-1.5 rounded-lg text-xs font-medium niu-hover-surface disabled:opacity-50"
              style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}>
              Discard changes
            </button>
            <button type="button" disabled={!dirty || saving} onClick={() => void save()}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
              style={{ backgroundColor: t.blue, color: '#fff' }}>
              Save Changes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
