import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { hubFetch } from '../api';
import { ProviderIcon } from '../HerdrChat';
import type { ThemeTokens } from '../theme';
import type { ProviderId } from '../types';

interface QuotaLimitItem {
  note?: string;
  id: string;
  label: string;
  window: '5h' | 'weekly' | 'monthly' | 'other';
  usedPct: number;
  remainingPct: number;
  resetsAt: string | null;
  severity: 'normal' | 'warning' | 'critical';
}

export interface QuotaSnapshot {
  cached?: boolean;
  error?: string;
  provider: ProviderId;
  displayName: string;
  planLabel?: string;
  available: boolean;
  limits: QuotaLimitItem[];
  note?: string;
  checkedAt: string;
}

interface CompactUsagePill {
  id: string;
  provider: ProviderId;
  title: string;
  pct5h?: number;
  pctWk?: number;
  textLabel?: string;
  /** Tells apart two quota pools of the same provider. */
  altColor?: boolean;
  barPct: number;
  severity: 'normal' | 'warning' | 'critical';
}

export interface BackgroundActivity {
  id: string;
  label: string;
  active: boolean;
  detail?: string;
  /** Double-click (or Enter) on the indicator. */
  onOpen?: () => void;
}

const STORAGE_KEY = 'niu:usageLimitsBar';
export const USAGE_BAR_HIDDEN_STORAGE_KEY = 'niu:usageStatusBarHidden';
export const USAGE_BAR_PREFS_EVENT = 'niu:usage-status-bar-prefs';

