import { copyTextToClipboard } from '../lib/clipboard';
import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type { ThemePalette } from '../theme';

/** Alias kept for existing imports; the palette lives in ../theme. */
export type HealthcheckThemeTokens = ThemePalette;

export interface HealthcheckAction {
  action: string;
  status: 'fixed' | 'failed' | string;
  detail: string;
}

export interface HealthcheckCheck {
  category: string;
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface HealthcheckManualStep {
  priority: 'high' | 'medium' | 'low' | 'info' | string;
  title: string;
  reason: string;
  commands: string[];
}

export interface HealthcheckOnboardingItem {
  area: string;
  status: 'configured' | 'review' | 'needs_setup' | string;
  summary: string;
  guide: string;
  missingLocalProjects?: Array<{ id: string; name: string; domain: string; path: string }>;
  authHints?: Array<{ id: string; installed: boolean; authOk: boolean | null; hint: string }>;
}

export interface HealthcheckReport {
  ok: boolean;
  status: 'healthy' | 'degraded' | 'unhealthy' | string;
  mode?: 'check-only' | 'auto-fix' | string;
  checkedAt?: string;
  summary?: { ok: number; warn: number; fail: number };
  actionsTaken?: HealthcheckAction[];
  checks?: HealthcheckCheck[];
  manualSteps?: HealthcheckManualStep[];
  onboarding?: {
    isFirstTimeSetup: boolean;
    items: HealthcheckOnboardingItem[];
  };
  error?: string;
}

// One box for the checkbox and both buttons, so their height and type match.
const CONTROL =
  'h-7 px-3 rounded-lg text-xs font-mono font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50';

interface HealthcheckPanelProps {
  active: boolean;
  report: HealthcheckReport | null;
  busy: 'check' | 'fix' | null;
  error: string | null;
  includeOptional: boolean;
  setIncludeOptional: (value: boolean) => void;
  onRunCheck: () => Promise<void> | void;
  onRunFix: (opts: { installDeps: boolean; includeOptional: boolean }) => Promise<void> | void;
  t: HealthcheckThemeTokens;
}

export function HealthcheckPanel({
  active,
  report,
  busy,
  error,
  includeOptional,
  setIncludeOptional,
  onRunCheck,
  onRunFix,
  t,
}: HealthcheckPanelProps) {
  useEffect(() => {
    if (active && !report && !busy && !error) void onRunCheck();
  }, [active, report, busy, error, onRunCheck]);

  const [checksFilter, setChecksFilter] = useState<'all' | 'issues'>('all');
  const [showChecks, setShowChecks] = useState(true);
  const [showOnboarding, setShowOnboarding] = useState<boolean | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const statusColor = (status?: string) => {
    if (status === 'healthy' || status === 'ok' || status === 'fixed' || status === 'configured') return t.green;
    if (status === 'degraded' || status === 'warn' || status === 'medium' || status === 'review' || status === 'needs_setup') {
      return t.yellow;
    }
    if (status === 'unhealthy' || status === 'fail' || status === 'failed' || status === 'high') return t.red;
    return t.cyan;
  };

  const handleCopy = async (cmd: string) => {
    if (!(await copyTextToClipboard(cmd))) return;
    setCopiedCmd(cmd);
    window.setTimeout(() => {
      setCopiedCmd((cur) => (cur === cmd ? null : cur));
    }, 1600);
  };

  const checks = report?.checks || [];
  const issueChecks = checks.filter((c) => c.status !== 'ok');
  const visibleChecks = checksFilter === 'issues' ? issueChecks : checks;
  const actionsTaken = report?.actionsTaken || [];
  const manualSteps = report?.manualSteps || [];
  const onboardingItems = report?.onboarding?.items || [];
  const onboardingExpanded =
    showOnboarding !== null ? showOnboarding : Boolean(report?.onboarding?.isFirstTimeSetup);

  const overallColor = statusColor(report?.status);

  return (
    <div hidden={!active} className="space-y-3 max-w-3xl">
      <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Health Check</h2>
      {/* Header & Controls */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: t.textMuted }}>
            <Activity className="w-3.5 h-3.5" style={{ color: overallColor }} />
            System Doctor (niu-healthcheck)
          </div>
          <div className="text-[11px]" style={{ color: t.textSecondary }}>
            Verifies services, configs, storage, and dependencies. Auto-fixes safe issues.
          </div>
        </div>
        <div className="ml-auto flex items-center justify-end gap-2 flex-wrap">
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => onRunCheck()}
            className={CONTROL}
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.cyan }}
          >
            <RefreshCw className={`w-3 h-3 ${busy === 'check' ? 'animate-spin' : ''}`} />
            {busy === 'check' ? 'Checking...' : 'Run Check'}
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => onRunFix({ installDeps: true, includeOptional })}
            className={CONTROL}
            style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
          >
            {busy === 'fix' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wrench className="w-3 h-3" />}
            {busy === 'fix' ? 'Fixing...' : 'Auto-Fix Safe Issues'}
          </button>
          <label
            className={`${CONTROL} cursor-pointer select-none`}
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textSecondary }}
            title="Auto-Fix then also installs missing tmux, Claude Code, Codex, OpenCode, gh and glab"
          >
            <input
              type="checkbox"
              checked={includeOptional}
              onChange={(e) => setIncludeOptional(e.target.checked)}
              disabled={Boolean(busy)}
              className="accent-current"
            />
            Also install optional tools
          </label>
        </div>
      </div>

      {/* Transport / Script Error */}
      {(error || report?.error) && (
        <div
          className="rounded-xl p-3 font-mono text-xs flex items-start gap-2"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}66`, color: t.red }}
        >
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="min-w-0 break-words">{error || report?.error}</div>
        </div>
      )}

      {/* Summary Banner */}
      {!report && !error ? (
        <div
          className="rounded-xl p-4 font-mono text-xs flex items-center gap-2"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textSecondary }}
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
          <span>{busy ? 'Running niu-healthcheck diagnostics...' : 'No healthcheck report loaded yet.'}</span>
        </div>
      ) : report ? (
        <div className="space-y-3">
          <div
            className="rounded-xl p-3.5 flex items-center justify-between gap-3 flex-wrap font-mono text-xs"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${overallColor}55` }}
          >
            <div className="flex items-center gap-2.5 flex-wrap">
              {report.status === 'healthy' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: t.green }} />
              ) : report.status === 'degraded' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0" style={{ color: t.red }} />
              )}
              <span
                className="px-2 py-0.5 rounded font-semibold uppercase text-[11px]"
                style={{ backgroundColor: `${overallColor}22`, color: overallColor }}
              >
                {report.status}
              </span>
              {report.mode && (
                <span className="text-[11px]" style={{ color: t.textSecondary }}>
                  mode: {report.mode}
                </span>
              )}
              {report.summary && (
                <span className="text-[11px] flex items-center gap-2">
                  <span style={{ color: t.green }}>{report.summary.ok} ok</span>
                  <span style={{ color: report.summary.warn > 0 ? t.yellow : t.textMuted }}>
                    {report.summary.warn} warn
                  </span>
                  <span style={{ color: report.summary.fail > 0 ? t.red : t.textMuted }}>
                    {report.summary.fail} fail
                  </span>
                </span>
              )}
            </div>
            {report.checkedAt && (
              <span className="text-[10.5px]" style={{ color: t.textMuted }}>
                Checked {new Date(report.checkedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {/* Auto-Fixes Applied */}
          {actionsTaken.length > 0 && (
            <div
              className="rounded-xl p-3 space-y-1.5 font-mono text-xs"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.cyan }}>
                Auto-Fixes Applied ({actionsTaken.length})
              </div>
              {actionsTaken.map((a, idx) => {
                const c = statusColor(a.status);
                return (
                  <div
                    key={`${a.action}-${idx}`}
                    className="rounded-lg px-2.5 py-1.5 flex items-start gap-2"
                    style={{ backgroundColor: t.bgMain }}
                  >
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded uppercase font-semibold shrink-0"
                      style={{ backgroundColor: `${c}22`, color: c }}
                    >
                      {a.status}
                    </span>
                    <div className="min-w-0">
                      <span className="font-semibold" style={{ color: t.textPrimary }}>{a.action}: </span>
                      <span style={{ color: t.textSecondary }}>{a.detail}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Action Required (Manual Steps) */}
          {manualSteps.length > 0 && (
            <div
              className="rounded-xl p-3 space-y-2 font-mono text-xs"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.yellow }}>
                Action Required ({manualSteps.length})
              </div>
              <div className="space-y-2">
                {manualSteps.map((step, idx) => {
                  const pColor = statusColor(step.priority);
                  return (
                    <div
                      key={`${step.title}-${idx}`}
                      className="rounded-lg p-2.5 space-y-1.5"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded uppercase font-semibold"
                          style={{ backgroundColor: `${pColor}22`, color: pColor }}
                        >
                          {step.priority}
                        </span>
                        <span className="font-semibold" style={{ color: t.textPrimary }}>{step.title}</span>
                      </div>
                      <div className="text-[11px]" style={{ color: t.textSecondary }}>{step.reason}</div>
                      {step.commands.length > 0 && (
                        <div className="space-y-1 pt-0.5">
                          {step.commands.map((cmd, cIdx) => (
                            <div
                              key={cIdx}
                              className="rounded px-2 py-1 flex items-center justify-between gap-2 text-[11px]"
                              style={{ backgroundColor: t.bgPty, color: t.cyan }}
                            >
                              <span className="truncate">{cmd}</span>
                              <button
                                type="button"
                                onClick={() => handleCopy(cmd)}
                                className="shrink-0 p-1 rounded niu-hover-surface"
                                style={{ color: copiedCmd === cmd ? t.green : t.textMuted }}
                                title="Copy command"
                                aria-label={`Copy command: ${cmd}`}
                              >
                                {copiedCmd === cmd ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* System Checks */}
          {checks.length > 0 && (
            <div
              className="rounded-xl overflow-hidden font-mono text-xs"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div
                className="px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                style={{ borderBottom: showChecks ? `1px solid ${t.borderSubtle}` : 'none' }}
              >
                <button
                  type="button"
                  onClick={() => setShowChecks((v) => !v)}
                  aria-expanded={showChecks}
                  className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: t.textSecondary }}
                >
                  {showChecks ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  System Checks ({checks.length})
                </button>
                {showChecks && (
                  <div className="flex items-center gap-1 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setChecksFilter('all')}
                      aria-pressed={checksFilter === 'all'}
                      className="px-2 py-0.5 rounded"
                      style={{
                        backgroundColor: checksFilter === 'all' ? t.bgElevated : 'transparent',
                        color: checksFilter === 'all' ? t.textPrimary : t.textMuted,
                      }}
                    >
                      All ({checks.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setChecksFilter('issues')}
                      aria-pressed={checksFilter === 'issues'}
                      className="px-2 py-0.5 rounded"
                      style={{
                        backgroundColor: checksFilter === 'issues' ? t.bgElevated : 'transparent',
                        color: checksFilter === 'issues' ? (issueChecks.length > 0 ? t.yellow : t.green) : t.textMuted,
                      }}
                    >
                      Issues ({issueChecks.length})
                    </button>
                  </div>
                )}
              </div>

              {showChecks && (
                <div className="divide-y max-h-72 overflow-y-auto" style={{ borderColor: t.borderSubtle }}>
                  {visibleChecks.length === 0 ? (
                    <div className="px-3 py-3 text-[11px]" style={{ color: t.green }}>
                      All checks passed with no warnings or failures.
                    </div>
                  ) : (
                    visibleChecks.map((c, idx) => {
                      const col = statusColor(c.status);
                      return (
                        <div
                          key={`${c.category}-${c.name}-${idx}`}
                          className="px-3 py-1.5 flex items-center justify-between gap-3 text-[11px]"
                          style={{ borderColor: t.borderSubtle }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-11 text-center text-[10px] px-1 py-0.5 rounded uppercase font-semibold shrink-0"
                              style={{ backgroundColor: `${col}20`, color: col }}
                            >
                              {c.status}
                            </span>
                            <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                              {c.category}
                            </span>
                            <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
                              {c.name}
                            </span>
                          </div>
                          <span className="truncate text-right" style={{ color: t.textSecondary }} title={c.detail}>
                            {c.detail}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* Onboarding Settings Guide */}
          {onboardingItems.length > 0 && (
            <div
              className="rounded-xl overflow-hidden font-mono text-xs"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <button
                type="button"
                onClick={() => setShowOnboarding(!onboardingExpanded)}
                aria-expanded={onboardingExpanded}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left niu-hover-surface"
                style={{ borderBottom: onboardingExpanded ? `1px solid ${t.borderSubtle}` : 'none' }}
              >
                <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.purple }}>
                  {onboardingExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  Onboarding Settings Guide ({onboardingItems.length})
                </span>
                {report.onboarding?.isFirstTimeSetup && (
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded"
                    style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
                  >
                    First-time setup detected
                  </span>
                )}
              </button>
              {onboardingExpanded && (
                <div className="p-3 space-y-2">
                  {onboardingItems.map((item, idx) => {
                    const col = statusColor(item.status);
                    return (
                      <div
                        key={`${item.area}-${idx}`}
                        className="rounded-lg p-2.5 space-y-1"
                        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold" style={{ color: t.textPrimary }}>{item.area}</span>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded uppercase"
                            style={{ backgroundColor: `${col}20`, color: col }}
                          >
                            {item.status.replace('_', ' ')}
                          </span>
                        </div>
                        <div className="text-[11px]" style={{ color: t.textSecondary }}>{item.summary}</div>
                        <div className="text-[10.5px]" style={{ color: t.textMuted }}>{item.guide}</div>
                        {item.missingLocalProjects && item.missingLocalProjects.length > 0 && (
                          <div className="pt-1 space-y-0.5 text-[10.5px]" style={{ color: t.yellow }}>
                            {item.missingLocalProjects.map((p) => (
                              <div key={p.id}>
                                Missing [{p.domain}] {p.name}: {p.path}
                              </div>
                            ))}
                          </div>
                        )}
                        {item.authHints && item.authHints.length > 0 && (
                          <div className="pt-1 space-y-0.5 text-[10.5px]" style={{ color: t.cyan }}>
                            {item.authHints.map((ah) => (
                              <div key={ah.id}>
                                <span style={{ color: ah.authOk === true ? t.green : ah.authOk === false ? t.yellow : t.textSecondary }}>
                                  [{ah.id}: {ah.authOk === true ? 'ok' : ah.authOk === false ? 'login needed' : 'check'}]
                                </span>{' '}
                                {ah.hint}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
