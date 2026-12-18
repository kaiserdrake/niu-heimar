import React, { useState } from 'react';
import { Gauge, Info, ShieldCheck } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { AutomationConfig, AutomationLimiter, TokenLimitPreset, TokenLimitScope } from '../../types';
import {
  DEFAULT_LIMITER_PRESETS,
  DEFAULT_MAX_CUSTOM_TOKEN_LIMIT,
  formatTokensCompact,
  resolveLimiterMaxTokens,
} from './helpers';

export interface LimiterCardProps {
  limiter: AutomationLimiter;
  config: AutomationConfig | null;
  windowTokensUsed?: number;
  onChange: (next: AutomationLimiter) => void;
  t: ThemeTokens;
}

const PRESET_HINTS: Record<Exclude<TokenLimitPreset, 'custom'>, string> = {
  low: '1–3 Research Topic refreshes + concise Daily Brief synthesis',
  medium: '5–10 Research Topic refreshes or 1 focused coding/review session task',
  high: 'Broad research sweeps (15+ topics) or multi-step overnight pipelines',
};

function parseTokenShorthand(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/,/g, '');
  if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/.exec(s);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const mult = m[2] === 'm' ? 1_000_000 : m[2] === 'k' ? 1_000 : 1;
  return Math.round(num * mult);
}

