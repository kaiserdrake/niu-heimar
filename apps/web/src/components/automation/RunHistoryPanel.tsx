import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Terminal,
} from 'lucide-react';
import { hubFetch } from '../../api';
import { formatRelativeShort } from '../../lib/format';
import { LiveText } from '../../lib/liveText';
import type { ThemeTokens } from '../../theme';
import type { AutomationRun, AutomationRunStatus, AutomationStepRun } from '../../types';
import {
  formatDurationMs,
  formatTokensCompact,
  getBudgetBarColor,
  getRunStatusStyle,
  normalizeRun,
  normalizeStepRun,
  type NormalizedRun,
  type NormalizedStepRun,
} from './helpers';

export interface RunHistoryPanelProps {
  runs: AutomationRun[];
  loading?: boolean;
  showAutomationName?: boolean;
  liveStepUpdates?: Record<string, Record<string, { status: string; tokensIn?: number; tokensOut?: number; durationMs?: number; error?: string }>>;
  onRefresh: () => void;
  onCancelRun: (runId: string) => Promise<void>;
  onRunWithoutLimit?: (automationId: string) => Promise<void>;
  onOpenNoteInVault?: (noteId: string) => void;
  onOpenResearchTopic?: (topicId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onSelectAutomation?: (automationId: string) => void;
  t: ThemeTokens;
}

interface RunDetailResponse {
  run?: AutomationRun;
  steps?: AutomationStepRun[];
}

const TERMINAL_RUN_STATUSES = new Set<AutomationRunStatus>([
  'succeeded',
  'failed',
  'partial',
  'limit_reached',
  'cancelled',
]);

export function RunHistoryPanel({
  runs,
  loading = false,
  showAutomationName = false,
  liveStepUpdates,
  onRefresh,
  onCancelRun,
  onRunWithoutLimit,
  onOpenNoteInVault,
  onOpenResearchTopic,
  onOpenSession,
  onSelectAutomation,
  t,
}: RunHistoryPanelProps) {
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [stepsByRunId, setStepsByRunId] = useState<Record<string, NormalizedStepRun[]>>({});
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const prevStatusByRunIdRef = useRef<Record<string, AutomationRunStatus>>({});

  const normalizedRuns = runs.map(normalizeRun);

  const loadRunDetail = useCallback(async (runId: string) => {
    setLoadingRunId(runId);
    try {
      const res = await hubFetch<RunDetailResponse & AutomationRun>(`/api/automations/runs/${encodeURIComponent(runId)}`);
      const rawSteps = res.steps ?? res.run?.steps ?? [];
      setStepsByRunId((prev) => ({
        ...prev,
        [runId]: rawSteps.map(normalizeStepRun).sort((a, b) => a.stepIndex - b.stepIndex),
      }));
    } catch {
      // Ignore transient load error
    } finally {
      setLoadingRunId((cur) => (cur === runId ? null : cur));
    }
  }, []);

  useEffect(() => {
    if (expandedRunId) {
      void loadRunDetail(expandedRunId);
    }
  }, [expandedRunId, runs.length, loadRunDetail]);

  // Invalidate cached step details (and immediately refetch if expanded) when a run transitions to a terminal status.
  useEffect(() => {
    const prevStatuses = prevStatusByRunIdRef.current;
    const nextStatuses: Record<string, AutomationRunStatus> = {};
    const transitionedIds: string[] = [];

    for (const run of runs) {
      nextStatuses[run.id] = run.status;
      const prevStatus = prevStatuses[run.id];
      if (
        prevStatus !== undefined &&
        prevStatus !== run.status &&
        TERMINAL_RUN_STATUSES.has(run.status)
      ) {
        transitionedIds.push(run.id);
      }
    }

    prevStatusByRunIdRef.current = nextStatuses;

    if (transitionedIds.length > 0) {
      const collapsedToInvalidate = transitionedIds.filter((id) => id !== expandedRunId);
      if (collapsedToInvalidate.length > 0) {
        setStepsByRunId((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of collapsedToInvalidate) {
            if (id in next) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      if (expandedRunId && transitionedIds.includes(expandedRunId)) {
        void loadRunDetail(expandedRunId);
      }
    }
  }, [runs, expandedRunId, loadRunDetail]);

  const toggleExpand = (run: NormalizedRun) => {
    if (expandedRunId === run.id) {
      setExpandedRunId(null);
      return;
    }
    setExpandedRunId(run.id);
    if (run.steps && run.steps.length > 0) {
      setStepsByRunId((prev) => ({
        ...prev,
        [run.id]: run.steps!.map(normalizeStepRun).sort((a, b) => a.stepIndex - b.stepIndex),
      }));
    }
    void loadRunDetail(run.id);
  };

  const renderDeepLinks = (step: NormalizedStepRun) => {
    const out = step.output || {};
    const links: React.ReactNode[] = [];

    if (typeof out.noteId === 'string' && out.noteId && onOpenNoteInVault) {
      links.push(
        <button
          key={`note-${out.noteId}`}
          type="button"
          onClick={() => onOpenNoteInVault(out.noteId as string)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium hover:opacity-85"
          style={{ backgroundColor: `${t.purple}20`, color: t.purple, border: `1px solid ${t.purple}44` }}
        >
          <BookOpen className="w-3 h-3" />
          <span>Open Note in Vault</span>
        </button>
      );
    }

    if (typeof out.topicId === 'string' && out.topicId && onOpenResearchTopic) {
      links.push(
        <button
          key={`topic-${out.topicId}`}
          type="button"
          onClick={() => onOpenResearchTopic(out.topicId as string)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium hover:opacity-85"
          style={{ backgroundColor: `${t.cyan}20`, color: t.cyan, border: `1px solid ${t.cyan}44` }}
        >
          <FlaskConical className="w-3 h-3" />
          <span>Open Research Topic</span>
        </button>
      );
    }

    if (Array.isArray(out.topics) && onOpenResearchTopic) {
      const topics = out.topics as Array<{ topicId?: string; title?: string }>;
      for (const tp of topics.slice(0, 4)) {
        if (!tp?.topicId) continue;
        links.push(
          <button
            key={`topic-${tp.topicId}`}
            type="button"
            onClick={() => onOpenResearchTopic(tp.topicId!)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium hover:opacity-85"
            style={{ backgroundColor: `${t.cyan}18`, color: t.cyan, border: `1px solid ${t.cyan}33` }}
          >
            <FlaskConical className="w-3 h-3" />
            <span className="truncate max-w-[160px]">{tp.title || tp.topicId}</span>
          </button>
        );
      }
    }

    if (typeof out.sessionId === 'string' && out.sessionId && onOpenSession) {
      links.push(
        <button
          key={`sess-${out.sessionId}`}
          type="button"
          onClick={() => onOpenSession(out.sessionId as string)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium hover:opacity-85"
          style={{ backgroundColor: `${t.blue}20`, color: t.blue, border: `1px solid ${t.blue}44` }}
        >
          <Terminal className="w-3 h-3" />
          <span>Jump to Session</span>
        </button>
      );
    }

    if (links.length === 0) return null;
    return <div className="flex flex-wrap gap-1.5 pt-1.5">{links}</div>;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium" style={{ color: t.textSecondary }}>
          {normalizedRuns.length} run{normalizedRuns.length === 1 ? '' : 's'}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium niu-hover-surface disabled:opacity-50"
          style={{ border: `1px solid ${t.border}`, color: t.textSecondary }}
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {normalizedRuns.length === 0 ? (
        <div
          className="rounded-xl p-8 text-center text-xs"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textMuted }}
        >
          {loading ? 'Loading runs…' : 'No runs recorded yet. Click Run Now or Dry Run to test this workflow.'}
        </div>
      ) : (
        <div className="space-y-2">
          {normalizedRuns.map((run) => {
            const st = getRunStatusStyle(run.status, t);
            const isExpanded = expandedRunId === run.id;
            const isRunning = run.status === 'running' || run.status === 'queued';
            const steps = stepsByRunId[run.id] || [];
            const liveMap = liveStepUpdates?.[run.id];
            const budgetColor = run.tokenLimitMax
              ? getBudgetBarColor(run.effectiveTokensUsed, run.tokenLimitMax, run.limitReached, t)
              : t.blue;
            const budgetPct = run.tokenLimitMax
              ? Math.min(100, Math.round((run.effectiveTokensUsed / run.tokenLimitMax) * 100))
              : 0;
            const maxStepTokens = Math.max(1, ...steps.map((s) => s.totalTokens));

            return (
              <div
                key={run.id}
                className="rounded-xl overflow-hidden"
                style={{
                  backgroundColor: t.bgChrome,
                  border: `1px solid ${run.limitReached ? `${t.yellow}66` : t.border}`,
                }}
              >
                {/* Run Summary Row */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => toggleExpand(run)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggleExpand(run);
                    }
                  }}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer niu-hover-surface"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />
                    )}

                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold shrink-0"
                      style={{ backgroundColor: st.bg, color: st.color }}
                    >
                      {isRunning && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                      {run.limitReached && <AlertTriangle className="w-2.5 h-2.5" />}
                      {st.label}
                    </span>

                    {showAutomationName && run.automationName && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (run.automationId) onSelectAutomation?.(run.automationId);
                        }}
                        className="text-xs font-semibold truncate hover:underline"
                        style={{ color: t.blue }}
                      >
                        {run.automationName}
                      </button>
                    )}

                    <span className="text-xs truncate" style={{ color: t.textPrimary }}>
                      {run.summary || run.error || `${run.triggerKind} run`}
                    </span>

                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
                      style={{ backgroundColor: t.bgElevated, color: t.textMuted }}
                    >
                      {run.triggerKind}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 text-[11px] font-mono">
                    {/* Token counter + compact budget bar */}
                    {(run.runTokensTotal > 0 || run.tokenLimitMax) && (
                      <div className="flex items-center gap-2">
                        <span style={{ color: run.limitReached ? t.yellow : t.textSecondary }}>
                          {formatTokensCompact(run.effectiveTokensUsed)}
                          {run.tokenLimitMax ? ` / ${formatTokensCompact(run.tokenLimitMax)}` : ' tok'}
                        </span>
                        {run.tokenLimitMax && (
                          <div
                            className="w-16 h-1.5 rounded-full overflow-hidden hidden sm:block"
                            style={{ backgroundColor: t.bgMain }}
                          >
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${budgetPct}%`, backgroundColor: budgetColor }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <span className="inline-flex items-center gap-1" style={{ color: t.textMuted }}>
                      <Clock className="w-3 h-3" />
                      {formatDurationMs(run.durationMs)}
                    </span>

                    <span style={{ color: t.textMuted }}>
                      {run.startedAt ? <LiveText read={() => `${formatRelativeShort(run.startedAt)} ago`} /> : ''}
                    </span>

                    {isRunning && (
                      <button
                        type="button"
                        disabled={cancellingRunId === run.id}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setCancellingRunId(run.id);
                          try {
                            await onCancelRun(run.id);
                          } finally {
                            setCancellingRunId(null);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-sans font-medium"
                        style={{ backgroundColor: `${t.red}22`, color: t.red, border: `1px solid ${t.red}55` }}
                      >
                        <Square className="w-2.5 h-2.5" />
                        <span>Cancel</span>
                      </button>
                    )}

                    {run.limitReached && !isRunning && onRunWithoutLimit && run.automationId && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onRunWithoutLimit(run.automationId);
                        }}
                        title="Run once ignoring the token limiter"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-sans font-medium"
                        style={{ backgroundColor: `${t.yellow}20`, color: t.yellow, border: `1px solid ${t.yellow}55` }}
                      >
                        <Play className="w-2.5 h-2.5" />
                        <span>Run Once Unlimited</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Per-Step Trace */}
                {isExpanded && (
                  <div
                    className="px-4 py-3 space-y-3"
                    style={{ backgroundColor: t.bgMain, borderTop: `1px solid ${t.borderSubtle}` }}
                  >
                    {/* Live Token Budget Meter */}
                    {run.tokenLimitMax && (
                      <div
                        className="rounded-lg p-2.5 space-y-1.5"
                        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span style={{ color: t.textSecondary }}>
                            Token Budget ({run.tokenLimitPreset || 'custom'} ·{' '}
                            {run.tokenLimitScope === 'daily'
                              ? 'Daily 24h'
                              : run.tokenLimitScope === 'weekly'
                                ? 'Weekly 7d'
                                : 'Per Run'}
                            )
                          </span>
                          <span className="font-mono" style={{ color: budgetColor }}>
                            {run.effectiveTokensUsed.toLocaleString()} / {run.tokenLimitMax.toLocaleString()} ({budgetPct}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: t.bgMain }}>
                          <div
                            className="h-full rounded-full transition-all"
                            style={{ width: `${budgetPct}%`, backgroundColor: budgetColor }}
                          />
                        </div>
                        {run.tokenLimitPriorUsed > 0 && (
                          <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                            Prior window usage: {run.tokenLimitPriorUsed.toLocaleString()} + this run:{' '}
                            {run.runTokensTotal.toLocaleString()} ({run.tokenSource})
                          </div>
                        )}
                      </div>
                    )}

                    {run.error && (
                      <div
                        className="rounded-lg px-3 py-2 text-xs font-mono whitespace-pre-wrap"
                        style={{ backgroundColor: `${t.red}14`, border: `1px solid ${t.red}44`, color: t.red }}
                      >
                        {run.error}
                      </div>
                    )}

                    {loadingRunId === run.id && steps.length === 0 ? (
                      <div className="flex items-center gap-2 text-xs py-2" style={{ color: t.textMuted }}>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Loading step trace…</span>
                      </div>
                    ) : steps.length === 0 ? (
                      <div className="text-xs" style={{ color: t.textMuted }}>
                        No step trace recorded for this run.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {steps.map((step) => {
                          const live = isRunning ? liveMap?.[step.stepId] : undefined;
                          const effectiveStatus = (live?.status as typeof step.status) || step.status;
                          const stepStyle = getRunStatusStyle(effectiveStatus, t);
                          const stepTokens =
                            live && (live.tokensIn !== undefined || live.tokensOut !== undefined)
                              ? (live.tokensIn ?? 0) + (live.tokensOut ?? 0)
                              : step.totalTokens;
                          const sharePct = Math.min(100, Math.round((stepTokens / maxStepTokens) * 100));

                          return (
                            <div
                              key={step.id}
                              className="rounded-lg p-3 space-y-1.5"
                              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                                    #{step.stepIndex + 1}
                                  </span>
                                  <span className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                                    {step.stepName}
                                  </span>
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                                    style={{ backgroundColor: t.bgMain, color: t.cyan }}
                                  >
                                    {step.stepType}
                                  </span>
                                  <span
                                    className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                                    style={{ backgroundColor: stepStyle.bg, color: stepStyle.color }}
                                  >
                                    {stepStyle.label}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2.5 text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                                  {(step.provider || step.model) && (
                                    <span>{[step.provider, step.model].filter(Boolean).join(' / ')}</span>
                                  )}
                                  {stepTokens > 0 && (
                                    <span title={`In: ${step.tokensIn} / Out: ${step.tokensOut} (${step.tokenSource})`}>
                                      {formatTokensCompact(stepTokens)} ({step.tokenSource === 'estimated' ? '~est' : 'exact'})
                                    </span>
                                  )}
                                  <span>{formatDurationMs(live?.durationMs ?? step.durationMs)}</span>
                                </div>
                              </div>

                              {/* Per-step token share bar */}
                              {stepTokens > 0 && (
                                <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: t.bgMain }}>
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${Math.max(4, sharePct)}%`,
                                      backgroundColor:
                                        effectiveStatus === 'limit_reached' ? t.yellow : t.purple,
                                    }}
                                  />
                                </div>
                              )}

                              {(live?.error || step.error) && (
                                <div className="text-[11px] font-mono" style={{ color: t.red }}>
                                  {live?.error || step.error}
                                </div>
                              )}

                              {step.logsText && (
                                <pre
                                  className="text-[11px] font-mono p-2 rounded-md overflow-x-auto max-h-40 whitespace-pre-wrap"
                                  style={{ backgroundColor: t.bgMain, color: t.textSecondary }}
                                >
                                  {step.logsText}
                                </pre>
                              )}

                              {renderDeepLinks(step)}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
