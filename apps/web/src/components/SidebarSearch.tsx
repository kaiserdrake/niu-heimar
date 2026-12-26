import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';

export function useSidebarToolbar(setViewOpen: (open: boolean) => void, viewTriggerRef: React.RefObject<HTMLButtonElement | null>) {
  const searchRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  // The toolbar collapses the View button to an icon when the panel is narrow.
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 300));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // `/` focuses search and Alt+A opens View, but only while this tree is on screen and no editor owns the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || !rootRef.current?.getClientRects().length) return;
      const el = e.target instanceof Element ? e.target : null;
      if (document.querySelector('[aria-modal="true"]') || el?.closest('[role="dialog"], [role="menu"], [data-note-window], .xterm, textarea, [contenteditable="true"]')) return;
      if (e.altKey && !e.shiftKey && e.code === 'KeyA') {
        e.preventDefault();
        setViewOpen(true);
        viewTriggerRef.current?.focus();
      } else if (e.key === '/' && !e.altKey && !el?.closest('input, select, [contenteditable]')) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setViewOpen, viewTriggerRef]);
  return { searchRef, toolbarRef, rootRef, narrow };
}

export function SidebarSearch({ t, searchRef, label, query, setQuery, focusFirst, focusCurrent }: {
  t: ThemeTokens;
  searchRef: React.RefObject<HTMLInputElement>;
  label: string;
  query: string;
  setQuery: (query: string) => void;
  focusFirst: () => void;
  focusCurrent: () => void;
}) {
  return (
    <div
      className="flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs focus-within:outline-2 focus-within:outline-[var(--niu-focus-ring)]"
      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
    >
      <Search className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
      <input
        ref={searchRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            focusFirst();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            if (query) setQuery('');
            else focusCurrent();
          }
        }}
        placeholder={`${label}…`}
        aria-label={label}
        aria-keyshortcuts="/"
        className="flex-1 min-w-0 bg-transparent outline-none"
        style={{ color: t.textPrimary }}
      />
      {!query && <kbd aria-hidden="true" className="rounded px-1 text-[10px]" style={{ color: t.textMuted, border: `1px solid ${t.border}` }}>/</kbd>}
      {query && (
        <button type="button" onClick={() => setQuery('')} aria-label="Clear search" style={{ color: t.textMuted }}>
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}
