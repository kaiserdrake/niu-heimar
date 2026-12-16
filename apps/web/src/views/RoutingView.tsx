import { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeftRight, CheckCircle2, Layers, Loader2, Play, ShieldCheck, Wrench } from 'lucide-react';
import { hubFetch } from '../api';
import { displayModelName, getLeadProviderPreset, mergeProviderModels } from '../lib/providers';
import { commitView, syncActivePreset, viewConfig } from '../lib/routingPresets';
import { RoutingPresetBar } from '../components/RoutingPresetBar';
import { RoutingTableTools } from '../components/RoutingTableTools';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { ProviderEntry, ProviderId, RoleRoutingRule, RouteTarget, RoutingConfig } from '../types';

const PROVIDER_OPTIONS: ProviderId[] = ['claude', 'gemini-neon', 'opencode', 'codex', 'ollama'];

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  'gemini-neon': 'Antigravity',
  opencode: 'OpenCode',
  codex: 'Codex CLI',
  ollama: 'Ollama',
};

type ModelOption = { value: string; label: string };
type ModelsByProvider = Partial<Record<ProviderId, ModelOption[]>>;

export interface RoutingViewProps {
  routing: RoutingConfig;
  providers?: ProviderEntry[];
  /** Applies and saves the change; rejects if saving fails. */
  onChange: (next: RoutingConfig) => Promise<void>;
  t: ThemeTokens;
}

function getModelsForProvider(provider: ProviderId, liveModels: ModelsByProvider): ModelOption[] {
  const fromLive = liveModels[provider];
  if (fromLive && fromLive.length > 0) return fromLive;
  const preset = getLeadProviderPreset(provider);
  if (preset && preset.models.length > 0) return preset.models;
  return [{ value: 'default', label: 'Default' }];
}

function TargetSelector({
  ariaPrefix,
  target,
  liveModels,
  providers,
  onChange,
  t,
}: {
  ariaPrefix: string;
  target: RouteTarget;
  liveModels: ModelsByProvider;
  providers?: ProviderEntry[];
  onChange: (next: RouteTarget) => void;
  t: ThemeTokens;
}) {
  const provColor = getProviderColor(target.provider, t);
  const options = getModelsForProvider(target.provider, liveModels);
  const hasCurrent = options.some((m) => m.value === target.model);

  const orderedProviders: Array<{ id: string; label: string; enabled: boolean }> =
    providers && providers.length > 0
      ? [
          ...providers.filter((p) => p.enabled).map((p) => ({ id: p.id, label: p.name, enabled: true })),
          ...providers.filter((p) => !p.enabled).map((p) => ({ id: p.id, label: `${p.name} (disabled)`, enabled: false })),
        ]
      : PROVIDER_OPTIONS.map((p) => ({ id: p, label: PROVIDER_LABELS[p], enabled: true }));

  return (
    <div className="flex items-center gap-1.5 min-w-0 w-full">
      <select
        aria-label={`${ariaPrefix} provider`}
        value={target.provider}
        onChange={(e) => {
          const nextProv = e.target.value as ProviderId;
          const nextOpts = getModelsForProvider(nextProv, liveModels);
          const nextModel = nextOpts.some((m) => m.value === target.model)
            ? target.model
            : nextOpts[0]?.value || 'default';
          onChange({ provider: nextProv, model: nextModel });
        }}
        className="rounded-lg px-2 py-1.5 text-[11.5px] outline-none shrink-0"
        style={{
          backgroundColor: t.bgMain,
          border: `1px solid ${provColor}66`,
          color: provColor,
        }}
      >
        {orderedProviders.map((p) => (
          <option key={p.id} value={p.id} style={{ backgroundColor: t.bgChrome, color: p.enabled ? t.textPrimary : t.textMuted }}>
            {p.label}
          </option>
        ))}
      </select>
      <select
        aria-label={`${ariaPrefix} model`}
        title={target.model}
        value={target.model}
        onChange={(e) => onChange({ ...target, model: e.target.value })}
        className="w-0 flex-1 min-w-0 max-w-full rounded-lg px-2 py-1.5 text-[11.5px] font-mono outline-none truncate text-ellipsis overflow-hidden"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
      >
        {options.map((m) => (
          <option key={m.value} value={m.value} title={m.value} style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
            {displayModelName(m.label)}
          </option>
        ))}
        {!hasCurrent && target.model && (
          <option value={target.model} style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
            {displayModelName(target.model)}
          </option>
        )}
      </select>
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

export function RoutingView({ routing: live, providers, onChange, t }: RoutingViewProps) {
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
  const [liveModels, setLiveModels] = useState<ModelsByProvider>({});
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testPrompt, setTestPrompt] = useState('');
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<{
    resolved: {
      provider: ProviderId;
      model: string;
      normalizedRole: string;
      source: string;
      usedFallback?: boolean;
      fallbackReason?: string;
      fallback?: RouteTarget;
    };
    exhaustedProviders: string[];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void hubFetch<{ models: ModelsByProvider }>('/api/routing/models')
      .then((res) => {
        if (!cancelled && res.models) setLiveModels(res.models);
      })
      .catch(() => {
        // Fallback to static presets cleanly
      });
    return () => {
      cancelled = true;
    };
  }, [providers]);

  const mergedLiveModels: ModelsByProvider = { ...liveModels };
  if (providers) {
    for (const p of providers) {
      if (p.cachedModels && p.cachedModels.length > 0) {
        mergedLiveModels[p.id as ProviderId] = mergeProviderModels(p).map((m) => ({ value: m.value, label: m.label }));
      }
    }
  }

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
                liveModels={mergedLiveModels}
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
                target={leadFallback}
                liveModels={mergedLiveModels}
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
                  {testResult.resolved.provider}/{testResult.resolved.model}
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
            providers={providers}
            liveModels={mergedLiveModels}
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
                  const onUpdate = routing.roles?.[key] === rule ? updateWorkflowRule : updateTaskRule;
                  const fallback = rule.fallback || {
                    provider: 'gemini-neon' as ProviderId,
                    model: 'gemini-4-neon-medium',
                  };
                  return (
                    <tr key={key} style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
                      <td className="px-4 py-3 align-middle">
                        <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                          {rule.label}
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
                          liveModels={mergedLiveModels}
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
                          target={fallback}
                          liveModels={mergedLiveModels}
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
