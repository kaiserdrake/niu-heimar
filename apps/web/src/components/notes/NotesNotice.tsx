import { AlertTriangle } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import { noticeText, type RecoveryCounts } from '../../lib/notesViewModel';

/**
 * The one amber line (text stays textPrimary: yellow text measured 3.2:1 on One Light) about sync trouble. It sits below the tree (never above the first note) and
 * opens the Trash section; it does not list files.
 */
export function NotesNotice({ counts, expanded, onOpen, t }: {
  counts: RecoveryCounts;
  expanded: boolean;
  onOpen: () => void;
  t: ThemeTokens;
}) {
  const text = noticeText(counts);
  // The wrapper stays mounted so a notice that appears later is announced by the live region.
  return (
    <div role="status" aria-live="polite">
    {text && <button
      type="button"
      onClick={onOpen}
      aria-expanded={expanded}
      aria-label={`${text}. Show Trash`}
      className="mx-2 mt-1 mb-1 flex items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] font-mono w-[calc(100%-1rem)]"
      style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}88`, color: t.textPrimary }}
    >
      <AlertTriangle className="w-3 h-3 shrink-0" style={{ color: t.yellow }} aria-hidden />
      <span className="break-words min-w-0">{text}</span>
    </button>}
    </div>
  );
}
