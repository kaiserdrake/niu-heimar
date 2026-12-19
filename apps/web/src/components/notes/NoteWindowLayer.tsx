import type { DomainName } from '../../types';
import { isLocal } from './noteRows';
import { LAST_NOTE_GEOM_KEY, NOTE_GEOM_BOUNDS, noteGeomKey, type Size } from '../../lib/noteGeometry';
import { getViewportSize } from '../../lib/windowGeometry';
import {
  ensureFocusTracking,
  getFloatingWindowStack,
  inFloatingWindow,
  noteWindowKey,
  raiseFloatingWindow,
  registerDockElement,
  registerMinimizeAllHandler,
  restoreOutsideFocus,
} from '../../lib/floatingWindows';
import { FloatingWindowFrame } from '../FloatingWindowFrame';
import {
  acknowledgeSave, applyServer, canCloseAfterSave, editText, freshDoc, isDirty,
  keepMine, loadDraft, restoreDraft, storedDraft, type Doc,
} from '../../lib/noteEditor';
import type { StoredNoteDraft as Draft } from '../../lib/liveDraft';
import { revisionKey, autosaveBlocked, sameBody, scheduleAutosave } from '../../lib/noteAutosave';
import { noteImages, resolveWikilink } from '../../lib/noteImages';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Eye, Search, SquarePen } from 'lucide-react';
import { errorMessage } from '../../api';
import {
  closeNoteWindow,
  openNoteEditor,
  publishLiveDraft,
  requestMinimizeVisibleNotes,
  subscribeNoteEvents,
  updateNoteWindow,
  useNoteWindows,
  type NoteWindowState,
} from '../../lib/noteWindows';
import {
  applyTextEdit,
  insertLink,
  insertTable,
  mixedPasteText,
  navigateTableCell,
  toggleBold,
  toggleCode,
  toggleItalic,
  toggleTaskList,
  type TextEdit,
} from '../../lib/editorTransforms';
import { fetchNoteTree, fetchNote, NoteConflictError, saveNote, uploadImage, type NoteDetail } from '../../lib/vaultApi';
import { TerminalSearchBar } from '../TerminalSearchBar';
import { findTextRanges, scrollRangeIntoView, searchPattern } from '../../lib/transcriptSearch';
import { isLightTheme, type ThemeTokens } from '../../theme';
import { Modal } from '../Modal';
import { EditorToolbar } from './EditorToolbar';
import { Markdown } from './Markdown';
import { DiffPanel } from './NoteCompare';

const AUTOSAVE_KEY = 'niu:noteAutosave';
const OPEN_KEY = 'niu:noteWindows';
const draftKey = (id: string) => `niu:noteDraft:${id}`;

function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Returns false when the browser refused to keep the value (quota, private mode). */
function writeStored(key: string, value: unknown): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Document state
// ---------------------------------------------------------------------------

/** Stand-in for a note that vanished while we still hold a draft of it. */
const missingNote = (id: string, draft: Draft): NoteDetail => ({
  id,
  relPath: id,
  folder: '',
  title: draft.title,
  isProposal: false,
  domain: 'UNASSIGNED',
  status: 'draft',
  version: draft.base,
  autosaveStamp: draft.autosaveStamp,
  author: '',
  updatedAt: '',
  conflict: false,
  archived: false,
  markdown: draft.baseText,
  tags: [],
  projectId: null,
  sessionIds: [],
  hasSession: false,
});

const isNotFound = (err: unknown) => /not found|404/i.test(errorMessage(err));

/** Applies a TextEdit through execCommand (preserving native Ctrl+Z), falling back to setRangeText. */
function applyEditToTextarea(
  textarea: HTMLTextAreaElement,
  edit: TextEdit,
  syncText: (nextText: string) => void
): void {
  const expected = applyTextEdit(textarea.value, edit).text;
  const scrollTop = textarea.scrollTop;
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(edit.replaceStart, edit.replaceEnd);

  let applied = false;
  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    try {
      if (edit.insertText.length > 0) {
        applied = document.execCommand('insertText', false, edit.insertText);
      } else if (edit.replaceEnd > edit.replaceStart) {
        applied = document.execCommand('delete', false);
      } else {
        applied = true;
      }
    } catch {
      applied = false;
    }
  }

  if (!applied || textarea.value !== expected) {
    textarea.setRangeText(edit.insertText, edit.replaceStart, edit.replaceEnd, 'end');
  }

  syncText(textarea.value);
  textarea.scrollTop = scrollTop;
  textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
  window.requestAnimationFrame(() => {
    if (document.activeElement === textarea && textarea.value === expected) {
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    }
  });
}

// ---------------------------------------------------------------------------
// One window
// ---------------------------------------------------------------------------

const SEARCH_LIMIT = 2000;
const MATCH = 'niu-note-match';
const ACTIVE = 'niu-note-active-match';

// The registry is document-wide. Remove only ranges owned by this window.
function highlightRanges(name: string, ranges: Range[]) {
  if (!ranges.length || typeof Highlight === 'undefined' || !CSS.highlights) return;
  const highlight = CSS.highlights.get(name) ?? new Highlight();
  highlight.priority = name === ACTIVE ? 1 : 0;
  for (const range of ranges) highlight.add(range);
  CSS.highlights.set(name, highlight);
  return () => {
    for (const range of ranges) highlight.delete(range);
    if (!highlight.size) CSS.highlights.delete(name);
  };
}

