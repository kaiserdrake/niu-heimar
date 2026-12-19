import { ChevronDown, ChevronUp, X } from 'lucide-react';
import type { RefObject } from 'react';

export interface TerminalSearchResults {
  index: number;
  count: number;
}

interface Props {
  inputRef: RefObject<HTMLInputElement>;
  /** Placeholder and accessible name of the field. */
  label?: string;
  direction?: 'bottom-up' | 'top-down';
  query: string;
  results: TerminalSearchResults;
  caseSensitive: boolean;
  /** The app is on the alternate screen, so only what is visible can be searched. */
  screenOnly: boolean;
  /** Most matches the search addon highlights and counts. */
  limit: number;
  background: string;
  foreground: string;
  onQueryChange: (query: string) => void;
  onToggleCase: () => void;
  onOlder: () => void;
  onNewer: () => void;
  onClose: () => void;
}

export function TerminalSearchBar({
  inputRef,
  label = 'Find in terminal',
  direction = 'bottom-up',
  query,
  results,
  caseSensitive,
  screenOnly,
  limit,
  background,
  foreground,
  onQueryChange,
  onToggleCase,
  onOlder,
  onNewer,
  onClose,
}: Props) {
  const topDown = direction === 'top-down';
  const status = !query
    ? ''
    : results.count === 0
      ? 'No results'
      : `${results.index >= 0 ? results.index + 1 : '–'}/${results.count}${results.count >= limit ? '+' : ''}`;
  const button = 'p-1 rounded niu-hover-surface cursor-pointer';

  return (
    <div
      // Keep clicks from reaching the pane, which would hand focus back to the terminal.
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="absolute top-1 right-3 z-20 w-[30rem] max-w-[calc(100%-1.5rem)]"
    >
      {/* The "xterm" class marks this as part of the terminal, so app-level Esc handling leaves it alone. */}
      <div className="xterm">
        <div
          role="search"
          onKeyDown={(e) => {
            const altSlash = e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'Slash';
            if (e.key !== 'Escape' && (topDown || !altSlash)) return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }}
          className="flex flex-col gap-0.5 rounded-md px-1.5 py-1 text-[11px] font-mono shadow-lg cursor-default"
          style={{ backgroundColor: background, color: foreground, border: '1px solid rgba(127, 132, 142, 0.5)' }}
        >
          <div className="flex items-center gap-1">
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (topDown ? !e.shiftKey : e.shiftKey) onNewer();
                else onOlder();
              }}
              placeholder={label}
              aria-label={label}
              spellCheck={false}
              className="flex-1 min-w-0 bg-transparent outline-none px-1"
            />
            <span aria-live="polite" className="shrink-0 min-w-14 text-right opacity-70">
              {status}
            </span>
            <button
              type="button"
              onClick={onToggleCase}
              aria-pressed={caseSensitive}
              title="Match case"
              className={button}
              style={{ opacity: caseSensitive ? 1 : 0.45 }}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={onOlder}
              title={topDown ? 'Previous match (Shift+Enter)' : 'Older match (Enter)'}
              aria-label={topDown ? 'Previous match' : 'Older match'}
              className={button}
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onNewer}
              title={topDown ? 'Next match (Enter)' : 'Newer match (Shift+Enter)'}
              aria-label={topDown ? 'Next match' : 'Newer match'}
              className={button}
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close search" className={button}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {screenOnly && <div className="px-1 opacity-70">Full-screen app: searching the visible screen only</div>}
        </div>
      </div>
    </div>
  );
}
