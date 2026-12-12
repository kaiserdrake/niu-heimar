import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  GitBranch,
  Loader2,
  RefreshCw,
  Rocket,
  Sparkles,
} from 'lucide-react';
import { mergeProviderModels } from '../lib/providers';
import type { ThemeTokens } from '../theme';
import type {
  ProviderEntry,
  ProviderId,
  RouteTarget,
  RoutingConfig,
} from '../types';
import { Modal } from './Modal';
import { ProvidersManager, type ProvidersManagerProps } from './ProvidersManager';

export interface OnboardingModalProps {
  providers: ProviderEntry[];
  routing: RoutingConfig | null;
  worktreeByDefault: boolean;
  onComplete: (payload: {
    defaultOrchestrator: RouteTarget;
    defaultOrchestratorFallback?: RouteTarget;
    worktreeByDefault: boolean;
  }) => Promise<void>;
  onSkip: () => Promise<void>;
  providerActions: Omit<ProvidersManagerProps, 'mode' | 'providers' | 'defaultLead' | 't'>;
  t: ThemeTokens;
}

const STEPS = [
  { id: 1, label: 'Providers & Status' },
  { id: 2, label: 'Main Lead' },
  { id: 3, label: 'Launch' },
] as const;

export function OnboardingModal({
  providers,
  routing,
  worktreeByDefault,
  onComplete,
  onSkip,
  providerActions,
  t,
}: OnboardingModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = useState(false);
  const [worktree, setWorktree] = useState(worktreeByDefault);
  const autoFetchedStep2Ref = useRef(false);

  const enabledProviders = useMemo(() => providers.filter((p) => p.enabled), [providers]);
  const selectableProviders = enabledProviders.length > 0 ? enabledProviders : providers;

  const initialPrimaryProvider = useMemo(() => {
    const configured = routing?.defaultOrchestrator?.provider;
    if (configured && selectableProviders.some((p) => p.id === configured)) return configured;
    const firstReady = selectableProviders.find((p) => p.status?.ready);
    return (firstReady?.id || selectableProviders[0]?.id || 'claude') as ProviderId;
  }, [routing?.defaultOrchestrator?.provider, selectableProviders]);

  const [leadProvider, setLeadProvider] = useState<string>(initialPrimaryProvider);
  const [leadModel, setLeadModel] = useState<string>(
    routing?.defaultOrchestrator?.model || 'sonnet'
  );

  const [useFallback, setUseFallback] = useState<boolean>(
    Boolean(routing?.defaultOrchestratorFallback)
  );
  const [fallbackProvider, setFallbackProvider] = useState<string>(
    routing?.defaultOrchestratorFallback?.provider || 'gemini-neon'
  );
  const [fallbackModel, setFallbackModel] = useState<string>(
    routing?.defaultOrchestratorFallback?.model || 'gemini-4-neon-medium'
  );

  // Keep leadProvider valid when enabledProviders changes
  useEffect(() => {
    if (!selectableProviders.some((p) => p.id === leadProvider) && selectableProviders.length > 0) {
      const next = selectableProviders[0];
      setLeadProvider(next.id);
      const models = mergeProviderModels(next);
      setLeadModel(next.defaultModel || models[0]?.value || 'default');
    }
  }, [selectableProviders, leadProvider]);

  // Auto-fetch live models for enabled providers when entering Step 2
  useEffect(() => {
    if (step === 2 && !autoFetchedStep2Ref.current) {
      autoFetchedStep2Ref.current = true;
      const needsFetch = enabledProviders.some((p) => p.modelsSource !== 'live');
      if (needsFetch) {
        void providerActions.onFetchAllModels();
      }
    }
  }, [step, enabledProviders, providerActions]);

  const selectedLeadEntry =
    selectableProviders.find((p) => p.id === leadProvider) || selectableProviders[0];
  const leadModels = selectedLeadEntry ? mergeProviderModels(selectedLeadEntry) : [];

  const selectedFallbackEntry =
    selectableProviders.find((p) => p.id === fallbackProvider) || selectableProviders[0];
  const fallbackModels = selectedFallbackEntry ? mergeProviderModels(selectedFallbackEntry) : [];

  // Ensure selected model exists in list when switching provider
  const handleLeadProviderChange = (nextId: string) => {
    setLeadProvider(nextId);
    const entry = selectableProviders.find((p) => p.id === nextId);
    if (entry) {
      const models = mergeProviderModels(entry);
      setLeadModel(
        models.some((m) => m.value === entry.defaultModel)
          ? entry.defaultModel
          : models[0]?.value || 'default'
      );
    }
  };

  const handleFallbackProviderChange = (nextId: string) => {
    setFallbackProvider(nextId);
    const entry = selectableProviders.find((p) => p.id === nextId);
    if (entry) {
      const models = mergeProviderModels(entry);
      setFallbackModel(
        models.some((m) => m.value === entry.defaultModel)
          ? entry.defaultModel
          : models[0]?.value || 'default'
      );
    }
  };

  const handleFinish = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onComplete({
        defaultOrchestrator: {
          provider: leadProvider as ProviderId,
          model: leadModel || 'default',
        },
        defaultOrchestratorFallback: useFallback
          ? {
              provider: fallbackProvider as ProviderId,
              model: fallbackModel || 'default',
            }
          : undefined,
        worktreeByDefault: worktree,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkipClick = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSkip();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      onClose={submitting ? () => {} : () => void handleSkipClick()}
      labelledBy="niu-onboarding-title"
    >
      <div
        className="w-full max-w-3xl h-[min(86vh,700px)] rounded-2xl flex flex-col overflow-hidden shadow-2xl"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
      >
        {/* Header + Stepper */}
        <div
          className="px-5 py-4 space-y-3 shrink-0"
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <h2
                id="niu-onboarding-title"
                className="text-base font-semibold flex items-center gap-2"
                style={{ color: t.textPrimary }}
              >
                <Sparkles className="w-4 h-4" style={{ color: t.blue }} />
                Welcome to niu-heimar
              </h2>
              <p className="text-xs" style={{ color: t.textSecondary }}>
                Enable your AI providers, fetch available models/agents, and choose your default Main Lead orchestrator.
              </p>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSkipClick()}
              className="px-2.5 py-1 rounded-lg text-[11.5px] niu-hover-surface shrink-0 disabled:opacity-40"
              style={{ color: t.textMuted }}
            >
              Skip for now
            </button>
          </div>

          {/* 3-Step Indicator */}
          <div className="flex items-center gap-2 text-[11.5px] font-mono">
            {STEPS.map((s, idx) => {
              const active = step === s.id;
              const done = step > s.id;
              return (
                <div key={s.id} className="flex items-center gap-2 flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => setStep(s.id)}
                    className="flex items-center gap-1.5 min-w-0 cursor-pointer"
                  >
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center text-[10.5px] font-semibold shrink-0"
                      style={{
                        backgroundColor: done ? t.green : active ? t.blue : t.bgElevated,
                        color: done || active ? '#fff' : t.textMuted,
                        border: `1px solid ${done ? t.green : active ? t.blue : t.border}`,
                      }}
                    >
                      {done ? <Check className="w-3 h-3" /> : s.id}
                    </span>
                    <span
                      className="truncate"
                      style={{
                        color: active ? t.textPrimary : done ? t.green : t.textMuted,
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {s.label}
                    </span>
                  </button>
                  {idx < STEPS.length - 1 && (
                    <div
                      className="h-px flex-1"
                      style={{ backgroundColor: done ? `${t.green}66` : t.borderSubtle }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable Step Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {step === 1 && (
            <div className="space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                Step 1 · Detect &amp; Enable Providers
              </div>
              <ProvidersManager
                mode="onboarding"
                providers={providers}
                {...providerActions}
                t={t}
              />
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                  Step 2 · Models &amp; Main Lead Orchestrator
                </div>
                <button
                  type="button"
                  disabled={providerActions.fetchingAll}
                  onClick={() => void providerActions.onFetchAllModels()}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-mono inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{
                    backgroundColor: `${t.cyan}18`,
                    color: t.cyan,
                    border: `1px solid ${t.cyan}40`,
                  }}
                >
                  <RefreshCw className={`w-3 h-3 ${providerActions.fetchingAll ? 'animate-spin' : ''}`} />
                  Refresh Models
                </button>
              </div>

              {/* Discovery Status Pills */}
              <div className="flex flex-wrap gap-1.5">
                {selectableProviders.map((p) => {
                  const busy = Boolean(providerActions.fetchingById[p.id] || providerActions.fetchingAll);
                  const count = mergeProviderModels(p).length;
                  return (
                    <span
                      key={p.id}
                      className="px-2 py-1 rounded-lg text-[11px] font-mono inline-flex items-center gap-1.5"
                      style={{
                        backgroundColor: t.bgChrome,
                        border: `1px solid ${t.borderSubtle}`,
                        color: t.textSecondary,
                      }}
                    >
                      {busy ? (
                        <Loader2 className="w-3 h-3 animate-spin" style={{ color: t.cyan }} />
                      ) : (
                        <Check className="w-3 h-3" style={{ color: p.modelsSource === 'live' ? t.green : t.textMuted }} />
                      )}
                      <span style={{ color: t.textPrimary }}>{p.name}:</span>
                      <span>{busy ? 'fetching…' : `${count} (${p.modelsSource})`}</span>
                    </span>
                  );
                })}
              </div>

              {/* Primary Main Lead Card */}
              <div
                className="rounded-xl p-4 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div>
                  <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                    Primary Main Lead Orchestrator
                  </div>
                  <p className="text-[11.5px] mt-0.5" style={{ color: t.textSecondary }}>
                    The Lead plans tasks, spawns routed specialist sub-agents, and coordinates your session.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
                      Provider
                    </label>
                    <select
                      value={leadProvider}
                      onChange={(e) => handleLeadProviderChange(e.target.value)}
                      className="w-full rounded-lg px-2.5 py-2 outline-none"
                      style={{
                        backgroundColor: t.bgMain,
                        border: `1px solid ${t.border}`,
                        color: t.textPrimary,
                      }}
                    >
                      {selectableProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
                      Model / Agent
                    </label>
                    <select
                      value={leadModel}
                      onChange={(e) => setLeadModel(e.target.value)}
                      className="w-full rounded-lg px-2.5 py-2 font-mono outline-none"
                      style={{
                        backgroundColor: t.bgMain,
                        border: `1px solid ${t.border}`,
                        color: t.textPrimary,
                      }}
                    >
                      {leadModels.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label && m.label !== m.value ? `${m.label} (${m.value})` : m.value}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Fallback Orchestrator Card */}
              <div
                className="rounded-xl p-4 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                      Fallback Orchestrator (optional)
                    </div>
                    <p className="text-[11.5px] mt-0.5" style={{ color: t.textSecondary }}>
                      Automatically used if your primary provider hits quota limits.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={useFallback}
                    onChange={(e) => setUseFallback(e.target.checked)}
                    aria-label="Enable fallback orchestrator"
                  />
                </div>

                {useFallback && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
                        Fallback Provider
                      </label>
                      <select
                        value={fallbackProvider}
                        onChange={(e) => handleFallbackProviderChange(e.target.value)}
                        className="w-full rounded-lg px-2.5 py-2 outline-none"
                        style={{
                          backgroundColor: t.bgMain,
                          border: `1px solid ${t.border}`,
                          color: t.textPrimary,
                        }}
                      >
                        {selectableProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.id})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
                        Fallback Model
                      </label>
                      <select
                        value={fallbackModel}
                        onChange={(e) => setFallbackModel(e.target.value)}
                        className="w-full rounded-lg px-2.5 py-2 font-mono outline-none"
                        style={{
                          backgroundColor: t.bgMain,
                          border: `1px solid ${t.border}`,
                          color: t.textPrimary,
                        }}
                      >
                        {fallbackModels.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label && m.label !== m.value ? `${m.label} (${m.value})` : m.value}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                Step 3 · Review &amp; Launch
              </div>

              <div
                className="rounded-xl p-4 space-y-3 text-xs"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                  Configuration Summary
                </div>

                <div className="grid grid-cols-[150px_1fr] gap-y-2.5 gap-x-3 items-center font-mono">
                  <span style={{ color: t.textMuted }}>Enabled Providers</span>
                  <div className="flex flex-wrap gap-1.5">
                    {enabledProviders.length > 0 ? (
                      enabledProviders.map((p) => (
                        <span
                          key={p.id}
                          className="px-2 py-0.5 rounded text-[11px]"
                          style={{
                            backgroundColor: `${t.green}20`,
                            color: t.green,
                            border: `1px solid ${t.green}44`,
                          }}
                        >
                          {p.name}
                        </span>
                      ))
                    ) : (
                      <span style={{ color: t.yellow }}>None enabled yet</span>
                    )}
                  </div>

                  <span style={{ color: t.textMuted }}>Main Lead</span>
                  <span style={{ color: t.textPrimary }}>
                    {leadProvider} / {leadModel}
                  </span>

                  <span style={{ color: t.textMuted }}>Fallback Lead</span>
                  <span style={{ color: t.textSecondary }}>
                    {useFallback ? `${fallbackProvider} / ${fallbackModel}` : 'Disabled'}
                  </span>

                  <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                    <GitBranch className="w-3.5 h-3.5" />
                    Git Worktree
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: worktree ? t.green : t.textSecondary }}>
                      {worktree ? 'Isolate new sessions on wt/… branches' : 'Use direct project directory'}
                    </span>
                    <button
                      type="button"
                      aria-pressed={worktree}
                      onClick={() => setWorktree((w) => !w)}
                      className="px-2 py-0.5 rounded text-[10.5px] font-semibold"
                      style={{
                        backgroundColor: worktree ? `${t.green}22` : t.bgElevated,
                        color: worktree ? t.green : t.textMuted,
                        border: `1px solid ${worktree ? `${t.green}55` : t.borderSubtle}`,
                      }}
                    >
                      {worktree ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
              </div>

              <p className="text-[11.5px]" style={{ color: t.textSecondary }}>
                You can update providers, fetch newly installed models, or customize role routing anytime in{' '}
                <strong style={{ color: t.textPrimary }}>Settings → Providers</strong> and the{' '}
                <strong style={{ color: t.textPrimary }}>Routing</strong> tab.
              </p>
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.borderSubtle}` }}
        >
          <div className="text-xs font-mono" style={{ color: t.textSecondary }}>
            {step === 1 ? (
              <span>
                {enabledProviders.length} provider{enabledProviders.length === 1 ? '' : 's'} enabled
              </span>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 niu-hover-surface disabled:opacity-40"
                style={{ color: t.textSecondary }}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                style={{ backgroundColor: t.blue, color: '#fff' }}
              >
                {step === 1 ? 'Next: Main Lead' : 'Next: Review'}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleFinish()}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: '#fff' }}
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Rocket className="w-3.5 h-3.5" />
                )}
                {submitting ? 'Saving…' : 'Launch Workspace'}
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
