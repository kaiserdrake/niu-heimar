import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { TerminalSearchResults } from '../components/TerminalSearchBar';
import {
  findTextRanges,
  scrollRangeIntoView,
  searchPattern,
  type SearchReveal,
} from '../lib/transcriptSearch';

export const TRANSCRIPT_SEARCH_LIMIT = 2000;
const MATCH = 'niu-transcript-match';
const ACTIVE = 'niu-transcript-active-match';

/** CSS Custom Highlight API: paints ranges without touching React's DOM. */
const highlights = () => (typeof Highlight === 'undefined' ? undefined : CSS.highlights);

function clearHighlights() {
  highlights()?.delete(MATCH);
  highlights()?.delete(ACTIVE);
}

export function transcriptHighlightCss(light: boolean): string {
  const match = light ? '#fde68a' : '#5c4d1a';
  const active = light ? '#fb923c' : '#a85a00';
  return `::highlight(${MATCH}){background-color:${match}}::highlight(${ACTIVE}){background-color:${active}}`;
}

export function useTranscriptSearch(
  scrollRef: RefObject<HTMLDivElement>,
  contentRef: RefObject<HTMLDivElement>,
  /** The view was just moved to a match. */
  onJump: () => void
) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [results, setResults] = useState<TerminalSearchResults>({ index: -1, count: 0 });
  const matchesRef = useRef<Range[]>([]);
  const activeRef = useRef(-1);
  const rescanRef = useRef<(() => void) | null>(null);
  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;

  const reveal = useMemo<SearchReveal | null>(() => {
    if (!open || !query) return null;
    const pattern = searchPattern(query, caseSensitive);
    return (...texts) => texts.some((text) => Boolean(text) && pattern.test(text!));
  }, [open, query, caseSensitive]);

  const show = (index: number, scroll: boolean) => {
    const matches = matchesRef.current;
    activeRef.current = index;
    setResults((prev) =>
      prev.index === index && prev.count === matches.length ? prev : { index, count: matches.length }
    );
    const registry = highlights();
    if (registry) {
      registry.set(MATCH, new Highlight(...matches));
      if (matches[index]) {
        const current = new Highlight(matches[index]);
        current.priority = 1;
        registry.set(ACTIVE, current);
      } else {
        registry.delete(ACTIVE);
      }
    }
    if (scroll && matches[index] && scrollRef.current) {
      onJumpRef.current();
      scrollRangeIntoView(matches[index], scrollRef.current);
    }
  };

  // Runs after the commit that unfolded matching content, then follows the transcript as it streams.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!open || !content) return;
    if (!query) {
      matchesRef.current = [];
      activeRef.current = -1;
      setResults({ index: -1, count: 0 });
      return;
    }
    const pattern = searchPattern(query, caseSensitive, true);
    let previous = matchesRef.current[activeRef.current];
    let previousStart = previous && { node: previous.startContainer, offset: previous.startOffset };

    const scan = (jump: boolean) => {
      const matches = findTextRanges(content, pattern).slice(-TRANSCRIPT_SEARCH_LIMIT);
      matchesRef.current = matches;
      let index = previousStart
        ? matches.findIndex((m) => m.startContainer === previousStart.node && m.startOffset === previousStart.offset)
        : -1;
      if (index < 0) {
        // A new query starts at the newest match, as in the terminal.
        index = jump || activeRef.current < 0 ? matches.length - 1 : Math.min(activeRef.current, matches.length - 1);
      }
      show(index, jump);
      previous = matches[index];
      previousStart = previous && { node: previous.startContainer, offset: previous.startOffset };
    };
    scan(true);

    let timer: number | undefined;
    const rescan = () => {
      window.clearTimeout(timer);
      timer = undefined;
      // Stepping moves the active match between scans.
      previous = matchesRef.current[activeRef.current];
      previousStart = previous && { node: previous.startContainer, offset: previous.startOffset };
      scan(false);
    };
    const observer = new MutationObserver((records) => {
      const relevant = records.some((r) => {
        const el = r.target instanceof Element ? r.target : r.target.parentElement;
        return !el?.closest('[data-search-skip]');
      });
      if (relevant && timer === undefined) timer = window.setTimeout(rescan, 150);
    });
    observer.observe(content, { childList: true, subtree: true, characterData: true });
    rescanRef.current = () => {
      if (observer.takeRecords().length > 0 || timer !== undefined) rescan();
    };

    return () => {
      rescanRef.current = null;
      window.clearTimeout(timer);
      observer.disconnect();
      clearHighlights();
    };
  }, [open, query, caseSensitive]);

  const step = (delta: -1 | 1) => {
    rescanRef.current?.();
    const count = matchesRef.current.length;
    if (count) show((activeRef.current + delta + count) % count, true);
  };

  return {
    open,
    query,
    caseSensitive,
    results,
    reveal,
    setQuery,
    toggleCase: () => setCaseSensitive((v) => !v),
    older: () => step(-1),
    newer: () => step(1),
    openWith: (initial: string) => {
      if (initial) setQuery(initial);
      setOpen(true);
    },
    close: () => {
      setOpen(false);
      matchesRef.current = [];
      activeRef.current = -1;
    },
  };
}
