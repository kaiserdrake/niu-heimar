import { ChevronDown, ChevronUp, X } from 'lucide-react';
import type { RefObject } from 'react';
import { NOTE_SEARCH_LIMIT, noteHighlightCss } from '../../lib/noteSearch';
import { isLightTheme, type ThemeTokens } from '../../theme';

interface NoteSearchBarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  matchIndex: number;
  matchCount: number;
  limit?: number;
  t: ThemeTokens;
  onQueryChange: (query: string) => void;
  onConfirm: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function NoteSearchBar({
  inputRef,
  query,
  matchIndex,
  matchCount,
  limit = NOTE_SEARCH_LIMIT,
  t,
  onQueryChange,
  onConfirm,
  onPrev,
  onNext,
  onClose,
}: NoteSearchBarProps) {
  const light = isLightTheme(t);
  const hasMatches = matchCount > 0;
  const countLabel = !query
    ? ''
    : !hasMatches
      ? '0/0'
      : `${matchIndex + 1}/${matchCount}${matchCount >= limit ? '+' : ''}`;
  const buttonClass =
    'p-1.5 sm:p-1 rounded niu-hover-surface cursor-pointer disabled:opacity-35 disabled:cursor-default touch-manipulation';

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="absolute top-2 right-3 z-20 w-72 sm:w-80 max-w-[calc(100%-1.5rem)]"
    >
      <style>{noteHighlightCss(light)}</style>
      <div
        role="search"
        aria-label="Find in note"
        className="flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-mono shadow-lg"
        style={{
          backgroundColor: t.bgChrome,
          color: t.textPrimary,
          border: `1px solid ${t.border}`,
        }}
      >
        <span aria-hidden="true" className="select-none shrink-0 font-semibold" style={{ color: t.textMuted }}>
          /
        </span>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              onConfirm();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder="Find in note…"
          aria-label="Find in note"
          spellCheck={false}
          autoComplete="off"
          className="flex-1 min-w-0 bg-transparent outline-none px-0.5"
          style={{ color: t.textPrimary }}
        />
        {countLabel && (
          <span
            aria-live="polite"
            className="shrink-0 min-w-10 text-right tabular-nums text-[11px]"
            style={{ color: hasMatches ? t.textMuted : t.red }}
          >
            {countLabel}
          </span>
        )}
        <button
          type="button"
          disabled={!hasMatches}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onPrev}
          title="Previous match (N)"
          aria-label="Previous match"
          className={buttonClass}
          style={{ color: t.textSecondary }}
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!hasMatches}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onNext}
          title="Next match (n)"
          aria-label="Next match"
          className={buttonClass}
          style={{ color: t.textSecondary }}
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close search"
          className={buttonClass}
          style={{ color: t.textSecondary }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
