export const DRAFT_STORAGE_PREFIX = 'niu:noteDraft:';

/** Unsaved edits for a note held in this browser (in-memory or localStorage). */
export interface LiveDraft {
  text: string;
  baseVersion: number;
}

/** Shape persisted under `localStorage['niu:noteDraft:<id>']` by the floating editor. */
export interface StoredNoteDraft {
  base: number;
  baseText: string;
  text: string;
  title: string;
}

export function draftStorageKey(id: string): string {
  return `${DRAFT_STORAGE_PREFIX}${id}`;
}

export function draftIdFromStorageKey(key: string | null): string | null {
  if (!key || !key.startsWith(DRAFT_STORAGE_PREFIX)) return null;
  const id = key.slice(DRAFT_STORAGE_PREFIX.length);
  return id.length > 0 ? id : null;
}

export function parseStoredDraft(raw: string | null): LiveDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredNoteDraft> | null;
    if (
      parsed &&
      typeof parsed.text === 'string' &&
      typeof parsed.base === 'number' &&
      Number.isFinite(parsed.base)
    ) {
      return { text: parsed.text, baseVersion: parsed.base };
    }
  } catch {
    // Ignore malformed entries in storage.
  }
  return null;
}

export function sameLiveDraft(a: LiveDraft | null, b: LiveDraft | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.text === b.text && a.baseVersion === b.baseVersion;
}

/** State map of known live drafts keyed by note id (`null` means known absent). */
export type LiveDraftState = Record<string, LiveDraft | null>;

export type LiveDraftAction =
  | { type: 'publish'; id: string; draft: LiveDraft | null }
  | { type: 'storage'; key: string | null; newValue: string | null }
  | { type: 'saved'; id: string };

/** Pure reducer for the per-browser live draft store. */
export function reduceLiveDraftState(state: LiveDraftState, action: LiveDraftAction): LiveDraftState {
  if (action.type === 'publish') {
    const prev = Object.prototype.hasOwnProperty.call(state, action.id) ? state[action.id] : undefined;
    if (prev !== undefined && sameLiveDraft(prev, action.draft)) return state;
    return { ...state, [action.id]: action.draft };
  }

  if (action.type === 'saved') {
    const prev = Object.prototype.hasOwnProperty.call(state, action.id) ? state[action.id] : undefined;
    if (prev === null) return state;
    return { ...state, [action.id]: null };
  }

  // Storage event from another tab in the same browser.
  if (action.key === null) {
    // localStorage.clear() cleared every key.
    let changed = false;
    const next: LiveDraftState = {};
    for (const id of Object.keys(state)) {
      if (state[id] !== null) changed = true;
      next[id] = null;
    }
    return changed ? next : state;
  }

  const id = draftIdFromStorageKey(action.key);
  if (!id) return state;
  const parsed = parseStoredDraft(action.newValue);
  const prev = Object.prototype.hasOwnProperty.call(state, id) ? state[id] : undefined;
  if (prev !== undefined && sameLiveDraft(prev, parsed)) return state;
  return { ...state, [id]: parsed };
}

export interface SavedNoteSnapshot {
  version: number;
  markdown: string;
  archived: boolean;
}

export type DraftBaseRelation = 'none' | 'current' | 'older' | 'newer';

export interface ReaderDraftView {
  /** True when a live unsaved draft applies to this note (non-archived and differs from saved text). */
  hasDraft: boolean;
  /** True when the reader is currently displaying the draft body instead of the saved body. */
  viewingDraft: boolean;
  /** Markdown body to render in the reader. */
  displayMarkdown: string;
  /** Relationship between the draft's base version and the saved note's version. */
  baseRelation: DraftBaseRelation;
  /** Label for the DRAFT chip (`DRAFT`, or `DRAFT · based on v3 (saved v5)` when older). */
  chipLabel: string;
  /** Tooltip for the DRAFT chip. */
  chipTooltip: string;
  /** Approval actions act on the saved version and are disabled while viewing a draft. */
  actionsBlockedByDraft: boolean;
}

/** Derives what NoteReader should show given the saved note, any live draft, and the Show saved toggle. */
export function resolveReaderDraft(
  saved: SavedNoteSnapshot,
  draft: LiveDraft | null,
  showSaved: boolean
): ReaderDraftView {
  const hasDraft = !saved.archived && draft !== null && draft.text !== saved.markdown;
  if (!hasDraft || !draft) {
    return {
      hasDraft: false,
      viewingDraft: false,
      displayMarkdown: saved.markdown,
      baseRelation: 'none',
      chipLabel: '',
      chipTooltip: '',
      actionsBlockedByDraft: false,
    };
  }

  const baseRelation: DraftBaseRelation =
    draft.baseVersion < saved.version
      ? 'older'
      : draft.baseVersion > saved.version
        ? 'newer'
        : 'current';

  const viewingDraft = !showSaved;
  const chipLabel =
    baseRelation === 'older'
      ? `DRAFT · based on v${draft.baseVersion} (saved v${saved.version})`
      : 'DRAFT';

  return {
    hasDraft: true,
    viewingDraft,
    displayMarkdown: viewingDraft ? draft.text : saved.markdown,
    baseRelation,
    chipLabel,
    chipTooltip: `Unsaved edits in this browser, based on v${draft.baseVersion}`,
    actionsBlockedByDraft: viewingDraft,
  };
}
