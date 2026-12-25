import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { getProviderColor, type ThemeTokens } from '../theme';
import { TooltipPopover, type TooltipAnchor } from './ModernTooltip';

export interface BreakdownRow {
  key: string;
  label: string;
  /** Extra name shown in the tooltip. */
  detail?: string;
  provider?: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export const rowTokens = (r: Pick<BreakdownRow, 'inputTokens' | 'outputTokens'>) => r.inputTokens + r.outputTokens;

/** Highest token use first; ties keep a stable alphabetical order. Zero-token rows are dropped. */
export function sortBreakdown<T extends BreakdownRow>(rows: readonly T[]): T[] {
  return rows.filter(r => rowTokens(r) > 0).sort((a, b) => rowTokens(b) - rowTokens(a) || a.label.localeCompare(b.label));
}

const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

function anchorFromRect(rect: DOMRect): TooltipAnchor {
  return { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom };
}

function anchorFromPointer(e: PointerEvent): TooltipAnchor {
  return { x: e.clientX, top: e.clientY - 10, bottom: e.clientY + 14 };
}

function TokenTooltipBody({
  row,
  color,
  total,
  t,
}: {
  row: BreakdownRow;
  color: string;
  total: number;
  t: ThemeTokens;
}) {
  const tok = rowTokens(row);
  const sharePct = total > 0 ? Math.round((tok / total) * 100) : 0;
  const inPct = tok > 0 ? Math.round((row.inputTokens / tok) * 100) : 0;
  const outPct = tok > 0 ? 100 - inPct : 0;
  const showDetail = Boolean(row.detail && row.detail !== row.label);

  return (
    <div className="space-y-1.5 font-mono">
      <div className="flex items-center gap-1.5">
        <span className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: color }} />
        <span className="font-semibold truncate" style={{ color: t.textPrimary }}>{row.label}</span>
        <span className="ml-auto pl-2 shrink-0" style={{ color: t.textSecondary }}>{sharePct}%</span>
      </div>
      {showDetail && (
        <div className="text-[10px] break-all" style={{ color: t.textMuted }}>{row.detail}</div>
      )}
      <div className="pt-1 space-y-0.5 text-[10.5px]" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
        <div className="flex justify-between gap-4">
          <span style={{ color: t.textMuted }}>Total</span>
          <span style={{ color: t.textPrimary }}>
            {tok.toLocaleString()} · {row.requests.toLocaleString()} {row.requests === 1 ? 'turn' : 'turns'}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="inline-flex items-center gap-1.5" style={{ color: t.textSecondary }}>
            <span className="inline-block w-2 h-2 rounded-sm" style={{ backgroundColor: color }} />
            In
          </span>
          <span style={{ color: t.textPrimary }}>
            {row.inputTokens.toLocaleString()} ({inPct}%)
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="inline-flex items-center gap-1.5" style={{ color: t.textSecondary }}>
            <span className="inline-block w-2 h-2 rounded-sm" style={{ backgroundColor: `${color}66` }} />
            Out
          </span>
          <span style={{ color: t.textPrimary }}>
            {row.outputTokens.toLocaleString()} ({outPct}%)
          </span>
        </div>
      </div>
    </div>
  );
}

interface ActiveTip {
  key: string;
  anchor: TooltipAnchor;
  pinnedByTouch?: boolean;
}

/** Shared hover / focus / touch tooltip state for breakdown cards. */
function useBreakdownTooltip() {
  const [active, setActive] = useState<ActiveTip | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const touchHandledRef = useRef(false);

  const dismiss = useCallback(() => {
    // A repeat tap fires no focus event, so clear the flag here or it would swallow the next keyboard focus.
    touchHandledRef.current = false;
    setActive(null);
  }, []);

  useEffect(() => {
    if (!active) return;
    const onOutsidePointerDown = (e: globalThis.PointerEvent) => {
      if (active.pinnedByTouch && containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setActive(null);
      }
    };
    const onScroll = () => setActive(null);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [active]);

  const onKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') setActive(null);
  }, []);

  const toggleTouch = useCallback((key: string, anchor: TooltipAnchor) => {
    touchHandledRef.current = true;
    setActive(prev => (prev?.key === key && prev.pinnedByTouch ? null : { key, anchor, pinnedByTouch: true }));
  }, []);

  const showFocus = useCallback((key: string, anchor: TooltipAnchor) => {
    if (touchHandledRef.current) {
      touchHandledRef.current = false;
      return;
    }
    setActive({ key, anchor });
  }, []);

  return { active, setActive, dismiss, containerRef, onKeyDown, toggleTouch, showFocus };
}