function selectMatch(area: HTMLTextAreaElement, start: number, end: number) {
  area.setSelectionRange(start, end);
  // Measure wrapped lines without changing the editor value or moving focus.
  const mirror = area.cloneNode(false) as HTMLTextAreaElement;
  Object.assign(mirror.style, {
    position: 'absolute', visibility: 'hidden', overflow: 'hidden',
    width: `${area.clientWidth}px`, height: '0', paddingBlock: '0',
  });
  mirror.value = area.value.slice(0, start) + '\u200b';
  area.after(mirror);
  area.scrollTop = mirror.scrollHeight - area.clientHeight / 2;
  mirror.remove();
}

interface WindowProps {
  activeDomain: DomainName;
  /** Sent on WORK reads so the hub refuses notes outside the session's domain. */
  sessionId?: string;
  notifyError: (message: string) => void;
  win: NoteWindowState;
  t: ThemeTokens;
  fontSize: number;
  fontFamily: string;
  vp: Size;
  cascade: number;
  /** Reopened after a page reload: must not steal focus. */
  restored: boolean;
}

function NoteWindow({ activeDomain, sessionId, notifyError, win, t, fontSize, fontFamily, vp, cascade, restored: restoredProp }: WindowProps) {
  const { id } = win;
  const windowKey = noteWindowKey(id);
  const [restored] = useState(restoredProp);
  const [doc, setDocState] = useState<Doc | null>(null);
  const docRef = useRef<Doc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autosave, setAutosave] = useState(() => readStored<boolean>(AUTOSAVE_KEY) === true);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftFailed, setDraftFailed] = useState(false);
  const [preview, setPreview] = useState(Boolean(win.preview));
  const previewRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<Range[] | { start: number; end: number }[]>([]);
  const [matchIndex, setMatchIndex] = useState(0);
  const [compare, setCompare] = useState<'incoming' | 'updated' | null>(null);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  const sendingRef = useRef<string | null>(null);
  const closedRef = useRef(false);
  const focusedSeqRef = useRef(restored ? win.focusSeq : 0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const uploads = useRef(new Set<string>());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollTopRef = useRef(0);
  const liveDraftTimerRef = useRef<number | null>(null);
  const lastLivePublishRef = useRef(0);

  const update = useCallback((fn: (d: Doc) => Doc) => {
    if (!docRef.current) return;
    docRef.current = fn(docRef.current);
    setDocState(docRef.current);
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    const draft = readStored<Draft>(draftKey(id));
    let next: Doc;
    try {
      const note = await fetchNote(id); // any domain: the editor opens notes regardless of the session's domain
      // An earlier load can finish after the editor has already accepted edits or a refresh.
      if (docRef.current) {
        update((d) => applyServer(d, note, sendingRef.current));
        return;
      }
      next = loadDraft(note, draft);
    } catch (err) {
      if (docRef.current) return;
      if (isNotFound(err) && draft) {
        next = { ...freshDoc(missingNote(id, draft)), text: draft.text, deleted: true };
      } else if (isNotFound(err) && restored) {
        closeNoteWindow(id);
        return;
      } else {
        setLoadError(errorMessage(err));
        return;
      }
    }
    docRef.current = next;
    setDocState(next);
  }, [id, restored, update]);

  const refresh = useCallback(async () => {
    if (!docRef.current) return;
    try {
      const note = await fetchNote(id); // any domain: the editor opens notes regardless of the session's domain
      update((d) => applyServer(d, note, sendingRef.current));
    } catch (err) {
      if (isNotFound(err)) update((d) => ({ ...d, deleted: true }));
    }
  }, [id, update]);

  useEffect(() => {
    void load();
    return subscribeNoteEvents((e) => {
      if (e.type === 'resync') void refresh();
      else if (e.id !== id) return;
      else if (e.type === 'deleted') update((d) => ({ ...d, deleted: true, incoming: null }));
      else void refresh();
    });
  }, [id, load, refresh, update]);

  const dirty = doc !== null && isDirty(doc);

  useEffect(() => {
    if (doc) updateNoteWindow(id, { dirty });
  }, [id, dirty, doc !== null]);

  // Keep a local draft until the hub acknowledges the save.
  const writeDraft = useCallback(() => {
    const d = docRef.current;
    if (!d || closedRef.current) return;
    // A reload cannot resume the network request. Never persist a temporary marker.
    let text = d.text;
    for (const marker of uploads.current) text = text.replace(marker, '');
    const draft = storedDraft(d, text);
    setDraftFailed(!writeStored(draftKey(id), draft));
  }, [id]);

  useEffect(() => {
    const timer = window.setTimeout(writeDraft, 500);
    return () => window.clearTimeout(timer);
  }, [doc?.text, doc?.base, doc?.replacement, writeDraft]);

  const flushLiveDraft = useCallback(
    (d: Doc | null) => {
      if (liveDraftTimerRef.current !== null) {
        window.clearTimeout(liveDraftTimerRef.current);
        liveDraftTimerRef.current = null;
      }
      if (!d || closedRef.current || d.note.archived || !isDirty(d)) {
        publishLiveDraft(id, null);
      } else {
        publishLiveDraft(id, { text: d.text, baseVersion: d.base.version, autosaveStamp: d.base.autosaveStamp });
      }
      lastLivePublishRef.current = Date.now();
    },
    [id]
  );

  // Publish live drafts to same-tab readers, throttled to 100 ms.
  useEffect(() => {
    if (!doc) return;
    if (doc.note.archived || !isDirty(doc)) {
      flushLiveDraft(doc);
      return;
    }
    const elapsed = Date.now() - lastLivePublishRef.current;
    if (elapsed >= 100) {
      flushLiveDraft(doc);
    } else if (liveDraftTimerRef.current === null) {
      liveDraftTimerRef.current = window.setTimeout(() => {
        liveDraftTimerRef.current = null;
        flushLiveDraft(docRef.current);
      }, 100 - elapsed);
    }
  }, [doc?.text, doc?.base.version, doc?.base.autosaveStamp, doc?.base.markdown, doc?.note.archived, flushLiveDraft]);

  useEffect(() => {
    window.addEventListener('pagehide', writeDraft);
    return () => {
      window.removeEventListener('pagehide', writeDraft);
      if (liveDraftTimerRef.current !== null) {
        window.clearTimeout(liveDraftTimerRef.current);
        liveDraftTimerRef.current = null;
      }
      writeDraft();
    };
  }, [writeDraft]);

  // A clean reload replaces the value; keep the reader where they were.
  useEffect(() => {
    if (textareaRef.current) textareaRef.current.scrollTop = scrollTopRef.current;
  }, [doc?.base.version]);

  useEffect(() => {
    raiseFloatingWindow(windowKey);
  }, [windowKey, win.focusSeq]);

  useLayoutEffect(() => {
    setPreview(Boolean(win.preview));
    setCompare(null);
    setTablePickerOpen(false);
  }, [win.previewSeq, win.preview]);

  const focusEditor = useCallback(() => {
    window.requestAnimationFrame(() => {
      const area = textareaRef.current;
      if (searchInput.current === document.activeElement) return;
      if (!previewRef.current && area && area.getClientRects().length > 0) area.focus({ preventScroll: true });
      else rootRef.current?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (win.minimized || focusedSeqRef.current === win.focusSeq || (!doc && !loadError)) return;
    focusedSeqRef.current = win.focusSeq;
    focusEditor();
  }, [win.focusSeq, win.minimized, doc !== null, loadError, focusEditor]);

  // "Restore vN" from compare: load the old text as a draft, asking before it replaces one.
  useEffect(() => {
    const text = win.restoreText;
    const d = docRef.current;
    if (text === undefined || !d) return;
    updateNoteWindow(id, { restoreText: undefined });
    setCompare(null);
    setPreview(false);
    if (isDirty(d) && !sameBody(d.text, text)) setPendingRestore(text);
    else update((cur) => restoreDraft(cur, text));
  }, [id, win.restoreText, doc !== null, update]);

  const write = useCallback(
    async (overwrite = false, automatic = false): Promise<boolean> => {
      const d = docRef.current;
      if (!d || uploads.current.size || sendingRef.current !== null || (d.incoming && !overwrite) || d.note.archived) return false;
      if (automatic && autosaveBlocked(d, uploads.current.size > 0)) return false;
      if (!isDirty(d) && !d.deleted && !overwrite && (automatic || !d.base.autosaveStamp)) return true;
      const sent = d.text;
      sendingRef.current = sent;
      setSaving(true);
      setSaveError(null);
      try {
        const base = d.incoming ?? d.base;
        let note: NoteDetail;
        try {
          note = await saveNote(id, base, sent, automatic);
        } catch (err) {
          // Only the status changed underneath us: not a content conflict, so try once more.
          if (automatic || !(err instanceof NoteConflictError) || err.current.markdown !== base.markdown) throw err;
          note = await saveNote(id, err.current, sent);
        }
        update((cur) => acknowledgeSave(cur, d, note));
        const after = docRef.current;
        if (after && !isDirty(after)) {
          writeStored(draftKey(id), null);
          flushLiveDraft(after);
        }
        if (!automatic) setCompare(null);
        return true;
      } catch (err) {
        if (err instanceof NoteConflictError) update((cur) => applyServer(cur, err.current, null));
        else setSaveError(errorMessage(err));
        return false;
      } finally {
        sendingRef.current = null;
        setSaving(false);
      }
    },
    [id, update, flushLiveDraft]
  );

  const save = useCallback(async (overwrite = false, automatic = false): Promise<boolean> => {
    while (inFlight.current) {
      if (!(await inFlight.current)) return false;
    }
    if (closedRef.current) return false;
    const pending = write(overwrite, automatic);
    inFlight.current = pending;
    try {
      return await pending;
    } finally {
      inFlight.current = null;
    }
  }, [write]);

  const blocked = doc ? autosaveBlocked(doc, uploading) : 'Loading';
  const canAutosave = autosave && !blocked && pendingRestore === null;
  useEffect(() => {
    if (!canAutosave || !dirty || saving || saveError || confirmClose) return;
    return scheduleAutosave(() => void save(false, true));
  }, [canAutosave, dirty, saving, saveError, confirmClose, doc?.text, save]);

  const leaveWindow = () => {
    if (inFloatingWindow(document.activeElement) || document.activeElement === document.body) {
      window.requestAnimationFrame(restoreOutsideFocus);
    }
  };

  const minimize = () => {
    if (canAutosave && dirty) void save(false, true);
    leaveWindow();
    updateNoteWindow(id, { minimized: true });
  };

  const discardAndClose = () => {
    closedRef.current = true;
    if (liveDraftTimerRef.current !== null) {
      window.clearTimeout(liveDraftTimerRef.current);
      liveDraftTimerRef.current = null;
    }
    writeStored(draftKey(id), null);
    publishLiveDraft(id, null);
    closeNoteWindow(id);
    window.requestAnimationFrame(restoreOutsideFocus);
  };

  const requestClose = async () => {
    if (canAutosave && !saveError && (dirty || inFlight.current)) {
      if (!(await save(false, true))) return;
    } else if (inFlight.current && !(await inFlight.current)) return;
    const d = docRef.current;
    if (d && isDirty(d)) {
      // The modal must be visible even when closing from a minimized or background window.
      setConfirmClose(true);
    } else if (d) discardAndClose();
    else {
      // Never loaded: leave any stored draft alone.
      closeNoteWindow(id);
      window.requestAnimationFrame(restoreOutsideFocus);
    }
  };

  const minimizeSeqRef = useRef(win.minimizeSeq);
  useEffect(() => {
    if (minimizeSeqRef.current === win.minimizeSeq) return;
    minimizeSeqRef.current = win.minimizeSeq;
    minimize();
  }, [win.minimizeSeq]);

  const saveAndClose = async () => {
    if (uploads.current.size || sendingRef.current !== null) return;
    setConfirmClose(false);
    if (await save(true) && canCloseAfterSave(docRef.current, uploads.current.size > 0)) discardAndClose();
  };

  const togglePreview = () => {
    setCompare(null);
    setTablePickerOpen(false);
    setPreview((p) => !p);
    focusEditor();
  };

  const closeCompare = () => {
    setCompare(null);
    setTablePickerOpen(false);
    focusEditor();
  };

  const closeTablePicker = useCallback((reason: 'outside' | 'escape') => {
    setTablePickerOpen(false);
    if (reason === 'escape') focusEditor();
  }, [focusEditor]);

  const canFormat = Boolean(doc && !preview && !compare && !doc.note.archived);

  useEffect(() => {
    if (!canFormat) setTablePickerOpen(false);
  }, [canFormat]);

  const runTransform = useCallback(
    (fn: (text: string, start: number, end: number) => TextEdit) => {
      const area = textareaRef.current;
      const d = docRef.current;
      if (!area || !d || d.note.archived) return;
      const edit = fn(area.value, area.selectionStart, area.selectionEnd);
      applyEditToTextarea(area, edit, (text) => update((cur) => editText(cur, text)));
    },
    [update]
  );

  const insertImages = (files: File[]) => {
    const area = textareaRef.current;
    const note = docRef.current?.note;
    if (!canFormat || !area || !note || !files.length) return;
    if (note.domain === 'UNASSIGNED') return notifyError('Move this note into a domain before adding images.');
    const sync = (text: string) => update((d) => editText(d, text));
    for (const file of files) {
      const name = file.name.replace(/[\[\]\r\n|]/g, ' ').slice(0, 150);
      let marker = `![Uploading ${name}…]()`;
      for (let i = 2; area.value.includes(marker) || uploads.current.has(marker); i++) {
        marker = `![Uploading ${name} (${i})…]()`;
      }
      uploads.current.add(marker);
      setUploading(true);
      area.setRangeText(marker, area.selectionStart, area.selectionStart, 'end');
      sync(area.value);
      const finish = (markdown: string) => {
        uploads.current.delete(marker);
        setUploading(uploads.current.size > 0);
        const current = textareaRef.current;
        const d = docRef.current;
        if (!d) return;
        if (d.note.archived || d.note.domain !== note.domain) markdown = '';
        const start = d.text.indexOf(marker);
        if (start < 0) return; // The author removed it during upload.
        const end = start + marker.length;
        if (!current || current.value !== d.text) {
          sync(d.text.slice(0, start) + markdown + d.text.slice(end));
          return;
        }
        // Keep temporary text out of the undo step and preserve edits made in flight.
        current.setRangeText('', start, end, 'preserve');
        if (markdown && document.activeElement === current) {
          const shift = (pos: number) => pos < start ? pos : pos + markdown.length;
          applyEditToTextarea(current, {
            replaceStart: start, replaceEnd: start, insertText: markdown,
            selectionStart: shift(current.selectionStart), selectionEnd: shift(current.selectionEnd),
          }, sync);
        } else {
          current.setRangeText(markdown, start, start, 'preserve');
          sync(current.value);
        }
      };
      void uploadImage(note, file).then(({ markdown }) => finish(markdown), (err) => {
        finish('');
        notifyError(`Image upload failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };

  const runLink = useCallback(async () => {
    let clip: string | null = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        clip = await navigator.clipboard.readText();
      }
    } catch {
      clip = null;
    }
    runTransform((text, start, end) => insertLink(text, start, end, clip));
  }, [runTransform]);

  const runInsertTable = useCallback(
    (cols: number, bodyRows: number) => {
      setTablePickerOpen(false);
      runTransform((text, start, end) => insertTable(text, start, end, cols, bodyRows));
    },
    [runTransform]
  );

  const focusSearch = () => {
    searchInput.current?.focus({ preventScroll: true });
    searchInput.current?.select();
  };

  const openSearch = () => {
    setCompare(null);
    setTablePickerOpen(false);
    setSearchOpen(true);
    focusSearch();
  };

  useLayoutEffect(() => {
    if (searchOpen) focusSearch();
  }, [searchOpen]);

  const closeSearch = () => {
    setSearchOpen(false);
    focusEditor();
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || confirmClose || pendingRestore !== null) return;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (!e.shiftKey && ((mod && !e.altKey && e.code === 'KeyF') || (!mod && e.altKey && e.code === 'Slash'))) {
      openSearch();
    } else if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyS') void save();
    else if (mod && !e.altKey && !e.shiftKey && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
      void save().then((ok) => ok && minimize());
    } else if (!mod && !e.altKey && !e.shiftKey && e.code === 'Escape') {
      if (searchOpen) closeSearch();
      else if (tablePickerOpen) closeTablePicker('escape');
      else if (compare) closeCompare();
      else restoreOutsideFocus();
    } else if (!mod && e.altKey && e.shiftKey && e.code === 'KeyP') togglePreview();
    else if (!mod && e.altKey && e.shiftKey && e.code === 'KeyM') minimize();
    else if (!mod && e.altKey && e.shiftKey && e.code === 'KeyW') requestClose();
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyB') runTransform(toggleBold);
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyI') runTransform(toggleItalic);
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyC') runTransform(toggleCode);
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyK') void runLink();
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyG') imagePicker.current?.click();
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyT') setTablePickerOpen((o) => !o);
    else if (canFormat && !mod && e.altKey && e.shiftKey && e.code === 'KeyX') runTransform(toggleTaskList);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const title = doc?.note.title ?? id;
  const state = !doc
    ? { label: loadError ? 'Load failed' : 'Loading…', color: loadError ? t.red : t.textMuted }
    : saving
    ? { label: 'Saving…', color: t.blue }
    : saveError
    ? { label: 'Save failed', color: t.red }
    : dirty
    ? { label: '● Unsaved', color: t.yellow }
    : { label: `${doc.base.autosaveStamp ? 'Autosaved' : 'Saved'} v${revisionKey(doc.base)}`, color: t.textMuted };

  const iconButton = 'p-1 rounded niu-hover-surface shrink-0';
  const banner = (color: string, children: ReactNode) => (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 px-3 py-1 shrink-0 text-[11px]"
      style={{ backgroundColor: `${color}1c`, color: t.textPrimary, borderBottom: `1px solid ${color}55` }}
    >
      {children}
    </div>
  );
  const bannerButton = (label: string, onClick: () => void) => (
    <button
      type="button"
      className="px-1.5 py-0.5 rounded niu-hover-surface"
      style={{ border: `1px solid ${t.border}` }}
      onClick={onClick}
    >
      {label}
    </button>
  );

  const comparing =
    doc && compare === 'incoming' && doc.incoming
      ? { old: doc.incoming.markdown, from: `v${revisionKey(doc.incoming)} (on disk)`, to: 'your draft' }
      : doc && compare === 'updated' && doc.updatedFrom
      ? { old: doc.updatedFrom.markdown, from: `v${revisionKey(doc.updatedFrom)}`, to: `v${revisionKey(doc.base)}` }
      : null;

  const searching = searchOpen && !comparing && !win.minimized;
  const text = searching ? doc?.text : undefined;
  useLayoutEffect(() => {
    if (!searching || !query || text === undefined) {
      setMatches((prev) => prev.length ? [] : prev);
      return;
    }
    const pattern = searchPattern(query, caseSensitive, true);
    setMatchIndex(0);
    if (preview && previewRef.current) {
      const ranges = findTextRanges(previewRef.current, pattern).slice(0, SEARCH_LIMIT);
      setMatches(ranges);
      return highlightRanges(MATCH, ranges);
    }
    const offsets = [];
    for (const match of text.matchAll(pattern)) {
      offsets.push({ start: match.index, end: match.index + match[0].length });
      if (offsets.length === SEARCH_LIMIT) break;
    }
    setMatches(offsets);
  }, [searching, query, caseSensitive, preview, text]);

  useLayoutEffect(() => {
    const activeMatch = matches[matchIndex];
    if (!searching || activeMatch === undefined) return;
    if ('start' in activeMatch) {
      const area = textareaRef.current;
      // A rescan while typing in the editor must leave the caret alone.
      if (area && document.activeElement !== area) selectMatch(area, activeMatch.start, activeMatch.end);
    } else if (previewRef.current) {
      scrollRangeIntoView(activeMatch, previewRef.current);
      return highlightRanges(ACTIVE, [activeMatch]);
    }
  }, [searching, matches, matchIndex]);

  const stepMatch = (delta: number) => {
    searchInput.current?.focus({ preventScroll: true });
    if (matches.length) setMatchIndex((i) => (i + delta + matches.length) % matches.length);
  };
  const light = isLightTheme(t);

  const modalButton = 'px-3 py-1 rounded niu-hover-surface';
  const dialog = (heading: string, body: string, buttons: ReactNode, onCancel: () => void) =>
    createPortal(
      <Modal onClose={onCancel} ariaLabel={heading}>
        <div
          data-note-window=""
          className="w-full max-w-sm rounded-xl p-4 space-y-3 font-mono text-[12px]"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
        >
          <div className="font-semibold">{heading}</div>
          <div style={{ color: t.textSecondary }}>{body}</div>
          <div className="flex justify-end gap-2">{buttons}</div>
        </div>
      </Modal>,
      document.body
    );

  return (
    <>
      <FloatingWindowFrame
        windowKey={windowKey}
        dataNoteWindowId={id}
        storageKey={noteGeomKey(id)}
        lastGeomStorageKey={LAST_NOTE_GEOM_KEY}
        bounds={NOTE_GEOM_BOUNDS}
        vp={vp}
        cascade={cascade}
        restored={restored}
        minimized={win.minimized}
        t={t}
        ariaLabel={`Editing ${title}`}
        icon={<SquarePen className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />}
        title={title}
        titleTooltip={doc?.note.relPath}
        titleSuffix={
          doc && (saving || saveError || dirty) ? (
            <span style={{ color: t.textMuted }}> · v{revisionKey(doc.base)}</span>
          ) : undefined
        }
        badge={state.label}
        badgeColor={state.color}
        headerActions={
          <>
            <button
              type="button"
              className={iconButton}
              style={{ color: searchOpen ? t.blue : t.textSecondary }}
              aria-pressed={searchOpen}
              aria-label="Find in note"
              title="Find in note (Ctrl+F / Alt+/)"
              onClick={searchOpen ? closeSearch : openSearch}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              className={iconButton}
              style={{ color: preview ? t.blue : t.textSecondary }}
              aria-pressed={preview}
              aria-label="Preview"
              title="Preview (Alt+Shift+P)"
              onClick={togglePreview}
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          </>
        }
        dockIcon={<SquarePen className="w-3 h-3 shrink-0" style={{ color: t.textSecondary }} />}
        dockTitle={dirty ? `${title} (unsaved)` : title}
        dockExtra={
          <>
            {dirty && <span style={{ color: t.yellow }}>●</span>}
            {doc?.incoming && <span style={{ color: t.yellow }}>!</span>}
          </>
        }
        minimizeTitle="Minimize (Alt+Shift+M)"
        closeTitle="Close (Alt+Shift+W)"
        rootRef={rootRef}
        onKeyDown={onKeyDown}
        onDragStartCapture={(e) => {
          if (!isLocal(doc?.note.domain, activeDomain)) e.preventDefault();
        }}
        onMinimize={minimize}
        onRestore={() => openNoteEditor(id)}
        onClose={requestClose}
      >

        {canFormat && !comparing && (
          <>
            <input type="file" hidden multiple ref={imagePicker} accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => {
                textareaRef.current?.focus();
                insertImages(Array.from(e.currentTarget.files ?? []));
                e.currentTarget.value = '';
              }} />
            <EditorToolbar
              autosave={autosave}
              blocked={blocked}
              onAutosave={(enabled) => {
                setAutosave(enabled);
                writeStored(AUTOSAVE_KEY, enabled);
              }}
              onImage={() => imagePicker.current?.click()}
              t={t}
              tablePickerOpen={tablePickerOpen}
              onToggleTablePicker={() => setTablePickerOpen((o) => !o)}
              onCloseTablePicker={closeTablePicker}
              onBold={() => runTransform(toggleBold)}
              onItalic={() => runTransform(toggleItalic)}
              onCode={() => runTransform(toggleCode)}
              onLink={() => void runLink()}
              onInsertTable={runInsertTable}
              onTaskList={() => runTransform(toggleTaskList)}
            />
          </>
        )}

        {doc?.incoming &&
          banner(
            t.yellow,
            <>
              <span>
                ! Changed on disk (v{revisionKey(doc.incoming)}, {doc.incoming.author})
              </span>
              {bannerButton('Compare', () => setCompare('incoming'))}
              {/* Rebase only: the text stays, and the next Save replaces the newer version. */}
              {bannerButton('Keep mine', () => {
                update(keepMine);
                setCompare(null);
                focusEditor();
              })}
              {bannerButton('Discard', () => {
                update((d) => (d.incoming ? freshDoc(d.incoming) : d));
                writeStored(draftKey(id), null);
                publishLiveDraft(id, null);
                setCompare(null);
                focusEditor();
              })}
            </>
          )}
        {doc?.updatedFrom &&
          !doc.incoming &&
          banner(
            t.blue,
            <>
              <span>Updated to v{revisionKey(doc.base)}</span>
              {bannerButton('View changes', () => setCompare('updated'))}
              {bannerButton('Dismiss', () => {
                update((d) => ({ ...d, updatedFrom: null }));
                setCompare(null);
                focusEditor();
              })}
            </>
          )}
        {doc?.deleted && banner(t.red, <span>Deleted on disk. Save will recreate it.</span>)}
        {doc?.note.archived && banner(t.yellow, <span>Archived. Restore it to edit or save.</span>)}
        {saveError &&
          banner(
            t.red,
            <>
              <span className="min-w-0 break-words">Save failed: {saveError}</span>
              {bannerButton('Retry', () => void save())}
            </>
          )}

        {searching && (
          <div className="relative shrink-0 h-9">
            <style>{`
              ::highlight(${MATCH}) { background-color: ${light ? '#fde68a' : '#5c4d1a'} }
              ::highlight(${ACTIVE}) { background-color: ${light ? '#fb923c' : '#a85a00'} }
            `}</style>
            <TerminalSearchBar
              inputRef={searchInput}
              label="Find in note"
              direction="top-down"
              query={query}
              results={{ index: matches.length ? matchIndex : -1, count: matches.length }}
              caseSensitive={caseSensitive}
              screenOnly={false}
              limit={SEARCH_LIMIT}
              background={t.bgChrome}
              foreground={t.textPrimary}
              onQueryChange={setQuery}
              onToggleCase={() => setCaseSensitive((v) => !v)}
              onOlder={() => stepMatch(-1)}
              onNewer={() => stepMatch(1)}
              onClose={closeSearch}
            />
          </div>
        )}
        <div className="relative flex-1 min-h-0" style={{ backgroundColor: t.bgPty }}>
          {!doc ? (
            <div className="p-3 text-[12px]" style={{ color: loadError ? t.red : t.textMuted }}>
              {loadError ?? 'Loading…'}{' '}
              {loadError && (
                <button type="button" className="underline" onClick={() => void load()}>
                  Retry
                </button>
              )}
            </div>
          ) : (
            <>
              <textarea
                ref={textareaRef}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files).filter((file) => file.type.startsWith('image/'));
                  if (!files.length) return;
                  e.preventDefault();
                  const plain = e.clipboardData.getData('text/plain');
                  if (plain) runTransform((_, start, end) => mixedPasteText(plain, start, end));
                  insertImages(files);
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!e.dataTransfer.files.length) return;
                  e.preventDefault();
                  e.currentTarget.focus();
                  insertImages(Array.from(e.dataTransfer.files));
                }}
                value={doc.text}
                readOnly={doc.note.archived}
                onChange={(e) => {
                  setSaveError(null);
                  const text = e.target.value;
                  update((d) => editText(d, text));
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Tab' &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey &&
                    !e.nativeEvent.isComposing &&
                    !doc.note.archived
                  ) {
                    const nav = navigateTableCell(
                      e.currentTarget.value,
                      e.currentTarget.selectionStart,
                      e.shiftKey ? 'prev' : 'next'
                    );
                    if (nav) {
                      e.preventDefault();
                      e.currentTarget.setSelectionRange(nav.selectionStart, nav.selectionEnd);
                    }
                  }
                }}
                onScroll={(e) => (scrollTopRef.current = e.currentTarget.scrollTop)}
                spellCheck={false}
                aria-label={`Markdown source of ${title}`}
                className={`w-full h-full resize-none p-3 outline-none ${preview || comparing ? 'hidden' : 'block'}`}
                style={{ backgroundColor: t.bgPty, color: t.textPrimary, fontFamily, fontSize }}
              />
              {preview && !comparing && (
                <div ref={previewRef} className="h-full overflow-auto p-3" style={{ color: t.textPrimary, fontSize }}>
                  <Markdown {...noteImages(doc.note.domain, doc.note.relPath)} text={doc.text} t={t}
                    onWikilink={target => {
                      const domain = doc.note.domain === 'UNASSIGNED' ? activeDomain : doc.note.domain;
                      void fetchNoteTree(domain).then(tree => {
                        const hit = resolveWikilink(target, [...tree.notes, ...tree.archived].filter(n => isLocal(n.domain, domain)));
                        if (hit) openNoteEditor(hit.id);
                        else notifyError(`Missing note “${target}”`);
                      }).catch(() => notifyError('Could not load linked note'));
                    }} />
                </div>
              )}
              {comparing && (
                <DiffPanel
                  oldText={comparing.old}
                  newText={doc.text}
                  t={t}
                  header={
                    <>
                      <span>
                        {comparing.from} ⇄ {comparing.to}
                      </span>
                      <span className="flex-1" />
                      {bannerButton('Back to editor', closeCompare)}
                    </>
                  }
                />
              )}
            </>
          )}
        </div>

        <div
          className="flex items-center justify-between gap-2 px-3 py-1 shrink-0 text-[11px]"
          style={{ borderTop: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
        >
          <span style={{ color: draftFailed ? t.red : undefined }}>
            {draftFailed ? 'Draft could not be stored in this browser' : dirty ? 'draft kept locally' : ''}
          </span>
          {doc?.incoming ? (
            <span style={{ color: t.yellow }}>Choose Keep mine or Discard to continue</span>
          ) : (
            <button
              type="button"
              className="px-2.5 py-0.5 rounded niu-hover-surface disabled:opacity-40"
              style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
              disabled={saving || uploading || Boolean(doc?.note.archived) || !(dirty || doc?.deleted || doc?.base.autosaveStamp)}
              // Keep the cursor in the editor: a button that disables itself would drop focus.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void save()}
            >
              Save <span style={{ color: t.textMuted }}>Ctrl+S</span>
            </button>
          )}
        </div>

      </FloatingWindowFrame>

      {confirmClose &&
        dialog(
          'Unsaved changes',
          doc?.incoming
            ? `"${title}" changed on disk (v${revisionKey(doc.incoming)}). Saving replaces that version.`
            : `Save your changes to "${title}" before closing?`,
          <>
            <button type="button" className={modalButton} onClick={() => setConfirmClose(false)}>
              Cancel
            </button>
            <button type="button" className={modalButton} style={{ color: t.red }} onClick={discardAndClose}>
              Discard
            </button>
            <button
              type="button"
              className={modalButton}
              style={{ border: `1px solid ${t.blue}`, color: t.blue }}
              disabled={uploading || saving}
              onClick={() => void saveAndClose()}
            >
              {uploading ? 'Uploading images…' : saving ? 'Saving…' : doc?.incoming ? `Overwrite v${revisionKey(doc.incoming)}` : 'Save'}
            </button>
          </>,
          () => setConfirmClose(false)
        )}

      {pendingRestore !== null &&
        dialog(
          'Replace unsaved draft?',
          `Restoring an old revision replaces your unsaved changes to "${title}".`,
          <>
            <button type="button" className={modalButton} onClick={() => setPendingRestore(null)}>
              Keep draft
            </button>
            <button
              type="button"
              className={modalButton}
              style={{ border: `1px solid ${t.red}`, color: t.red }}
              onClick={() => {
                update((d) => restoreDraft(d, pendingRestore));
                setPendingRestore(null);
              }}
            >
              Replace
            </button>
          </>,
          () => setPendingRestore(null)
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Layer
// ---------------------------------------------------------------------------

/** Floating note editors. Mounted at the App root so they survive view, session and nav switches. */
export function NoteWindowLayer({ activeDomain, sessionId, notifyError, t, fontSize, fontFamily }: { activeDomain: DomainName; sessionId?: string; notifyError: WindowProps['notifyError']; t: ThemeTokens; fontSize: number; fontFamily: string }) {
  const windows = useNoteWindows();
  const [vp, setVp] = useState<Size>(getViewportSize);
  const [ready, setReady] = useState(false);
  const restoredRef = useRef(new Set<string>());
  const didRestore = useRef(false);
  const windowsRef = useRef(windows);
  windowsRef.current = windows;

  // Reopen the windows of the last page load, then start recording changes.
  useEffect(() => {
    if (!didRestore.current) {
      didRestore.current = true;
      const saved = readStored<Array<{ id: string; minimized: boolean }>>(OPEN_KEY);
      for (const w of Array.isArray(saved) ? saved : []) {
        if (windowsRef.current.some((open) => open.id === w.id)) continue;
        restoredRef.current.add(w.id);
        openNoteEditor(w.id);
        if (w.minimized) updateNoteWindow(w.id, { minimized: true });
      }
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    writeStored(
      OPEN_KEY,
      windows.map((w) => ({ id: w.id, minimized: w.minimized }))
    );
    for (const id of restoredRef.current) {
      if (!windows.some((w) => w.id === id)) restoredRef.current.delete(id);
    }
  }, [windows, ready]);

  useEffect(() => {
    const onResize = () => setVp(getViewportSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const stopFocusTracking = ensureFocusTracking();
    const unregisterMinimize = registerMinimizeAllHandler('notes', requestMinimizeVisibleNotes);

    // Alt+Shift+E: jump between the top editor and wherever the user was.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyE')) return;
      if (windowsRef.current.length === 0 || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (inFloatingWindow(document.activeElement)) {
        restoreOutsideFocus();
        return;
      }
      const open = windowsRef.current;
      const stack = getFloatingWindowStack();
      const rank = (w: NoteWindowState) => stack.indexOf(noteWindowKey(w.id)) + (w.minimized ? -1000 : 0);
      openNoteEditor([...open].sort((a, b) => rank(b) - rank(a))[0].id);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      stopFocusTracking();
      unregisterMinimize();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  // Above the Quake terminal (34-35), below Settings (40), modals and menus (50+).
  return (
    <>
      <div className="fixed inset-0 pointer-events-none">
        {windows.map((w, i) => (
          <NoteWindow
            key={w.id}
            activeDomain={activeDomain}
            sessionId={sessionId}
            win={w}
            t={t}
            fontSize={fontSize}
            notifyError={notifyError}
            fontFamily={fontFamily}
            vp={vp}
            cascade={i}
            restored={restoredRef.current.has(w.id)}
          />
        ))}
      </div>
      <div
        id="niu-floating-dock"
        ref={registerDockElement}
        className="fixed right-2 bottom-10 flex flex-col items-end gap-1.5 max-w-[calc(100%-1rem)] pointer-events-none"
        style={{ zIndex: 39 }}
      />
    </>
  );
}
