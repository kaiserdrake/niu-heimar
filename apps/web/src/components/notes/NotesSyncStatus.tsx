import { useState } from 'react';
import type { ThemeTokens } from '../../theme';
import { syncDetail, syncSummary, type SyncEntry } from '../../lib/notesViewModel';

/**
 * Slim status bar pinned under the Notes list: one line, always visible. It covers only the selected
 * domains (the tree never fetches the others). Per-domain detail is the tooltip, and a click
 * (or Enter/Space) expands it inline so it works without a pointer.
 */
export function NotesSyncStatus({ entries, t }: { entries: SyncEntry[]; t: ThemeTokens }) {
  const [open, setOpen] = useState(false);
  const { text, tone } = syncSummary(entries);
  const lines = syncDetail(entries);
  const color = tone === 'ok' ? t.green : tone === 'warn' ? t.yellow : t.textMuted;
  return (
    <div className="shrink-0 border-t text-[10px] font-mono" style={{ borderColor: t.borderSubtle, color: t.textSecondary }}>
      {open && (
        <ul className="px-2 pt-1 space-y-0.5" aria-label="LiveSync per domain">
          {lines.map((l) => <li key={l} className="break-all">{l}</li>)}
        </ul>
      )}
      <div className="flex items-stretch">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${text}. ${lines.join('. ')}`}
          title={lines.join('\n')}
          onClick={() => setOpen((v) => !v)}
          className="flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 text-left niu-hover-surface"
        >
          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: color }} aria-hidden />
          <span className="truncate">{text}</span>
        </button>
      </div>
    </div>
  );
}