function Card({ title, children, t }: { title: string; children: ReactNode; t: ThemeTokens }) {
  return (
    <div className="rounded-xl p-4 space-y-3" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
      <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>{title}</div>
      {children}
    </div>
  );
}

/** Ranked horizontal bars: the filled part is input tokens, the lighter part output tokens. */
export function BarList({ title, rows, color, t }: {
  title: string; rows: BreakdownRow[]; color: (r: BreakdownRow) => string; t: ThemeTokens;
}) {
  const sorted = sortBreakdown(rows);
  const max = Math.max(1, ...sorted.map(rowTokens));
  const total = sorted.reduce((n, r) => n + rowTokens(r), 0);
  const tooltipId = useId();
  const { active, setActive, dismiss, containerRef, onKeyDown, toggleTouch, showFocus } = useBreakdownTooltip();
  const activeRow = active ? sorted.find(r => r.key === active.key) : undefined;

  return (
    <Card title={title} t={t}>
      <div ref={containerRef} className="space-y-3">
        {sorted.length === 0 ? (
          <div className="text-xs py-4 text-center" style={{ color: t.textMuted }}>No turns logged in this window yet.</div>
        ) : (
          <ol className="space-y-2">
            {sorted.map(r => {
              const tok = rowTokens(r);
              const c = color(r);
              const isActive = active?.key === r.key;
              return (
                <li
                  key={r.key}
                  tabIndex={0}
                  aria-label={`${r.label}: ${tok.toLocaleString()} tokens, input ${r.inputTokens.toLocaleString()}, output ${r.outputTokens.toLocaleString()}`}
                  aria-describedby={isActive ? tooltipId : undefined}
                  className="rounded-md px-1 -mx-1 py-0.5 transition-colors outline-none focus-visible:ring-1"
                  style={{
                    backgroundColor: isActive ? `${t.bgElevated}99` : undefined,
                    ['--tw-ring-color' as string]: c,
                  }}
                  onPointerEnter={e => {
                    if (e.pointerType === 'touch') return;
                    setActive({ key: r.key, anchor: anchorFromPointer(e) });
                  }}
                  onPointerMove={e => {
                    if (e.pointerType === 'touch') return;
                    setActive({ key: r.key, anchor: anchorFromPointer(e) });
                  }}
                  onPointerLeave={e => {
                    if (e.pointerType === 'touch') return;
                    dismiss();
                  }}
                  onPointerDown={e => {
                    if (e.pointerType !== 'touch') return;
                    toggleTouch(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()));
                  }}
                  onFocus={e => showFocus(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()))}
                  onBlur={dismiss}
                  onKeyDown={onKeyDown}
                >
                  <div className="flex justify-between gap-2 text-xs font-mono">
                    <span className="truncate" style={{ color: t.textPrimary }}>{r.label}</span>
                    <span className="shrink-0" style={{ color: t.textSecondary }}>
                      {fmt(tok)} · {Math.round((tok / total) * 100)}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden mt-1" style={{ backgroundColor: t.bgMain }}>
                    <div className="h-full flex" style={{ width: `${(tok / max) * 100}%`, minWidth: 4 }}>
                      {r.inputTokens > 0 && (
                        <div style={{ width: `${(r.inputTokens / tok) * 100}%`, backgroundColor: c }} />
                      )}
                      {r.outputTokens > 0 && (
                        <div style={{ flex: 1, minWidth: 2, backgroundColor: `${c}66` }} />
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div className="flex items-center gap-3 text-[10px] font-mono" style={{ color: t.textMuted }}>
          <span><span className="inline-block w-2 h-2 rounded-sm mr-1" style={{ backgroundColor: t.textSecondary }} />input</span>
          <span><span className="inline-block w-2 h-2 rounded-sm mr-1" style={{ backgroundColor: `${t.textSecondary}66` }} />output</span>
        </div>
      </div>
      {active && activeRow && (
        <TooltipPopover anchor={active.anchor} t={t} id={tooltipId}>
          <TokenTooltipBody row={activeRow} color={color(activeRow)} total={total} t={t} />
        </TooltipPopover>
      )}
    </Card>
  );
}

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  'gemini-neon/claude': 'Antigravity · Claude',
  'gemini-neon/gemini': 'Antigravity · Gemini',
  'gemini-neon/other': 'Antigravity · Other',
  'gemini-api': 'Gemini API',
  opencode: 'OpenCode',
  ollama: 'Ollama',
  'llm-gateway': 'LLM Gateway',
};

/** Keys that need their own colour so two slices never look alike. */
function sliceColor(key: string, t: ThemeTokens): string {
  if (key === 'gemini-neon/claude') return t.red;
  if (key === 'gemini-neon/gemini') return t.blue;
  if (key === 'gemini-neon/other' || key === 'llm-gateway') return t.textMuted;
  return getProviderColor(key, t);
}

/** Donut of each provider's share, largest slice first, with a ranked legend and per-provider In/Out bars. */
export function ProviderDonut({ rows, t }: { rows: BreakdownRow[]; t: ThemeTokens }) {
  const sorted = sortBreakdown(rows.map(r => ({ ...r, label: PROVIDER_LABELS[r.key] ?? r.label })));
  const total = sorted.reduce((n, r) => n + rowTokens(r), 0);
  const max = Math.max(1, ...sorted.map(rowTokens));
  const R = 42, C = 2 * Math.PI * R;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipId = useId();
  const { active, setActive, dismiss, containerRef, onKeyDown, toggleTouch, showFocus } = useBreakdownTooltip();
  const activeRow = active ? sorted.find(r => r.key === active.key) : undefined;

  const slices = sorted.reduce<Array<{ row: BreakdownRow; len: number; startOffset: number; color: string }>>(
    (acc, row) => {
      const startOffset = acc.length === 0 ? 0 : acc[acc.length - 1].startOffset + acc[acc.length - 1].len;
      const len = total > 0 ? (rowTokens(row) / total) * C : 0;
      acc.push({ row, len, startOffset, color: sliceColor(row.key, t) });
      return acc;
    },
    [],
  );

  const sliceMidpointAnchor = (startOffset: number, len: number): TooltipAnchor => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, top: 0, bottom: 0 };
    const rect = svg.getBoundingClientRect();
    const angle = -Math.PI / 2 + ((startOffset + len / 2) / C) * 2 * Math.PI;
    const x = rect.left + ((50 + R * Math.cos(angle)) / 100) * rect.width;
    const y = rect.top + ((50 + R * Math.sin(angle)) / 100) * rect.height;
    return { x, top: y - 8, bottom: y + 8 };
  };

  return (
    <Card title="Tokens by Provider" t={t}>
      {total === 0 ? (
        <div className="text-xs py-4 text-center" style={{ color: t.textMuted }}>No turns logged in this window yet.</div>
      ) : (
        <div ref={containerRef} className="space-y-4">
          <div className="flex items-center gap-4">
            <svg
              ref={svgRef}
              viewBox="0 0 100 100"
              className="w-32 h-32 shrink-0 -rotate-90"
              role="img"
              aria-label="Token share by provider"
            >
              <circle cx="50" cy="50" r={R} fill="none" stroke={t.bgMain} strokeWidth="14" />
              {slices.map(({ row: r, len, startOffset, color }) => {
                const isActive = active?.key === r.key;
                const dimmed = Boolean(active && !isActive);
                const tok = rowTokens(r);
                return (
                  <circle
                    key={r.key}
                    cx="50"
                    cy="50"
                    r={R}
                    fill="none"
                    strokeWidth={isActive ? 15.5 : 14}
                    stroke={color}
                    strokeDasharray={`${len} ${C - len}`}
                    strokeDashoffset={-startOffset}
                    tabIndex={0}
                    role="button"
                    aria-label={`${r.label}: ${tok.toLocaleString()} tokens (${Math.round((tok / total) * 100)}%), input ${r.inputTokens.toLocaleString()}, output ${r.outputTokens.toLocaleString()}`}
                    aria-describedby={isActive ? tooltipId : undefined}
                    className="cursor-pointer outline-none transition-opacity duration-150"
                    style={{ opacity: dimmed ? 0.4 : 1 }}
                    onPointerEnter={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerMove={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerLeave={e => {
                      if (e.pointerType === 'touch') return;
                      dismiss();
                    }}
                    onPointerDown={e => {
                      if (e.pointerType !== 'touch') return;
                      toggleTouch(r.key, sliceMidpointAnchor(startOffset, len));
                    }}
                    onFocus={() => showFocus(r.key, sliceMidpointAnchor(startOffset, len))}
                    onBlur={dismiss}
                    onKeyDown={onKeyDown}
                  />
                );
              })}
            </svg>
            <ol className="flex-1 min-w-0 space-y-1.5">
              {slices.map(({ row: r, color }) => {
                const isActive = active?.key === r.key;
                const tok = rowTokens(r);
                return (
                  <li
                    key={r.key}
                    tabIndex={0}
                    aria-label={`${r.label}: ${tok.toLocaleString()} tokens (${Math.round((tok / total) * 100)}%), input ${r.inputTokens.toLocaleString()}, output ${r.outputTokens.toLocaleString()}`}
                    aria-describedby={isActive ? tooltipId : undefined}
                    className="flex items-center gap-2 text-xs font-mono rounded-md px-1 -mx-1 py-0.5 transition-colors outline-none focus-visible:ring-1"
                    style={{
                      backgroundColor: isActive ? `${t.bgElevated}99` : undefined,
                      ['--tw-ring-color' as string]: color,
                    }}
                    onPointerEnter={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerMove={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerLeave={e => {
                      if (e.pointerType === 'touch') return;
                      dismiss();
                    }}
                    onPointerDown={e => {
                      if (e.pointerType !== 'touch') return;
                      toggleTouch(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()));
                    }}
                    onFocus={e => showFocus(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()))}
                    onBlur={dismiss}
                    onKeyDown={onKeyDown}
                  >
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                    <span className="truncate" style={{ color: t.textPrimary }}>{r.label}</span>
                    <span className="ml-auto shrink-0" style={{ color: t.textSecondary }}>
                      {fmt(tok)} · {Math.round((tok / total) * 100)}%
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="pt-3 space-y-2" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <div className="flex items-center justify-between gap-2 text-[10px] font-mono" style={{ color: t.textMuted }}>
              <span className="uppercase tracking-wider font-sans font-semibold">Input / Output</span>
              <div className="flex items-center gap-3">
                <span>
                  <span className="inline-block w-2 h-2 rounded-sm mr-1" style={{ backgroundColor: t.textSecondary }} />
                  input
                </span>
                <span>
                  <span className="inline-block w-2 h-2 rounded-sm mr-1" style={{ backgroundColor: `${t.textSecondary}66` }} />
                  output
                </span>
              </div>
            </div>

            <ol className="space-y-2">
              {slices.map(({ row: r, color }) => {
                const tok = rowTokens(r);
                const isActive = active?.key === r.key;
                return (
                  <li
                    key={r.key}
                    tabIndex={0}
                    aria-label={`${r.label}: input ${r.inputTokens.toLocaleString()} tokens, output ${r.outputTokens.toLocaleString()} tokens`}
                    aria-describedby={isActive ? tooltipId : undefined}
                    className="rounded-md px-1 -mx-1 py-0.5 transition-colors outline-none focus-visible:ring-1"
                    style={{
                      backgroundColor: isActive ? `${t.bgElevated}99` : undefined,
                      ['--tw-ring-color' as string]: color,
                    }}
                    onPointerEnter={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerMove={e => {
                      if (e.pointerType === 'touch') return;
                      setActive({ key: r.key, anchor: anchorFromPointer(e) });
                    }}
                    onPointerLeave={e => {
                      if (e.pointerType === 'touch') return;
                      dismiss();
                    }}
                    onPointerDown={e => {
                      if (e.pointerType !== 'touch') return;
                      toggleTouch(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()));
                    }}
                    onFocus={e => showFocus(r.key, anchorFromRect(e.currentTarget.getBoundingClientRect()))}
                    onBlur={dismiss}
                    onKeyDown={onKeyDown}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                        <span className="truncate" style={{ color: t.textPrimary }}>{r.label}</span>
                      </span>
                      <span className="shrink-0 flex items-center gap-2.5" style={{ color: t.textMuted }}>
                        <span>in {fmt(r.inputTokens)}</span>
                        <span>out {fmt(r.outputTokens)}</span>
                      </span>
                    </div>
                    <div className="h-2 rounded-full overflow-hidden mt-1" style={{ backgroundColor: t.bgMain }}>
                      <div className="h-full flex" style={{ width: `${(tok / max) * 100}%`, minWidth: 4 }}>
                        {r.inputTokens > 0 && (
                          <div style={{ width: `${(r.inputTokens / tok) * 100}%`, backgroundColor: color }} />
                        )}
                        {r.outputTokens > 0 && (
                          <div style={{ flex: 1, minWidth: 2, backgroundColor: `${color}66` }} />
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}
      {active && activeRow && (
        <TooltipPopover anchor={active.anchor} t={t} id={tooltipId}>
          <TokenTooltipBody row={activeRow} color={sliceColor(activeRow.key, t)} total={total} t={t} />
        </TooltipPopover>
      )}
    </Card>
  );
}
