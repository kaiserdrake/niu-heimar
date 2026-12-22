import { getFloatingWindowStack, noteWindowKey } from './floatingWindows';
import { searchPattern } from './transcriptSearch';

export const NOTE_SEARCH_LIMIT = 2000;
export const NOTE_MATCH_HIGHLIGHT = 'niu-note-match';
export const NOTE_ACTIVE_HIGHLIGHT = 'niu-note-active-match';

/** Smartcase: case-insensitive unless the query contains an uppercase letter. */
export function isSmartCaseSensitive(query: string): boolean {
  return /\p{Lu}/u.test(query);
}

/** Plain-text, smartcase global search pattern (no regex syntax). */
export function noteSearchPattern(query: string): RegExp {
  return searchPattern(query, isSmartCaseSensitive(query), true);
}

/** Whether the browser supports the CSS Custom Highlight API. */
export function supportsCustomHighlight(): boolean {
  return typeof CSS !== 'undefined' && typeof Highlight !== 'undefined' && Boolean(CSS.highlights);
}

/**
 * Registers ranges in the document-wide CSS Custom Highlight registry and returns
 * a cleanup function that removes only the ranges added by this call.
 */
export function registerNoteHighlights(name: string, ranges: Range[]): (() => void) | undefined {
  if (!ranges.length || !supportsCustomHighlight()) return undefined;
  const registry = CSS.highlights;
  const highlight = registry.get(name) ?? new Highlight();
  highlight.priority = name === NOTE_ACTIVE_HIGHLIGHT ? 1 : 0;
  for (const range of ranges) highlight.add(range);
  registry.set(name, highlight);
  return () => {
    for (const range of ranges) highlight.delete(range);
    if (!highlight.size) registry.delete(name);
  };
}

/** Fallback highlighting for browsers without CSS Custom Highlight API: select the active range. */
export function selectFallbackRange(range: Range): void {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection();
  if (!sel) return;
  try {
    sel.removeAllRanges();
    sel.addRange(range.cloneRange());
  } catch {
    // Ignore detached or invalid ranges.
  }
}

/** Clears native selection if it currently lies inside `root`. */
export function clearFallbackSelection(root: HTMLElement | null): void {
  if (!root || typeof window === 'undefined') return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  if (sel.anchorNode && root.contains(sel.anchorNode)) {
    sel.removeAllRanges();
  }
}

export function noteHighlightCss(light: boolean): string {
  const match = light ? '#fde68a' : '#5c4d1a';
  const active = light ? '#fb923c' : '#a85a00';
  return `::highlight(${NOTE_MATCH_HIGHLIGHT}){background-color:${match}}::highlight(${NOTE_ACTIVE_HIGHLIGHT}){background-color:${active}}`;
}

// ---------------------------------------------------------------------------
// Typing / overlay guards
// ---------------------------------------------------------------------------

const TYPING_SELECTOR =
  'input, textarea, select, [contenteditable], [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"], .xterm';

const OVERLAY_SELECTOR =
  '[aria-modal="true"], dialog[open], [role="alertdialog"], [role="dialog"]:not([data-floating-window]):not([data-note-window])';

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(TYPING_SELECTOR)) return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return false;
}

export function hasBlockingOverlay(target: EventTarget | null): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector(OVERLAY_SELECTOR)) return true;
  if (target instanceof Element && target.closest('[role="menu"], [role="listbox"]')) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Active / last-interacted note target registry
// ---------------------------------------------------------------------------

export interface NoteSearchTarget {
  id: string;
  kind: 'reader' | 'window';
  /** Floating note id when kind === 'window', used for z-order tie-breaking. */
  windowNoteId?: string;
  getRoot: () => HTMLElement | null;
  isActive: () => boolean;
  isSearchOpen: () => boolean;
  hasQuery: () => boolean;
  openSearch: () => void;
  closeSearch: () => void;
  nextMatch: () => void;
  prevMatch: () => void;
}

const targets = new Map<string, NoteSearchTarget>();
let lastInteractedId: string | null = null;
let listenersAttached = false;

function isVisible(el: HTMLElement | null): el is HTMLElement {
  return Boolean(el && el.isConnected && el.getClientRects().length > 0);
}

function windowZRank(target: NoteSearchTarget): number {
  if (target.kind !== 'window' || !target.windowNoteId) return -1;
  return getFloatingWindowStack().indexOf(noteWindowKey(target.windowNoteId));
}

