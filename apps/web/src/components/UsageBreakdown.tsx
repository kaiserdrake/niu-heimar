import { getProviderColor, type ThemeTokens } from '../theme';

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

function Card({ title, children, t }: { title: string; children: React.ReactNode; t: ThemeTokens }) {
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
  return (
    <Card title={title} t={t}>
      {sorted.length === 0 ? (
        <div className="text-xs py-4 text-center" style={{ color: t.textMuted }}>No turns logged in this window yet.</div>
      ) : (
        <ol className="space-y-2">
          {sorted.map(r => {
            const tok = rowTokens(r);
            const c = color(r);
            return (
              <li key={r.key} title={`${r.detail && r.detail !== r.label ? `${r.detail} — ` : ''}${r.label}: ${tok.toLocaleString()} tokens (in ${r.inputTokens.toLocaleString()} / out ${r.outputTokens.toLocaleString()}), ${r.requests} turns`}>
                <div className="flex justify-between gap-2 text-xs font-mono">
                  <span className="truncate" style={{ color: t.textPrimary }}>{r.label}</span>
                  <span className="shrink-0" style={{ color: t.textSecondary }}>
                    {fmt(tok)} · {Math.round((tok / total) * 100)}%
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden mt-1" style={{ backgroundColor: t.bgMain }}>
                  <div className="h-full flex" style={{ width: `${(tok / max) * 100}%` }}>
                    <div style={{ width: `${(r.inputTokens / tok) * 100}%`, backgroundColor: c }} />
                    <div style={{ flex: 1, backgroundColor: `${c}66` }} />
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

/** Donut of each provider's share, largest slice first, with a ranked legend. */
export function ProviderDonut({ rows, t }: { rows: BreakdownRow[]; t: ThemeTokens }) {
  const sorted = sortBreakdown(rows.map(r => ({ ...r, label: PROVIDER_LABELS[r.key] ?? r.label })));
  const total = sorted.reduce((n, r) => n + rowTokens(r), 0);
  const R = 42, C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <Card title="Tokens by Provider" t={t}>
      {total === 0 ? (
        <div className="text-xs py-4 text-center" style={{ color: t.textMuted }}>No turns logged in this window yet.</div>
      ) : (
        <div className="flex items-center gap-4">
          <svg viewBox="0 0 100 100" className="w-32 h-32 shrink-0 -rotate-90" role="img" aria-label="Token share by provider">
            <circle cx="50" cy="50" r={R} fill="none" stroke={t.bgMain} strokeWidth="14" />
            {sorted.map(r => {
              const len = (rowTokens(r) / total) * C;
              const el = (
                <circle key={r.key} cx="50" cy="50" r={R} fill="none" strokeWidth="14"
                  stroke={sliceColor(r.key, t)} strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-offset}>
                  <title>{`${r.label}: ${rowTokens(r).toLocaleString()} tokens`}</title>
                </circle>
              );
              offset += len;
              return el;
            })}
          </svg>
          <ol className="flex-1 min-w-0 space-y-1.5">
            {sorted.map(r => (
              <li key={r.key} className="flex items-center gap-2 text-xs font-mono">
                <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: sliceColor(r.key, t) }} />
                <span className="truncate" style={{ color: t.textPrimary }}>{r.label}</span>
                <span className="ml-auto shrink-0" style={{ color: t.textSecondary }}>
                  {fmt(rowTokens(r))} · {Math.round((rowTokens(r) / total) * 100)}%
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}
