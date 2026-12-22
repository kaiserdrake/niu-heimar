import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  clearFallbackSelection,
  markNoteSearchTargetInteracted,
  NOTE_ACTIVE_HIGHLIGHT,
  NOTE_MATCH_HIGHLIGHT,
  NOTE_SEARCH_LIMIT,
  noteSearchPattern,
  registerNoteHighlights,
  registerNoteSearchTarget,
  selectFallbackRange,
  supportsCustomHighlight,
} from '../lib/noteSearch';
import { findTextRanges, scrollRangeIntoView } from '../lib/transcriptSearch';

export type TextMatchOffset = { start: number; end: number };

function selectTextareaMatch(area: HTMLTextAreaElement, start: number, end: number): void {
  area.setSelectionRange(start, end);
  // Measure wrapped lines without changing the editor value or moving focus.
  const mirror = area.cloneNode(false) as HTMLTextAreaElement;
  Object.assign(mirror.style, {
    position: 'absolute',
    visibility: 'hidden',
    overflow: 'hidden',
    width: `${area.clientWidth}px`,
    height: '0',
    paddingBlock: '0',
  });
  mirror.value = area.value.slice(0, start) + '\u200b';
  area.after(mirror);
  area.scrollTop = mirror.scrollHeight - area.clientHeight / 2;
  mirror.remove();
}

export interface UseNoteSearchOptions {
  /** Unique target id for the global registry (e.g. 'reader' or 'window:<id>'). */
  targetId: string;
  kind: 'reader' | 'window';
  /** Floating note id when kind === 'window'. */
  windowNoteId?: string;
  /** Changes whenever the note identity or domain changes; resets search & clears highlights. */
  scopeKey: string;
  /** Changes whenever the note's text/markdown content changes; re-scans matches cleanly. */
  contentKey: string;
  /** Whether this note surface is currently visible and searchable. */
  active: boolean;
  /** Mode: 'dom' for rendered markdown, 'textarea' for raw source editing. */
  mode: 'dom' | 'textarea';
  /** Outer container of the note surface (used for focus/pointer containment). */
  rootRef: RefObject<HTMLElement | null>;
  /** Scroll container for DOM mode (also focused on confirm/close). */
  scrollContainerRef: RefObject<HTMLElement | null>;
  /** Rendered content container to scan in DOM mode. */
  contentRef: RefObject<HTMLElement | null>;
  /** Optional textarea ref + text for textarea mode. */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  rawText?: string;
  /** Optional callback to return focus to the note surface on Enter/Esc. */
  onFocusNote?: () => void;
}

