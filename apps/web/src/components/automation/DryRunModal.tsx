import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, Gauge, Loader2, Play, X } from 'lucide-react';
import { errorMessage, hubFetch } from '../../api';
import { Modal } from '../Modal';
import { getAccentTextColor, type ThemeTokens } from '../../theme';
import type { DryRunResult } from '../../types';
import { formatTokensCompact, getBudgetBarColor } from './helpers';

export interface DryRunModalProps {
  automationId: string;
  automationName: string;
  onClose: () => void;
  onRunNow?: () => void;
  t: ThemeTokens;
}

export function DryRunModal({
  automationId,
  automationName,
  onClose,
  onRunNow,
  t,
}: DryRunModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DryRunResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    hubFetch<DryRunResult & { dryRun?: boolean; preview?: DryRunResult }>(
      `/api/automations/${encodeURIComponent(automationId)}/run`,
      {
        method: 'POST',
        body: JSON.stringify({ dryRun: true }),
      }
    )
      .then((res) => {
        if (!cancelled) {
          setResult(res.preview ?? res);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [automationId]);

  const totalProjected = (result?.priorWindowTokens ?? 0) + (result?.estimatedTokens ?? 0);
  const budgetPct =
    result?.tokenLimitMax && result.tokenLimitMax > 0
      ? Math.min(100, Math.round((totalProjected / result.tokenLimitMax) * 100))
      : 0;
  const budgetColor = result?.tokenLimitMax
    ? getBudgetBarColor(totalProjected, result.tokenLimitMax, Boolean(result.wouldExceedLimit), t)
    : t.blue;

  return (
    <Modal onClose={onClose} ariaLabel="Dry Run Preview">
      <div
        className="w-full max-w-2xl max-h-[85vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Eye className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate" style={{ color: t.textPrimary }}>
                Dry Run Preview — {automationName}
              </div>
              <div className="text-[11px]" style={{ color: t.textMuted }}>
                No LLMs invoked, no Vault notes written, and no sessions modified.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg niu-hover-surface"
            style={{ color: t.textSecondary }}
            aria-label="Close dry run preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12" style={{ color: t.textSecondary }}>
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: t.blue }} />
              <span>Resolving targets, templates, and token budget…</span>
            </div>
          ) : error ? (
            <div
              className="rounded-xl p-4 flex items-start gap-2"
              style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="whitespace-pre-wrap">{error}</div>
            </div>
          ) : result ? (
            <>
              {/* Token Budget Preview */}
              <div
                className="rounded-xl p-3 space-y-2"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 font-semibold" style={{ color: t.textPrimary }}>
                    <Gauge className="w-3.5 h-3.5" style={{ color: budgetColor }} />
                    <span>Estimated Token Budget</span>
                  </div>
                  <div className="font-mono text-[11px]" style={{ color: budgetColor }}>
                    ~{formatTokensCompact(result.estimatedTokens)} est.
                    {result.priorWindowTokens > 0
                      ? ` (+ ${formatTokensCompact(result.priorWindowTokens)} prior window)`
                      : ''}
                    {result.tokenLimitMax ? ` / ${formatTokensCompact(result.tokenLimitMax)} cap` : ' (no cap)'}
                  </div>
                </div>
                {result.tokenLimitMax && (
                  <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: t.bgElevated }}>
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${budgetPct}%`, backgroundColor: budgetColor }}
                    />
                  </div>
                )}
                {result.wouldExceedLimit && (
                  <div className="flex items-center gap-1.5 text-[11px]" style={{ color: t.yellow }}>
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Projected usage may cross the configured token limit during execution.</span>
                  </div>
                )}
              </div>

              {/* Global Warnings */}
              {result.warnings && result.warnings.length > 0 && (
                <div
                  className="rounded-xl p-3 space-y-1"
                  style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}55`, color: t.yellow }}
                >
                  <div className="font-semibold text-[11px] uppercase tracking-wide">Warnings</div>
                  {result.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5 text-[11.5px]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Step Previews */}
              <div className="space-y-2">
                {(result.steps || []).map((st, idx) => (
                  <div
                    key={`${st.stepId}-${idx}`}
                    className="rounded-xl p-3 space-y-2"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-5 h-5 rounded text-[10px] font-mono font-bold flex items-center justify-center"
                          style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                        >
                          {idx + 1}
                        </span>
                        <span className="font-mono font-semibold" style={{ color: t.textPrimary }}>
                          {st.stepId}
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                          style={{ backgroundColor: t.bgElevated, color: t.cyan }}
                        >
                          {st.type}
                        </span>
                      </div>
                      <span className="font-mono text-[10.5px]" style={{ color: t.textMuted }}>
                        ~{formatTokensCompact(st.estimatedTokens)} tokens
                      </span>
                    </div>

                    <div className="text-[11px]" style={{ color: t.textSecondary }}>
                      <strong>Target:</strong> <span className="font-mono">{st.target || '—'}</span>
                    </div>

                    {st.preview && Object.keys(st.preview).length > 0 && (
                      <pre
                        className="text-[10.5px] font-mono p-2 rounded-lg overflow-x-auto max-h-40 whitespace-pre-wrap"
                        style={{ backgroundColor: t.bgChrome, color: t.textSecondary }}
                      >
                        {JSON.stringify(st.preview, null, 2)}
                      </pre>
                    )}

                    {st.warnings && st.warnings.length > 0 && (
                      <div className="space-y-1">
                        {st.warnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1.5 text-[11px]" style={{ color: t.red }}>
                            <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>

        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderTop: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-1.5 text-[11px]" style={{ color: t.green }}>
            {!loading && !error && result && (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Dry run validated {result.steps?.length ?? 0} step(s)</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium niu-hover-surface"
              style={{ border: `1px solid ${t.border}`, color: t.textSecondary }}
            >
              Close
            </button>
            {onRunNow && !loading && !error && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRunNow();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run Now</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