function activeTargets(): NoteSearchTarget[] {
  const list: NoteSearchTarget[] = [];
  for (const t of targets.values()) {
    if (t.isActive() && isVisible(t.getRoot())) list.push(t);
  }
  return list;
}

function onInteract(e: Event): void {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return;
  for (const t of activeTargets()) {
    if (t.getRoot()?.contains(el)) {
      lastInteractedId = t.id;
      return;
    }
  }
}

function isOutsideNonNoteControl(el: Element | null): boolean {
  if (!el || el === document.body || el === document.documentElement) return false;
  // Allow keyboard interaction when focus is inside the Notes view (e.g. clicking a note in NotesTree).
  if (el.closest('[data-notes-vault-view]')) return false;
  // Don't hijack `/` from other focused panels (e.g. FileManagerPane) when only a background floating window exists.
  return Boolean(el.closest('[role="tree"], [role="grid"], aside, nav'));
}

function resolveTarget(eventTarget: EventTarget | null): NoteSearchTarget | null {
  const visible = activeTargets();
  if (visible.length === 0) return null;

  const el = eventTarget instanceof Element ? eventTarget : null;

  // 1. Direct containment always wins (handles multiple open notes unambiguously).
  if (el) {
    const containing = visible.filter((t) => t.getRoot()?.contains(el));
    if (containing.length === 1) return containing[0];
    if (containing.length > 1) {
      return [...containing].sort((a, b) => windowZRank(b) - windowZRank(a))[0];
    }
  }

  // 2. Focus is outside all note containers (e.g. document.body or a toolbar/tree button).
  if (isOutsideNonNoteControl(el)) return null;

  const reader = visible.find((t) => t.kind === 'reader') ?? null;
  const last = lastInteractedId ? visible.find((t) => t.id === lastInteractedId) ?? null : null;

  // If focus is in NotesVaultView (e.g. just clicked a note in NotesTree), prefer last-interacted
  // if it's still visible, otherwise the Notes reader.
  if (last) return last;
  if (reader) return reader;

  // Fallback to topmost visible floating note window.
  return [...visible].sort((a, b) => windowZRank(b) - windowZRank(a))[0] ?? null;
}

function onGlobalKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;

  const isSlash = e.key === '/';
  const isNext = e.key === 'n' && !e.shiftKey;
  const isPrev = e.key === 'N';
  const isEsc = e.key === 'Escape' && !e.shiftKey;
  if (!isSlash && !isNext && !isPrev && !isEsc) return;

  if (isTypingTarget(e.target) || hasBlockingOverlay(e.target)) return;

  const target = resolveTarget(e.target);
  if (!target) return;

  if (isSlash) {
    e.preventDefault();
    e.stopPropagation();
    lastInteractedId = target.id;
    target.openSearch();
  } else if (isNext && target.isSearchOpen() && target.hasQuery()) {
    e.preventDefault();
    e.stopPropagation();
    target.nextMatch();
  } else if (isPrev && target.isSearchOpen() && target.hasQuery()) {
    e.preventDefault();
    e.stopPropagation();
    target.prevMatch();
  } else if (isEsc && target.isSearchOpen()) {
    e.preventDefault();
    e.stopPropagation();
    target.closeSearch();
  }
}

function ensureListeners(): void {
  if (listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  listenersAttached = true;
  document.addEventListener('pointerdown', onInteract, true);
  document.addEventListener('focusin', onInteract, true);
  window.addEventListener('keydown', onGlobalKeyDown, true);
}

function teardownListenersIfEmpty(): void {
  if (!listenersAttached || targets.size > 0 || typeof window === 'undefined' || typeof document === 'undefined') return;
  listenersAttached = false;
  document.removeEventListener('pointerdown', onInteract, true);
  document.removeEventListener('focusin', onInteract, true);
  window.removeEventListener('keydown', onGlobalKeyDown, true);
}

export function markNoteSearchTargetInteracted(id: string): void {
  if (targets.has(id)) lastInteractedId = id;
}

export function registerNoteSearchTarget(target: NoteSearchTarget): () => void {
  targets.set(target.id, target);
  ensureListeners();
  return () => {
    if (targets.get(target.id) === target) {
      targets.delete(target.id);
    }
    if (lastInteractedId === target.id) {
      lastInteractedId = null;
    }
    teardownListenersIfEmpty();
  };
}