export function readHiddenStatusBarProviders(): string[] {
  try {
    const raw = localStorage.getItem(USAGE_BAR_HIDDEN_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function setStatusBarProviderVisible(provider: string, visible: boolean): string[] {
  const current = new Set(readHiddenStatusBarProviders());
  if (visible) {
    current.delete(provider);
  } else {
    current.add(provider);
  }
  const next = Array.from(current);
  try {
    localStorage.setItem(USAGE_BAR_HIDDEN_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  window.dispatchEvent(new CustomEvent(USAGE_BAR_PREFS_EVENT, { detail: next }));
  return next;
}

export function markClaudeCached(snapshots: QuotaSnapshot[]): QuotaSnapshot[] {
  return snapshots.map(s => s.provider === 'claude' ? { ...s, cached: true } : s);
}

// Browser storage and an open tab can both outlive the hub's last response.
export function useCurrentLimits(snapshots: QuotaSnapshot[]): QuotaSnapshot[] {
  const [, tick] = useState(0);
  const now = Date.now();
  let nextChange = Infinity;
  const current = snapshots.map(s => {
    if (s.provider !== 'claude' || !s.available) return s;
    const checked = Date.parse(s.checkedAt);
    const staleAt = checked + 120_000;
    if (!s.cached && staleAt > now) nextChange = staleAt;
    const limits = (s.limits ?? []).filter(limit => {
      if (!Number.isFinite(limit?.usedPct) || !Number.isFinite(checked)) return false;
      const reset = Date.parse(limit.resetsAt ?? '');
      const duration = limit.window === '5h' ? 5 * 3_600_000 : 7 * 86_400_000;
      const expiry = Number.isFinite(reset) ? reset : checked + duration;
      if (expiry <= now) return false;
      nextChange = Math.min(nextChange, expiry);
      return true;
    });
    return { ...s, limits, available: limits.length > 0, cached: s.cached || now >= staleAt };
  });
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return;
    const timer = window.setTimeout(() => tick(n => n + 1), Math.min(nextChange - Date.now(), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [nextChange]);
  return current;
}

function readCached(): QuotaSnapshot[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? markClaudeCached(parsed as QuotaSnapshot[]) : [];
  } catch {
    return [];
  }
}

/** e.g. "resets in 2h 13m (23:40)"; empty when the provider reports no reset time. */
function formatReset(resetsAt: string | null): string {
  const at = resetsAt ? new Date(resetsAt) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  const mins = Math.round((at.getTime() - Date.now()) / 60_000);
  if (mins <= 0) return 'reset due';
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const left = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
  const clock = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const when = d > 0 ? `${at.toLocaleDateString(undefined, { weekday: 'short' })} ${clock}` : clock;
  return `resets in ${left} (${when})`;
}

/** One tooltip line per quota window. */
function limitLines(...limits: Array<QuotaLimitItem | undefined>): string {
  return limits
    .filter((l) => l !== undefined)
    .map((l) => {
      const name = l.window === '5h' ? '5h' : 'Weekly';
      return [`\n${name}: ${Math.round(l.usedPct)}% used`, formatReset(l.resetsAt)].filter(Boolean).join(' · ');
    })
    .join('');
}

function toCompactPills(snapshots: QuotaSnapshot[]): CompactUsagePill[] {
  const pills: CompactUsagePill[] = [];

  for (const snap of snapshots) {
    if (!snap.available) continue;

    if (snap.provider === 'opencode' && snap.limits.length === 0) {
      const msgMatch = /(\d+)\s+messages/i.exec(snap.note || '');
      const inMatch = /In\s+([^\s/]+)/i.exec(snap.note || '');
      const compactText = inMatch
        ? `Free · ${inMatch[1]} in`
        : msgMatch
          ? `Free · ${msgMatch[1]} msgs`
          : 'Free';
      pills.push({
        id: 'opencode',
        provider: 'opencode',
        title: `OpenCode (${snap.planLabel || 'Free / BYOK'})${snap.note ? ` · ${snap.note}` : ''}`,
        textLabel: compactText,
        barPct: 0,
        severity: 'normal',
      });
      continue;
    }

    if (snap.limits.length === 0) continue;

    if (snap.provider === 'gemini-neon') {
      // Split Antigravity's Gemini Models and Claude/GPT Models into separate compact pills
      const groups: Array<{ id: string; match: RegExp; title: string; altColor?: boolean }> = [
        { id: 'agy-gemini', match: /gemini/i, title: 'Antigravity · Gemini Models' },
        { id: 'agy-claude', match: /claude|gpt/i, title: 'Antigravity · Claude & GPT Models', altColor: true },
      ];
      for (const g of groups) {
        const subset = snap.limits.filter((l) => g.match.test(l.label));
        if (subset.length === 0) continue;
        const l5 = subset.find((l) => l.window === '5h');
        const lw = subset.find((l) => l.window === 'weekly');
        const p5 = l5 ? Math.round(l5.usedPct) : undefined;
        const pw = lw ? Math.round(lw.usedPct) : undefined;
        const barPct = Math.max(p5 ?? 0, pw ?? 0);
        const severity = barPct >= 90 ? 'critical' : barPct >= 75 ? 'warning' : 'normal';
        pills.push({
          id: g.id,
          provider: 'gemini-neon',
          altColor: g.altColor,
          title: `${g.title}${limitLines(l5, lw)}`,
          pct5h: p5,
          pctWk: pw,
          barPct,
          severity,
        });
      }
      continue;
    }

    const cached = snap.cached ? `\nCached · ${new Date(snap.checkedAt).toLocaleString()}` : '';
    const l5 = snap.limits.find((l) => l.window === '5h');
    const lw = snap.limits.find((l) => l.window === 'weekly');
    if (!l5 && !lw) continue;
    const p5 = l5 ? Math.round(l5.usedPct) : undefined;
    const pw = lw ? Math.round(lw.usedPct) : undefined;
    const barPct = Math.max(p5 ?? 0, pw ?? 0);
    const severity = barPct >= 90 ? 'critical' : barPct >= 75 ? 'warning' : 'normal';
    pills.push({
      id: snap.provider,
      provider: snap.provider,
      title: `${snap.planLabel || snap.displayName}${cached}${limitLines(l5, lw)}`,
      pct5h: p5,
      pctWk: pw,
      barPct,
      severity,
    });
  }

  return pills;
}

export function UsageLimitBar({
  onOpenUsage,
  leftSlot,
  rightSlot,
  backgroundActivities = [],
  disabledProviders = [],
  t,
}: {
  /** Providers switched off in the Providers view; their quotas are not shown. */
  disabledProviders?: string[];
  onOpenUsage: () => void;
  leftSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
  backgroundActivities?: readonly BackgroundActivity[];
  t: ThemeTokens;
}) {
  const [snapshots, setSnapshots] = useState<QuotaSnapshot[]>(readCached);
  const [hiddenProviders, setHiddenProviders] = useState<string[]>(readHiddenStatusBarProviders);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const onPrefs = (e: Event) => {
      const detail = (e as CustomEvent<string[]>).detail;
      setHiddenProviders(Array.isArray(detail) ? detail : readHiddenStatusBarProviders());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === USAGE_BAR_HIDDEN_STORAGE_KEY) {
        setHiddenProviders(readHiddenStatusBarProviders());
      }
    };
    window.addEventListener(USAGE_BAR_PREFS_EVENT, onPrefs);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(USAGE_BAR_PREFS_EVENT, onPrefs);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshots));
    } catch {
      // In-memory readings still work without browser storage.
    }
  }, [snapshots]);

  const loadLimits = useCallback(async (force = false) => {
    if (force) setRefreshing(true);
    try {
      const res = await hubFetch<{ limits: QuotaSnapshot[] }>(
        `/api/usage/limits${force ? '?refresh=1' : ''}`
      );
      if (Array.isArray(res.limits)) {
        // A browser may still have a reading if the hub lost its disk cache.
        // Respect omitted (disabled) providers by only replacing explicit failures.
        setSnapshots(previous => res.limits.map(s => {
          if (s.provider !== 'claude' || s.available) return s;
          const last = previous.find(item => item.provider === 'claude' && item.available);
          return last ? { ...last, cached: true } : s;
        }));
      }
    } catch {
      setSnapshots(markClaudeCached);
    } finally {
      if (force) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadLimits(false);
    const id = window.setInterval(() => void loadLimits(false), 120_000);
    return () => window.clearInterval(id);
  }, [loadLimits]);

  const hiddenSet = new Set([...hiddenProviders, ...disabledProviders]);
  const pills = toCompactPills(useCurrentLimits(snapshots).filter((s) => !hiddenSet.has(s.provider)));
  const activeActivities = backgroundActivities.filter((activity) => activity.active);

  return (
    <div
      className="h-8 px-3 flex items-center gap-3 shrink-0 select-none overflow-x-auto text-[11px] font-mono"
      style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.border}` }}
    >
      <div className="flex shrink-0 items-center gap-4">
        {leftSlot}
        {pills.map((pill) => {
          const barColor =
            pill.severity === 'critical'
              ? t.red
              : pill.severity === 'warning'
                ? t.yellow
                : t.textMuted;
          const clamped = Math.max(0, Math.min(100, pill.barPct));
          return (
            <button
              key={pill.id}
              type="button"
              onClick={onOpenUsage}
              title={`${pill.title}\nClick to open Usage`}
              className="flex items-center gap-2 shrink-0 hover:opacity-85 transition-opacity"
              style={{ color: t.textSecondary }}
            >
              {/* No pointer events: the icon's own title would hide the quota tooltip. */}
              <span className="flex pointer-events-none">
                <ProviderIcon provider={pill.provider} size={13} color={pill.altColor ? t.purple : undefined} t={t} />
              </span>
              {pill.textLabel ? (
                <span className="whitespace-nowrap" style={{ color: t.textMuted }}>
                  {pill.textLabel}
                </span>
              ) : (
                <>
                  <span
                    className="w-11 h-1.5 rounded-full overflow-hidden shrink-0"
                    style={{ backgroundColor: `${t.textMuted}28` }}
                  >
                    <span
                      className="block h-full rounded-full transition-all"
                      style={{ width: `${Math.max(clamped, 4)}%`, backgroundColor: barColor }}
                    />
                  </span>
                  <span className="whitespace-nowrap">
                    {pill.pct5h != null && <span>{pill.pct5h}% 5h</span>}
                    {pill.pct5h != null && pill.pctWk != null && (
                      <span className="mx-1.5" style={{ color: t.textMuted }}>
                        ·
                      </span>
                    )}
                    {pill.pctWk != null && (
                      <span style={{ color: pill.pctWk >= 90 ? t.red : pill.pctWk >= 75 ? t.yellow : undefined }}>
                        {pill.pctWk}% wk
                      </span>
                    )}
                  </span>
                </>
              )}
            </button>
          );
        })}

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void loadLimits(true)}
          className="p-1 rounded hover:opacity-80 disabled:opacity-50 shrink-0"
          style={{ color: t.textMuted }}
          title="Refresh usage limits"
          aria-label="Refresh usage limits"
        >
          <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <span role="status" aria-live="polite" className="sr-only">
        {activeActivities.map(({ detail, label }) => detail || label).join('. ')}
      </span>
      {(activeActivities.length > 0 || rightSlot) && (
        <div className="ml-auto flex min-w-0 items-center gap-3">
          {activeActivities.length > 0 && (
            <div className="flex min-w-0 items-center gap-3 overflow-hidden">
              {activeActivities.map(({ id, label, detail, onOpen }) => (
                <span key={id} data-tooltip={onOpen ? `${detail || label} · double-click for logs` : detail || label}
                  {...(onOpen ? {
                    role: 'button', tabIndex: 0, onDoubleClick: onOpen,
                    onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') onOpen(); },
                  } : { 'aria-hidden': true })}
                  className={`flex min-w-0 items-center gap-1.5${onOpen ? ' cursor-pointer select-none' : ''}`}
                  style={{ color: t.textSecondary }}>
                  <Loader2 className="h-3 w-3 shrink-0 motion-safe:animate-spin" style={{ color: t.cyan }} />
                  <span className="truncate">{label}</span>
                </span>
              ))}
            </div>
          )}
          {rightSlot && <div className="flex shrink-0 items-center gap-1.5">{rightSlot}</div>}
        </div>
      )}
    </div>
  );
}