export function LimiterCard({
  limiter,
  config,
  windowTokensUsed = 0,
  onChange,
  t,
}: LimiterCardProps) {
  const presets = config?.limiterPresets ?? DEFAULT_LIMITER_PRESETS;
  const maxCustom = config?.maxCustomTokenLimit ?? DEFAULT_MAX_CUSTOM_TOKEN_LIMIT;
  const [customInput, setCustomInput] = useState<string>(() =>
    limiter.customMaxTokens ? String(limiter.customMaxTokens) : '120000'
  );
  const [dailyCapInput, setDailyCapInput] = useState<string>(() =>
    limiter.dailyMaxTokens ? String(limiter.dailyMaxTokens) : ''
  );

  const selectedMode: 'off' | TokenLimitPreset = limiter.enabled ? limiter.preset : 'off';
  const effectiveMax = resolveLimiterMaxTokens(limiter, presets);

  const handleSelectMode = (mode: 'off' | TokenLimitPreset) => {
    if (mode === 'off') {
      onChange({ ...limiter, enabled: false });
      return;
    }
    if (mode === 'custom') {
      const parsed = parseTokenShorthand(customInput) ?? limiter.customMaxTokens ?? 120_000;
      const clamped = Math.min(maxCustom, Math.max(1_000, parsed));
      setCustomInput(String(clamped));
      onChange({
        ...limiter,
        enabled: true,
        preset: 'custom',
        customMaxTokens: clamped,
      });
      return;
    }
    onChange({
      ...limiter,
      enabled: true,
      preset: mode,
    });
  };

  const inputStyle: React.CSSProperties = {
    backgroundColor: t.bgMain,
    border: `1px solid ${t.border}`,
    color: t.textPrimary,
  };

  return (
    <section
      className="rounded-xl p-4 space-y-3"
      style={{
        backgroundColor: t.bgChrome,
        border: `1px solid ${limiter.enabled ? `${t.yellow}55` : t.border}`,
      }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4" style={{ color: limiter.enabled ? t.yellow : t.textMuted }} />
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: t.textPrimary }}>
            Token / Usage Limiter
          </h3>
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-mono"
            style={{
              backgroundColor: limiter.enabled ? `${t.yellow}20` : t.bgElevated,
              color: limiter.enabled ? t.yellow : t.textMuted,
            }}
          >
            {limiter.enabled && effectiveMax
              ? `${limiter.preset.toUpperCase()} · ${formatTokensCompact(effectiveMax)} / ${
                  limiter.scope === 'per_run' ? 'run' : limiter.scope === 'daily' ? '24h' : '7d'
                }`
              : 'Optional · Off'}
          </span>
        </div>
        {limiter.enabled && (limiter.scope === 'daily' || limiter.scope === 'weekly') && effectiveMax && (
          <span className="text-[11px] font-mono" style={{ color: t.textSecondary }}>
            Window used: {formatTokensCompact(windowTokensUsed)} / {formatTokensCompact(effectiveMax)}
          </span>
        )}
      </div>

      {/* Off | Low | Medium | High | Custom selector */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
        {(['off', 'low', 'medium', 'high', 'custom'] as const).map((mode) => {
          const active = selectedMode === mode;
          const label =
            mode === 'off'
              ? 'Off'
              : mode === 'custom'
                ? 'Custom'
                : mode === 'low'
                  ? 'Low'
                  : mode === 'medium'
                    ? 'Medium'
                    : 'High';
          const sub =
            mode === 'off'
              ? 'No cap'
              : mode === 'custom'
                ? limiter.customMaxTokens
                  ? formatTokensCompact(limiter.customMaxTokens)
                  : '1K – 10M'
                : formatTokensCompact(presets[mode]);
          const accent = mode === 'off' ? t.textSecondary : t.yellow;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => handleSelectMode(mode)}
              className="px-2.5 py-2 rounded-lg text-left transition-colors"
              style={{
                backgroundColor: active ? (mode === 'off' ? t.bgElevated : `${t.yellow}1e`) : t.bgMain,
                border: `1px solid ${active ? (mode === 'off' ? t.border : `${t.yellow}77`) : t.borderSubtle}`,
              }}
            >
              <div
                className="text-xs font-semibold"
                style={{ color: active ? accent : t.textPrimary }}
              >
                {label}
              </div>
              <div className="text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                {sub}
              </div>
            </button>
          );
        })}
      </div>

      {limiter.enabled && (
        <div className="space-y-3 pt-1">
          {limiter.preset !== 'custom' && (
            <p className="text-[11.5px]" style={{ color: t.textSecondary }}>
              <strong>{limiter.preset.charAt(0).toUpperCase() + limiter.preset.slice(1)}</strong> (
              {presets[limiter.preset].toLocaleString()} tokens in+out): {PRESET_HINTS[limiter.preset]}.
            </p>
          )}

          <div className="flex flex-wrap items-end gap-3">
            {limiter.preset === 'custom' && (
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Custom token cap (supports K / M, e.g. 120K)</span>
                <input
                  type="text"
                  value={customInput}
                  onChange={(e) => {
                    setCustomInput(e.target.value);
                    const parsed = parseTokenShorthand(e.target.value);
                    if (parsed !== null && parsed >= 1_000 && parsed <= maxCustom) {
                      onChange({ ...limiter, customMaxTokens: parsed });
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseTokenShorthand(customInput);
                    const clamped = Math.min(maxCustom, Math.max(1_000, parsed ?? 120_000));
                    setCustomInput(String(clamped));
                    onChange({ ...limiter, customMaxTokens: clamped });
                  }}
                  placeholder="120K"
                  className="w-40 px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                  style={inputStyle}
                />
              </label>
            )}

            <div className="flex flex-col gap-1 text-[11px]" style={{ color: t.textSecondary }}>
              <span>Budget Window Scope</span>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'per_run', label: 'Per Run' },
                    { id: 'daily', label: 'Daily (24h)' },
                    { id: 'weekly', label: 'Weekly (7d)' },
                  ] as Array<{ id: TokenLimitScope; label: string }>
                ).map((opt) => {
                  const active = limiter.scope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChange({ ...limiter, scope: opt.id })}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium"
                      style={{
                        backgroundColor: active ? `${t.blue}22` : t.bgMain,
                        border: `1px solid ${active ? `${t.blue}66` : t.borderSubtle}`,
                        color: active ? t.blue : t.textSecondary,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {limiter.scope === 'per_run' && (
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Optional rolling 24h cap</span>
                <input
                  type="text"
                  value={dailyCapInput}
                  onChange={(e) => {
                    setDailyCapInput(e.target.value);
                    if (!e.target.value.trim()) {
                      onChange({ ...limiter, dailyMaxTokens: undefined });
                      return;
                    }
                    const parsed = parseTokenShorthand(e.target.value);
                    if (parsed !== null && parsed >= 1_000 && parsed <= maxCustom) {
                      onChange({ ...limiter, dailyMaxTokens: parsed });
                    }
                  }}
                  placeholder="e.g. 200K (optional)"
                  className="w-40 px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                  style={inputStyle}
                />
              </label>
            )}
          </div>

          <label
            className="flex items-start gap-2 text-xs cursor-pointer select-none"
            style={{ color: t.textPrimary }}
          >
            <input
              type="checkbox"
              checked={limiter.allowZeroTokenCleanup !== false}
              onChange={(e) => onChange({ ...limiter, allowZeroTokenCleanup: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              Still run zero-token cleanup &amp; delivery steps (
              <code className="font-mono text-[11px]">vault.write_note</code>,{' '}
              <code className="font-mono text-[11px]">session.stop</code>,{' '}
              <code className="font-mono text-[11px]">notify.discord</code>) when limit is reached
            </span>
          </label>

          <div
            className="rounded-lg px-3 py-2 flex items-start gap-2 text-[11px]"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
          >
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: t.blue }} />
            <span>
              Tracks combined input + output tokens across steps. Once the budget is crossed, no further
              LLM/agent turns or topic refreshes start, and the run finishes with an amber{' '}
              <strong style={{ color: t.yellow }}>Limit Reached</strong> status. In-flight turns may modestly
              overshoot until the current turn boundary completes.
            </span>
          </div>
        </div>
      )}

      {!limiter.enabled && (
        <div className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textMuted }}>
          <ShieldCheck className="w-3.5 h-3.5" style={{ color: t.textMuted }} />
          <span>Choose Low, Medium, High, or Custom to enforce an automatic token circuit breaker.</span>
        </div>
      )}
    </section>
  );
}
