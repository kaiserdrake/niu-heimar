import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Clock,
  Cpu,
  Eye,
  EyeOff,
  Gauge,
  Layers,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { hubFetch } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { BarList, ProviderDonut, type BreakdownRow } from '../components/UsageBreakdown';
import {
  markClaudeCached,
  type QuotaSnapshot,
  useCurrentLimits,
  readHiddenStatusBarProviders,
  setStatusBarProviderVisible,
  USAGE_BAR_PREFS_EVENT,
} from '../components/UsageLimitBar';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { AgentNode, DomainName, ProviderId, SessionRecord, SkillRecord, VaultNoteRecord } from '../types';
import { LiveText } from '../lib/liveText';

type UsageScope = 'all' | 'hub';

interface UsageApiResponse {
  scope?: UsageScope;
  days: number;
  limits: QuotaSnapshot[];
  summary: {
    totalRequests: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    totalDurationMs: number;
  };
  byProvider: Array<{
    provider: ProviderId;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
  }>;
  byDomain: Array<{
    domain: DomainName;
    requests: number;
    inputTokens: number;
    outputTokens: number;
  }>;
  daily: Array<{
    day: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
  }>;
  byModel?: BreakdownRow[];
  byProviderFamily?: BreakdownRow[];
  byRole?: BreakdownRow[];
  bySession?: BreakdownRow[];
  recent: Array<{
    id: number;
    session_id: string | null;
    herdr_id: string | null;
    role: string | null;
    provider: ProviderId;
    model: string;
    domain: DomainName;
    input_tokens: number;
    output_tokens: number;
    duration_ms: number;
    source: 'exact' | 'estimated';
    created_at: string;
  }>;
}