export function useNoteSearch({
  targetId,
  kind,
  windowNoteId,
  scopeKey,
  contentKey,
  active,
  mode,
  rootRef,
  scrollContainerRef,
  contentRef,
  textareaRef,
  rawText,
  onFocusNote,
}: UseNoteSearchOptions) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Array<Range | TextMatchOffset>>([]);
  const [matchIndex, setMatchIndex] = useState(0);
  // Monotonic tick to re-trigger scroll/fallback-selection even when matchIndex stays 0 (e.g. Enter on 1/1).
  const [navSeq, setNavSeq] = useState(0);
  const lastAppliedNavSeqRef = useRef(0);

  const openRef = useRef(open);
  openRef.current = open;
  const queryRef = useRef(query);
  queryRef.current = query;
  const activeRef = useRef(active);
  activeRef.current = active;
  const onFocusNoteRef = useRef(onFocusNote);
  onFocusNoteRef.current = onFocusNote;

  const focusInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
  }, []);

  const focusNote = useCallback(() => {
    if (onFocusNoteRef.current) {
      onFocusNoteRef.current();
      return;
    }
    if (mode === 'textarea' && textareaRef?.current && textareaRef.current.getClientRects().length > 0) {
      textareaRef.current.focus({ preventScroll: true });
    } else {
      scrollContainerRef.current?.focus({ preventScroll: true });
    }
  }, [mode, scrollContainerRef, textareaRef]);

  const openSearch = useCallback(() => {
    markNoteSearchTargetInteracted(targetId);
    setOpen(true);
    focusInput();
  }, [targetId, focusInput]);

  const closeSearch = useCallback(() => {
    setOpen(false);
    setQuery('');
    setMatches([]);
    setMatchIndex(0);
    if (!supportsCustomHighlight()) {
      clearFallbackSelection(contentRef.current);
    }
    focusNote();
  }, [contentRef, focusNote]);

  const stepMatch = useCallback((delta: 1 | -1) => {
    setMatches((cur) => {
      if (cur.length > 0) {
        setMatchIndex((i) => (i + delta + cur.length) % cur.length);
        setNavSeq((s) => s + 1);
      }
      return cur;
    });
  }, []);

  const nextMatch = useCallback(() => stepMatch(1), [stepMatch]);
  const prevMatch = useCallback(() => stepMatch(-1), [stepMatch]);

  const confirmSearch = useCallback(() => {
    if (!queryRef.current) {
      closeSearch();
      return;
    }
    focusNote();
    setNavSeq((s) => s + 1);
  }, [closeSearch, focusNote]);

  // Never carry a query or highlights across notes or WORK/PERSONAL domains.
  useEffect(() => {
    setOpen(false);
    setQuery('');
    setMatches([]);
    setMatchIndex(0);
    if (!supportsCustomHighlight()) {
      clearFallbackSelection(contentRef.current);
    }
  }, [scopeKey, contentRef]);

  // Focus input when opening.
  useLayoutEffect(() => {
    if (open && active) {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    }
  }, [open, active]);

  // Register this note surface with the global vim-search target manager.
  useEffect(() => {
    return registerNoteSearchTarget({
      id: targetId,
      kind,
      windowNoteId,
      getRoot: () => rootRef.current,
      isActive: () => activeRef.current,
      isSearchOpen: () => openRef.current,
      hasQuery: () => queryRef.current.length > 0,
      openSearch,
      closeSearch,
      nextMatch,
      prevMatch,
    });
  }, [targetId, kind, windowNoteId, rootRef, openSearch, closeSearch, nextMatch, prevMatch]);

  // Scan matches and register non-mutating CSS Custom Highlights whenever query/content/mode changes.
  const searching = open && active;
  useLayoutEffect(() => {
    if (!searching || !query) {
      setMatches((prev) => (prev.length ? [] : prev));
      setMatchIndex(0);
      return;
    }
    const pattern = noteSearchPattern(query);
    if (mode === 'dom') {
      const content = contentRef.current;
      if (!content) {
        setMatches((prev) => (prev.length ? [] : prev));
        return;
      }
      const ranges = findTextRanges(content, pattern).slice(0, NOTE_SEARCH_LIMIT);
      setMatches(ranges);
      setMatchIndex((prev) => (ranges.length === 0 ? 0 : Math.min(prev, ranges.length - 1)));
      return registerNoteHighlights(NOTE_MATCH_HIGHLIGHT, ranges);
    }
    if (rawText === undefined) {
      setMatches((prev) => (prev.length ? [] : prev));
      return;
    }
    const offsets: TextMatchOffset[] = [];
    for (const match of rawText.matchAll(pattern)) {
      if (match.index === undefined) continue;
      offsets.push({ start: match.index, end: match.index + match[0].length });
      if (offsets.length === NOTE_SEARCH_LIMIT) break;
    }
    setMatches(offsets);
    setMatchIndex((prev) => (offsets.length === 0 ? 0 : Math.min(prev, offsets.length - 1)));
  }, [searching, query, mode, contentKey, rawText, contentRef]);

  // Reset matchIndex to 0 when the user edits the query itself.
  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setMatchIndex(0);
  }, []);

  // Scroll active match into view & apply active highlight (or fallback selection).
  useLayoutEffect(() => {
    const isExplicitNav = navSeq !== lastAppliedNavSeqRef.current;
    lastAppliedNavSeqRef.current = navSeq;
    const activeMatch = matches[matchIndex];
    if (!searching || !activeMatch) return;
    if ('start' in activeMatch) {
      const area = textareaRef?.current;
      // Leave the caret alone when rescanning while typing in the textarea; only select on explicit nav or when unfocused.
      if (area && (document.activeElement !== area || isExplicitNav)) {
        selectTextareaMatch(area, activeMatch.start, activeMatch.end);
      }
      return;
    }
    const scroller = scrollContainerRef.current;
    if (scroller) {
      scrollRangeIntoView(activeMatch, scroller);
    }
    if (supportsCustomHighlight()) {
      return registerNoteHighlights(NOTE_ACTIVE_HIGHLIGHT, [activeMatch]);
    }
    // Fallback when CSS Custom Highlight API is unavailable: select the range once focus isn't in the input.
    if (document.activeElement !== inputRef.current) {
      selectFallbackRange(activeMatch);
    }
  }, [searching, matches, matchIndex, navSeq, scrollContainerRef, textareaRef]);

  return {
    inputRef,
    open: searching,
    query,
    matchIndex,
    matchCount: matches.length,
    openSearch,
    closeSearch,
    confirmSearch,
    nextMatch,
    prevMatch,
    setQuery: handleQueryChange,
  };
}
