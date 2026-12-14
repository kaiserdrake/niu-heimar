import type { NoteDetail } from './vaultApi';
import type { StoredNoteDraft } from './liveDraft';
import { sameBody } from './noteAutosave';

type Base = Pick<NoteDetail, 'version' | 'autosaveStamp' | 'markdown' | 'textHash' | 'updatedAt'>;

export interface Doc {
  note: NoteDetail;
  base: Base;
  /** The textarea value always retains whitespace, even after the hub normalizes the body. */
  text: string;
  incoming: NoteDetail | null;
  updatedFrom: Base | null;
  deleted: boolean;
  /** Replacing saved text must preserve its revision. Wait for a user edit or explicit save. */
  replacement?: 'held' | 'ready';
}

export const freshDoc = (note: NoteDetail): Doc => ({
  note, base: note, text: note.markdown, incoming: null, updatedFrom: null, deleted: false,
});

export const isDirty = (d: Doc) => !sameBody(d.text, d.base.markdown);

export function canCloseAfterSave(d: Doc | null, uploading: boolean) {
  return !!d && !uploading && !d.incoming && !d.deleted && !isDirty(d);
}

export function restoreDraft(d: Doc, text: string): Doc {
  return { ...d, text, replacement: 'held' };
}

export function keepMine(d: Doc): Doc {
  return d.incoming ? restoreDraft(freshDoc(d.incoming), d.text) : d;
}

export function editText(d: Doc, text: string): Doc {
  if (d.text === text) return d;
  return { ...d, text, replacement: d.replacement ? 'ready' : undefined };
}

export function storedDraft(d: Doc, text = d.text): StoredNoteDraft | null {
  if (sameBody(text, d.base.markdown)) return null;
  return {
    base: d.base.version, autosaveStamp: d.base.autosaveStamp, baseText: d.base.markdown,
    text, title: d.note.title, replacement: d.replacement,
  };
}

export function loadDraft(note: NoteDetail, draft: StoredNoteDraft | null): Doc {
  const d = freshDoc(note);
  if (!draft || sameBody(draft.text, draft.baseText) || sameBody(draft.text, note.markdown)) return d;
  return applyServer({
    ...d, text: draft.text, replacement: draft.replacement,
    base: { version: draft.base, autosaveStamp: draft.autosaveStamp, markdown: draft.baseText, updatedAt: '' },
  }, note, null);
}

function older(server: Base, current: Base) {
  return server.version < current.version ||
    (server.version === current.version && Date.parse(server.updatedAt) < Date.parse(current.updatedAt));
}

/** Fold refreshes and conflict replies into the editor, including echoes during a save. */
export function applyServer(d: Doc, server: NoteDetail, sent: string | null): Doc {
  if (!d.deleted && older(server, d.incoming ?? d.base)) return d;
  const rebased = { ...d, note: server, base: server, incoming: null, deleted: false };
  if (server.markdown === d.base.markdown || sameBody(server.markdown, d.text) ||
      (sent !== null && sameBody(server.markdown, sent))) return rebased;
  if (!isDirty(d) && !d.incoming && sent === null) {
    return { ...freshDoc(server), updatedFrom: d.updatedFrom ?? d.base };
  }
  return { ...d, incoming: server, deleted: false };
}

/** A newer refresh or a new draft may already have arrived while this write was in flight. */
export function acknowledgeSave(cur: Doc, submitted: Doc, note: NoteDetail): Doc {
  if (older(note, cur.base)) return cur;
  const saved: Doc = {
    ...freshDoc(note), text: cur.text,
    replacement: cur.replacement === submitted.replacement ? undefined : cur.replacement,
  };
  if (cur.deleted && !submitted.deleted) return { ...saved, deleted: true };
  if (cur.incoming && cur.incoming !== submitted.incoming) return applyServer(saved, cur.incoming, null);
  return saved;
}
