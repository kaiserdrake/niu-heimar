import { useSyncExternalStore } from 'react';
import {
  draftStorageKey,
  parseStoredDraft,
  reduceLiveDraftState,
  type LiveDraft,
  type LiveDraftState,
} from './liveDraft';

export type { LiveDraft };

/** Which notes have a floating editor. Shared by the tree (badges) and NoteWindowLayer (windows). */
export interface NoteWindowState {
  id: string;
  minimized: boolean;
  dirty: boolean;
  /** Bumped each time the note is opened again, so the layer can raise and focus it. */
  focusSeq: number;
  /** Only explicit mode requests advance this sequence. */
  preview?: boolean;
  previewSeq?: number;
  /** Bumped to ask the editor to minimize. */
  minimizeSeq?: number;
  /** Text to load as an unsaved draft, used to restore an old revision. */
  restoreText?: string;
}

let windows: NoteWindowState[] = [];
const listeners = new Set<() => void>();

function set(next: NoteWindowState[]): void {
  windows = next;
  for (const l of listeners) l();
}

export function openNoteEditor(id: string, restoreText?: string, options?: { preview?: boolean }): void {
  const open = windows.find((w) => w.id === id);
  const preview = options?.preview;
  if (!open) {
    set([...windows, {
      id, minimized: false, dirty: false, focusSeq: 1, restoreText,
      preview: Boolean(preview), previewSeq: preview !== undefined ? 1 : 0,
    }]);
  } else {
    updateNoteWindow(id, {
      minimized: false, focusSeq: open.focusSeq + 1, restoreText,
      ...(preview !== undefined && { preview, previewSeq: (open.previewSeq ?? 0) + 1 }),
    });
  }
}

export function updateNoteWindow(id: string, patch: Partial<Omit<NoteWindowState, 'id'>>): void {
  set(windows.map((w) => (w.id === id ? { ...w, ...patch } : w)));
}

/** Asks every editor on screen to minimize. Returns false when there was none. */
export function requestMinimizeVisibleNotes(): boolean {
  if (!windows.some((w) => !w.minimized)) return false;
  set(windows.map((w) => (w.minimized ? w : { ...w, minimizeSeq: (w.minimizeSeq ?? 0) + 1 })));
  return true;
}

export function closeNoteWindow(id: string): void {
  set(windows.filter((w) => w.id !== id));
}

/** Include persisted drafts even before their editor is reopened. */
export function hasUnsavedDraft(id: string): boolean {
  const open = windows.find((w) => w.id === id);
  if (open?.dirty) return true;
  try {
    return parseStoredDraft(localStorage.getItem(draftStorageKey(id))) !== null;
  } catch {
    return false;
  }
}

export function useNoteWindows(): NoteWindowState[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => windows
  );
}

/** Live hub events, forwarded by App so note components need no second WebSocket. */
export interface NoteEvent {
  type: 'updated' | 'deleted' | 'resync';
  id?: string;
  version?: number;
}
const eventListeners = new Set<(e: NoteEvent) => void>();

export function publishNoteEvent(e: NoteEvent): void {
  for (const l of eventListeners) l(e);
}

export function subscribeNoteEvents(listener: (e: NoteEvent) => void): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

// ---------------------------------------------------------------------------
// Live draft store (same tab in-memory + cross-tab via `storage` event)
// ---------------------------------------------------------------------------

let liveDraftState: LiveDraftState = {};
const draftListeners = new Set<() => void>();
let storageBound = false;

function readStorageDraft(id: string): LiveDraft | null {
  try {
    return parseStoredDraft(localStorage.getItem(draftStorageKey(id)));
  } catch {
    return null;
  }
}

function getLiveDraftSnapshot(id: string): LiveDraft | null {
  if (Object.prototype.hasOwnProperty.call(liveDraftState, id)) {
    return liveDraftState[id];
  }
  const initial = readStorageDraft(id);
  liveDraftState = { ...liveDraftState, [id]: initial };
  return initial;
}

function handleStorageEvent(e: StorageEvent): void {
  const next = reduceLiveDraftState(liveDraftState, {
    type: 'storage',
    key: e.key,
    newValue: e.newValue,
  });
  if (next === liveDraftState) return;
  liveDraftState = next;
  for (const l of draftListeners) l();
}

function ensureStorageListener(): void {
  if (storageBound || typeof window === 'undefined') return;
  window.addEventListener('storage', handleStorageEvent);
  storageBound = true;
}

/** Publishes the current unsaved draft for `id` in this tab, or `null` when clean/saved/discarded. */
export function publishLiveDraft(id: string, draft: LiveDraft | null): void {
  const next = reduceLiveDraftState(liveDraftState, { type: 'publish', id, draft });
  if (next === liveDraftState) return;
  liveDraftState = next;
  for (const l of draftListeners) l();
}

/** Subscribes to live unsaved edits for `id` in this browser (same tab or another tab). */
export function useLiveDraft(id: string): LiveDraft | null {
  return useSyncExternalStore(
    (l) => {
      draftListeners.add(l);
      ensureStorageListener();
      return () => {
        draftListeners.delete(l);
      };
    },
    () => getLiveDraftSnapshot(id)
  );
}
