import { useSyncExternalStore } from 'react';

/** Which notes have a floating editor. Shared by the tree (badges) and NoteWindowLayer (windows). */
export interface NoteWindowState {
  id: string;
  minimized: boolean;
  dirty: boolean;
  /** Bumped each time the note is opened again, so the layer can raise and focus it. */
  focusSeq: number;
  /** Text to load as an unsaved draft, used to restore an old revision. */
  restoreText?: string;
}

let windows: NoteWindowState[] = [];
const listeners = new Set<() => void>();

function set(next: NoteWindowState[]): void {
  windows = next;
  for (const l of listeners) l();
}

export function openNoteEditor(id: string, restoreText?: string): void {
  const open = windows.find((w) => w.id === id);
  if (!open) set([...windows, { id, minimized: false, dirty: false, focusSeq: 1, restoreText }]);
  else updateNoteWindow(id, { minimized: false, focusSeq: open.focusSeq + 1, restoreText });
}

export function updateNoteWindow(id: string, patch: Partial<Omit<NoteWindowState, 'id'>>): void {
  set(windows.map((w) => (w.id === id ? { ...w, ...patch } : w)));
}

export function closeNoteWindow(id: string): void {
  set(windows.filter((w) => w.id !== id));
}

/** An open editor, minimized or not, holding text that has not been saved. */
export function hasUnsavedDraft(id: string): boolean {
  const open = windows.find((w) => w.id === id);
  if (!open) return false;
  try {
    // A window that has not loaded yet only has its stored draft to show for it.
    return open.dirty || localStorage.getItem(`niu:noteDraft:${id}`) !== null;
  } catch {
    return open.dirty;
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
