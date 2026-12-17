import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeftRight, CheckCircle2, Info, Layers, Loader2, Play, ShieldCheck, Wrench } from 'lucide-react';
import { getRoutingProblems, hubFetch } from '../api';
import { applyModelPreferences, displayModelName, getLeadProviderPreset, providerRoutingModels } from '../lib/providers';
import {
  buildModelCatalog, formatRouteTarget, resolveCatalogTarget, routeProblemLabel, routingTargets, selectableRoutingModels,
  validateRouteTarget, type ModelCatalog, type RoutingModels,
} from '../lib/routingTable';
import { ModelAliasSection } from '../components/ModelAliasSection';
import { commitView, syncActivePreset, viewConfig } from '../lib/routingPresets';
import { RoutingPresetBar } from '../components/RoutingPresetBar';
import { RoutingTableTools } from '../components/RoutingTableTools';
import { getProviderColor, type ThemeTokens } from '../theme';
import type {
  ProviderEntry, ProviderId, ProviderPatch, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfig, RoutingInfo, RoutingProblem,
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
  onChange,
  t,
}: {
  ariaPrefix: string;
  target: RouteTarget;
  catalog: ModelCatalog;
  providers: ProviderEntry[];
  validation: TargetValidation;
  notLatest?: boolean;
  onChange: (next: RouteTarget) => void;
  t: ThemeTokens;
}) {
  const provider = Object.hasOwn(catalog, target.provider) ? catalog[target.provider] : undefined;
  const problem = validation.label;
  const provColor = validation.reason === 'provider-disabled' ? t.red : getProviderColor(target.provider, t);
  const options = selectableRoutingModels(target.provider, catalog);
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
  })).sort((a, b) => Number(b.enabled) - Number(a.enabled));

  return (
    <div className="flex items-center gap-1.5 min-w-0 w-full">
      <select
        aria-label={`${ariaPrefix} provider`}
        value={target.provider}
        onChange={(e) => {
          const nextProv = e.target.value as ProviderId;
          const nextOptions = selectableRoutingModels(nextProv, catalog);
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

function SwapButton({ label, onClick, t }: { label: string; onClick: () => void; t: ThemeTokens }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="p-1.5 rounded-md niu-hover-surface shrink-0"
      style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
      title="Swap primary and fallback"
      aria-label={`Swap ${label} primary and fallback`}
    >
      <ArrowLeftRight className="w-3.5 h-3.5" />
    </button>
  );
}

const EMPTY_PROVIDERS: ProviderEntry[] = [];

export function RoutingView({ routing: live, providers = EMPTY_PROVIDERS, onProvidersChange, onChange, t }: RoutingViewProps) {
  // The dropdown only chooses which preset is shown; "Activate" is what changes the one in use.
  const [viewedId, setViewedId] = useState<string | undefined>();
  const viewId = live.presets?.some((p) => p.id === viewedId) ? viewedId : live.activePresetId;
  const routing = viewConfig(live, viewId);
  const [activeSection, setActiveSection] = useState<'workflow' | 'tasks'>(() =>
    localStorage.getItem('niu:routingSection') === 'tasks' ? 'tasks' : 'workflow'
  );
  useEffect(() => {
    localStorage.setItem('niu:routingSection', activeSection);
  }, [activeSection]);
  const [liveModels, setLiveModels] = useState<RoutingModels>({});
  const [serverRouting, setServerRouting] = useState<RoutingResponse>();
  const [modelRevision, setModelRevision] = useState(0);
  const revision = useRef(0);
  const providerSaveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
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
      if (isCurrent()) setServerRouting(response);
    }).catch(() => {
      // Local validation still covers changes when the hub is unavailable.
    });
    return () => controller.abort();
  }, [live, modelRevision, providers]);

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
  const savedProblems = getRoutingProblems(live);
  const serverTargets = new Map(serverRouting ? routingTargets(serverRouting.routing) : []);
  const checkedTargets = savedProblems ? new Map(routingTargets(live)) : serverTargets;
  const serverProblems = new Map((savedProblems ?? serverRouting?.problems ?? []).map((problem) => [problem.path, problem]));
  const routingInfo = new Map(serverRouting?.info?.map((item) => [item.path, item]));
  const isNotLatest = (path: string, target?: RouteTarget) => {
    const item = routingInfo.get(path);
    return target !== undefined && item?.reason === 'not-latest' && item.provider === target.provider &&
      item.model === target.model && sameTarget(serverTargets.get(path), target);
  };
  const hasCatalog = Object.keys(catalog).length > 0;
  const validationFor = (path: string, target?: RouteTarget): TargetValidation => {
    if (!target) return { reason: 'ok' };
    const checked = checkedTargets.get(path);
    const problem = sameTarget(checked, target) ? serverProblems.get(path) : undefined;
    const local = resolveCatalogTarget(catalog[target.provider]?.models ?? [], target.model, target.effort);
    let reason: RouteTargetStatus = problem?.reason ?? 'ok';
    if (!problem && hasCatalog) {
      const status = validateRouteTarget(target, catalog);
      // Some legacy aliases are resolved by the hub using pins absent from the web catalog.
      if (status !== 'unknown-model' || !sameTarget(checked, target)) reason = status;
    }
    return {
      reason,
      label: routeProblemLabel(reason, local.model?.value ?? target.model, problem?.effort ?? local.effort ?? local.model?.effort),
    };
  };
  const targets = new Map(routingTargets(live));
  const activePresetIndex = live.presets?.findIndex((preset) => preset.id === live.activePresetId) ?? -1;
  const activePrefix = `presets.${activePresetIndex}.`;
  const viewedPresetIndex = live.presets?.findIndex((preset) => preset.id === viewId) ?? -1;
  const viewedPrefix = viewId === live.activePresetId || viewedPresetIndex < 0 ? '' : `presets.${viewedPresetIndex}.`;
  const errorCount = [...targets].filter(([path, target]) =>
    !(path.startsWith(activePrefix) && sameTarget(targets.get(path.slice(activePrefix.length)), target)) &&
    validationFor(path, target).reason !== 'ok'
  ).length;

  /** `whole` saves `next` as it is (used when a change already picks the active preset). */
  const save = async (next: RoutingConfig, whole = false) => {
    setSaving(true);
    setSaveError(null);
    setSavedOk(false);
    try {
      await onChange(whole ? syncActivePreset(next) : commitView(live, viewId, next));
      setSavedOk(true);
      window.setTimeout(() => setSavedOk(false), 2000);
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
    void save({
      ...routing,
      roles: { ...routing.roles, [key]: nextRule },
    });
  };

  const updateTaskRule = (key: string, nextRule: RoleRoutingRule) => {
    void save({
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
          <span role="status" className="text-xs inline-flex items-center gap-1" style={{ color: saving ? t.textMuted : t.green }}>
            {saving ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…
              </>
            ) : savedOk ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </>
            ) : null}
          </span>
        </div>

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

        <ModelAliasSection
          providers={providers}
          catalog={catalog}
          hasProblems={errorCount > 0}
          onSave={saveProviderModels}
          t={t}
        />

        {/* Enforcement Policy & Default Lead */}
        <div
          className="rounded-xl p-4 space-y-3"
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
                  onChange={(e) => void save({ ...routing, autoFallbackOnQuota: e.target.checked })}
                />
                <span>Auto-fallback when quota ≥ 95%</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: t.textSecondary }}>
                <input
                  type="checkbox"
                  checked={routing.allowAgentOverride}
                  onChange={(e) => void save({ ...routing, allowAgentOverride: e.target.checked })}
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
                catalog={catalog}
                providers={providers}
                onChange={(next) => void save({ ...routing, defaultOrchestrator: next })}
                t={t}
              />
            </div>
            <SwapButton
              label="Default orchestrator"
              onClick={() =>
                void save({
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
                catalog={catalog}
                providers={providers}
                onChange={(next) => void save({ ...routing, defaultOrchestratorFallback: next })}
                t={t}
              />
            </div>
          </div>
        </div>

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
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <RoutingPresetBar
            routing={live}
            viewId={viewId}
            onView={setViewedId}
            onChange={(next) => void save(next, true)}
            t={t}
          />
          <RoutingTableTools
            routing={routing}
            catalog={catalog}
            onApply={(next) => {
              // Importing into another preset or a new one also activates it (the import dialog says so).
              const other = Boolean(next.activePresetId && next.activePresetId !== viewId);
              if (other) setViewedId(next.activePresetId);
              void save(next, other);
            }}
            t={t}
          />
        </div>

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
        <div
          className="rounded-xl overflow-hidden"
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
                          catalog={catalog}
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
                          catalog={catalog}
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
        </div>
      </div>
    </div>
  );
}