export interface UsageViewProps {
  isMobile?: boolean;
  sessions?: SessionRecord[];
  agents?: AgentNode[];
  skills?: SkillRecord[];
  notes?: VaultNoteRecord[];
  t: ThemeTokens;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtResetCountdown(iso: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return 'Resetting soon';
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `Resets in ${days}d ${hours}h`;
  if (hours > 0) return `Resets in ${hours}h ${mins}m`;
  return `Resets in ${mins}m`;
}

function readCachedUsage(days: '1' | '7' | '30' | 'all', scope: UsageScope): UsageApiResponse | null {
  try {
    const raw = localStorage.getItem(`niu:usageCache:${days}:${scope}`);
    if (!raw) return null;
    const data = JSON.parse(raw) as UsageApiResponse;
    return { ...data, limits: markClaudeCached(data.limits) };
  } catch {
    return null;
  }
}

export function UsageView({ isMobile = false, sessions = [], agents = [], skills = [], notes = [], t }: UsageViewProps) {
  const [windowDays, setWindowDays] = useState<'1' | '7' | '30' | 'all'>('7');
  const [usageScope, setUsageScope] = useState<UsageScope>(() => {
    try {
      return localStorage.getItem('niu:usageScope') === 'all' ? 'all' : 'hub';
    } catch {
      return 'hub';
    }
  });
  const activeSelection = useRef({ days: windowDays, scope: usageScope });
  const [data, setData] = useState<UsageApiResponse | null>(() => readCachedUsage('7', usageScope));
  const limits = useCurrentLimits(data?.limits ?? []);
  const [loading, setLoading] = useState(!data);
  const [error, setError] = useState<string | null>(null);
  const [hiddenInBar, setHiddenInBar] = useState<string[]>(readHiddenStatusBarProviders);

  useEffect(() => {
    const onPrefs = (e: Event) => {
      const detail = (e as CustomEvent<string[]>).detail;
      setHiddenInBar(Array.isArray(detail) ? detail : readHiddenStatusBarProviders());
    };
    window.addEventListener(USAGE_BAR_PREFS_EVENT, onPrefs);
    return () => window.removeEventListener(USAGE_BAR_PREFS_EVENT, onPrefs);
  }, []);

  const loadUsage = useCallback(async (days: '1' | '7' | '30' | 'all', scope: UsageScope, refresh = false, silent = false) => {
    const selection = activeSelection.current;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ days });
      qs.set('scope', scope);
      if (refresh) qs.set('refresh', '1');
      const res = await hubFetch<UsageApiResponse>(`/api/usage?${qs.toString()}`);
      if (selection !== activeSelection.current) return;
      setData(res);
      try {
        localStorage.setItem(`niu:usageCache:${days}:${scope}`, JSON.stringify(res));
      } catch {
        // Ignore storage quota errors
      }
    } catch (err: unknown) {
      if (selection !== activeSelection.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!silent && selection === activeSelection.current) setLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    activeSelection.current = { days: windowDays, scope: usageScope };
    const cached = readCachedUsage(windowDays, usageScope);
    setData(cached);
    setLoading(!cached);
    void loadUsage(windowDays, usageScope, false, Boolean(cached));
    const timer = window.setInterval(() => {
      void loadUsage(windowDays, usageScope, false, true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [windowDays, usageScope, loadUsage]);

  const [confirmClear, setConfirmClear] = useState(false);
  const handleResetUsage = async () => {
    setConfirmClear(false);
    try {
      await hubFetch('/api/usage/reset', { method: 'POST', body: JSON.stringify({}) });
      const { days, scope } = activeSelection.current;
      await loadUsage(days, scope);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const workingAgents = agents.filter((a) => a.status === 'working').length;
  const blockedAgents = agents.filter((a) => a.status === 'blocked').length;
  const enabledSkills = skills.filter((s) => s.enabled).length;
  const pendingProposals = notes.filter((n) => n.is_proposal && n.status === 'review').length;

  const summary = data?.summary;
  const maxDailyTokens = Math.max(
    1,
    ...(data?.daily || []).map((d) => d.inputTokens + d.outputTokens)
  );

  const mobileGrid = 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3';
  const cardGrid = isMobile
    ? `${mobileGrid} [&>div]:overflow-x-auto`
    : 'grid-cols-1 lg:grid-cols-2 max-md:[&>div]:overflow-x-auto';

  return (
    <div className={`flex-1 min-w-0 overflow-y-auto space-y-6 max-w-5xl ${isMobile ? 'p-3' : 'p-3 md:p-6'}`} style={{ backgroundColor: t.bgMain }}>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold" style={{ color: t.textPrimary }}>
            Usage Limits &amp; Quota Monitor
          </h1>
          <p className="text-xs mt-0.5" style={{ color: t.textSecondary }}>
            Live 5-hour, weekly, and monthly quota windows across Claude Code, Antigravity/Gemini, and OpenCode.
          </p>
        </div>

        <div className="flex min-w-0 items-center gap-2 flex-wrap">
          <div
            className="inline-flex flex-wrap rounded-lg p-0.5 text-[11px]"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            {(
              [
                { id: '1', label: '24h' },
                { id: '7', label: '7d' },
                { id: '30', label: '30d' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setWindowDays(opt.id)}
                className="px-2.5 py-1 rounded-md font-medium transition-colors"
                style={{
                  backgroundColor: windowDays === opt.id ? t.bgElevated : 'transparent',
                  color: windowDays === opt.id ? t.textPrimary : t.textMuted,
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Usage scope"
            className="inline-flex flex-wrap rounded-lg p-0.5 text-[11px]"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            {(
              [
                { id: 'hub', label: 'Hub only', title: 'Only tokens from niu-heimar managed sessions and agents' },
                { id: 'all', label: 'All (+ External CLI)', title: 'Includes hub sessions plus local ~/.codex/sessions CLI logs started outside niu-heimar' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.title}
                aria-pressed={usageScope === opt.id}
                onClick={() => {
                  setUsageScope(opt.id);
                  try {
                    localStorage.setItem('niu:usageScope', opt.id);
                  } catch {
                    // Keep the selection in memory when storage is unavailable.
                  }
                }}
                className="px-2.5 py-1 rounded-md font-medium transition-colors"
                style={{
                  backgroundColor: usageScope === opt.id ? t.bgElevated : 'transparent',
                  color: usageScope === opt.id ? t.textPrimary : t.textMuted,
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadUsage(windowDays, usageScope, true)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: t.bgChrome, color: t.textPrimary, border: `1px solid ${t.border}` }}
            title="Force refresh live provider quotas"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Quotas
          </button>
        </div>
      </div>

      {error && (
        <div
          className="px-3 py-2 rounded-lg text-xs flex items-center gap-2"
          style={{ backgroundColor: `${t.red}18`, color: t.red, border: `1px solid ${t.red}44` }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Live Provider Usage Limits */}
      <div className="space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: t.textMuted }}>
          <Gauge className="w-3.5 h-3.5" style={{ color: t.cyan }} />
          Live Provider Limits
        </div>

        <div className={`grid gap-4 [&>div]:min-w-0 ${cardGrid}`}>
          {limits.map((snap) => {
            const accent = getProviderColor(snap.provider, t);
            return (
              <div
                key={snap.provider}
                className="rounded-xl p-4 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: snap.available ? accent : t.textMuted }} />
                    <span className="text-xs font-semibold truncate" style={{ color: t.textPrimary }}>
                      {snap.displayName}
                    </span>
                    {snap.planLabel && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
                        style={{ backgroundColor: t.bgElevated, color: accent }}
                      >
                        {snap.planLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {(() => {
                      const shown = !hiddenInBar.includes(snap.provider);
                      return (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={shown}
                          aria-label={`Show ${snap.displayName} in bottom status bar`}
                          onClick={() => setHiddenInBar(setStatusBarProviderVisible(snap.provider, !shown))}
                          title={
                            shown
                              ? `Showing ${snap.displayName} in bottom status bar — click to hide`
                              : `Hidden from bottom status bar — click to show`
                          }
                          className="p-1 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer"
                          style={{
                            backgroundColor: shown ? `${t.green}1c` : t.bgElevated,
                            color: shown ? t.green : t.textMuted,
                            border: `1px solid ${shown ? `${t.green}44` : t.borderSubtle}`,
                          }}
                        >
                          {shown ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                        </button>
                      );
                    })()}
                    <span
                      className="text-[10px] font-mono font-medium"
                      style={{ color: snap.available && !snap.cached ? t.green : t.textMuted }}
                    >
                      {!snap.available ? 'Unavailable' : snap.cached ? `Cached · ${new Date(snap.checkedAt).toLocaleString()}` : 'Live'}
                    </span>
                  </div>
                </div>

                {snap.error && (
                  <div className="text-[11px] font-mono" style={{ color: t.red }}>
                    {snap.error}
                  </div>
                )}

                {snap.note && (
                  <div className="text-[11px] font-mono" style={{ color: t.textSecondary }}>
                    {snap.note}
                  </div>
                )}

                {snap.limits.length > 0 && (
                  <div className="space-y-3">
                    {snap.limits.map((lim) => {
                      const barColor =
                        lim.severity === 'critical'
                          ? t.red
                          : lim.severity === 'warning'
                            ? t.yellow
                            : accent;
                      const resetLabel = fmtResetCountdown(lim.resetsAt);
                      return (
                        <div key={lim.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11.5px]">
                            <span className="font-medium truncate" style={{ color: t.textPrimary }}>
                              {lim.label}
                            </span>
                            <span className="font-mono font-semibold shrink-0" style={{ color: barColor }}>
                              {lim.usedPct}% used
                            </span>
                          </div>
                          <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: t.bgMain }}>
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.min(100, Math.max(0, lim.usedPct))}%`,
                                backgroundColor: barColor,
                              }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                            <span>{lim.remainingPct}% remaining</span>
                            {resetLabel ? (
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                <LiveText read={() => fmtResetCountdown(lim.resetsAt) ?? ''} />
                              </span>
                            ) : lim.note ? (
                              <span className="truncate max-w-[65%]">{lim.note}</span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Workspace Telemetry Cards */}
      <div className={`grid gap-3 ${isMobile ? mobileGrid : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-4'}`}>
        {[
          {
            label: 'Tracked Turns',
            value: String(summary?.totalRequests ?? 0),
            sub: `${fmtTokens(summary?.totalTokens ?? 0)} total tokens`,
            icon: Activity,
            color: t.cyan,
          },
          {
            label: 'Sessions',
            value: String(sessions.length),
            sub: `${sessions.filter((s) => Boolean(s.worktree_branch)).length} worktree-backed · ${sessions.filter(s => s.workspace_mode === 'directory').length} without workspace`,
            icon: Layers,
            color: t.blue,
          },
          {
            label: 'Session Agents',
            value: String(agents.length),
            sub: workingAgents > 0 ? `${workingAgents} working · ${blockedAgents} blocked` : `${blockedAgents} waiting input`,
            icon: Cpu,
            color: t.purple,
          },
          {
            label: 'Skills & Vault',
            value: `${enabledSkills} / ${notes.length}`,
            sub: `${pendingProposals} proposal${pendingProposals === 1 ? '' : 's'} in review`,
            icon: enabledSkills > 0 ? Sparkles : BookOpen,
            color: t.green,
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-xl p-3.5 space-y-1.5"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div className="flex items-center justify-between text-[11px]" style={{ color: t.textSecondary }}>
                <span>{card.label}</span>
                <Icon className="w-3.5 h-3.5" style={{ color: card.color }} />
              </div>
              <div className="text-2xl font-semibold font-mono" style={{ color: t.textPrimary }}>
                {card.value}
              </div>
              <div className="text-[10.5px] font-mono truncate" style={{ color: t.textMuted }}>
                {card.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* Daily Activity */}
      <div className="grid grid-cols-1 gap-4">
        <div
          className="rounded-xl p-4 space-y-3"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
            Daily Token Activity
          </div>
          {data && data.daily.length > 0 ? (
            <div className="h-32 flex gap-1.5 pt-2 max-md:overflow-x-auto max-md:[&>div]:min-w-[40px]">
              {data.daily.slice(-14).map((d) => {
                const tok = d.inputTokens + d.outputTokens;
                const heightPct = Math.max(4, Math.round((tok / maxDailyTokens) * 100));
                return (
                  <div key={d.day} className="flex-1 min-w-0 h-full flex flex-col items-center gap-1">
                    <span className="text-[9px] font-mono" style={{ color: t.textSecondary }}>{fmtTokens(tok)}</span>
                    {/* The bar needs a parent with a definite height for the percentage to resolve. */}
                    <div className="flex-1 min-h-0 w-full flex items-end">
                      <div
                        className="w-full rounded-t"
                        style={{ height: `${heightPct}%`, backgroundColor: `${t.cyan}cc` }}
                        title={`${d.day}: ${fmtTokens(tok)} tokens (${d.requests} turns)`}
                      />
                    </div>
                    <span className="text-[9px] font-mono truncate w-full text-center" style={{ color: t.textMuted }}>
                      {d.day.slice(5)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-xs py-4 text-center" style={{ color: t.textMuted }}>
              Daily activity chart will populate as turns are logged.
            </div>
          )}
        </div>
      </div>

      {/* Token breakdowns, highest first */}
      {data && (
        <div className="space-y-2">
          {usageScope === 'all' && (
            <p className="text-[11px]" style={{ color: t.textMuted }}>
              External CLI entries come from local ~/.codex/sessions logs started outside niu-heimar. Switch to Hub only to view strictly hub-managed agent usage.
            </p>
          )}
          <div className={`grid gap-4 [&>div]:min-w-0 ${cardGrid}`}>
            <ProviderDonut rows={data.byProviderFamily ?? []} t={t} />
            <BarList title="Tokens by Agent Type" rows={data.byRole ?? []} color={() => t.purple} t={t} />
            <BarList title="Tokens by Model" rows={data.byModel ?? []} color={(r) => getProviderColor(r.provider ?? '', t)} t={t} />
            <BarList title="Tokens by Session (top 8)" rows={(data.bySession ?? []).map(row => {
              const session = sessions.find(s => s.id === row.key);
              if (session?.workspace_mode !== 'directory') return row;
              const location = [session.project_domain, session.machine_id, session.worktree_path].join(' · ');
              return { ...row, label: row.label + ' · No workspace · ' + session.machine_id, detail: location };
            })} color={() => t.cyan} t={t} />
          </div>
        </div>
      )}

      {data && data.summary.totalRequests > 0 && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="text-[11px] inline-flex items-center gap-1 hover:opacity-80"
            style={{ color: t.textMuted }}
            title="Clear local turn history"
          >
            <Trash2 className="w-3 h-3" />
            Clear Usage Log
          </button>
        </div>
      )}

      {confirmClear && (
        <ConfirmDialog
          t={t}
          title="Clear usage log?"
          onClose={() => setConfirmClear(false)}
          actions={[
            { label: 'Cancel', onClick: () => setConfirmClear(false) },
            { label: 'Clear Usage Log', color: t.red, onClick: () => void handleResetUsage() },
          ]}
        >
          <p style={{ color: t.textSecondary }}>
            Clear locally logged turn history? Live provider quota limits are unaffected.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
