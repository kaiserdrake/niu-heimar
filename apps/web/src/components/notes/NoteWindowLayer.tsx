import type { DomainName } from '../../types';
import { isLocal } from './noteRows';
import { clampGeom, dragGeom, initialGeom, type Geom, type Size } from '../../lib/noteGeometry';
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
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Eye, Maximize2, Minimize2, Minus, SquarePen, X } from 'lucide-react';
import { errorMessage } from '../../api';
import {
  closeNoteWindow,
  openNoteEditor,
  publishLiveDraft,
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
import type { ThemeTokens } from '../../theme';
import { Modal } from '../Modal';
import { EditorToolbar } from './EditorToolbar';
import { Markdown } from './Markdown';
import { DiffPanel } from './NoteCompare';

const AUTOSAVE_KEY = 'niu:noteAutosave';
const OPEN_KEY = 'niu:noteWindows';
const draftKey = (id: string) => `niu:noteDraft:${id}`;
const geomKey = (id: string) => `niu:noteGeom:${id}`;

const LAST_GEOM_KEY = 'niu:lastNoteGeom';
const FULLSCREEN_BELOW = 700;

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
// Focus: remember where the user was outside the note windows.
// ---------------------------------------------------------------------------

const outsideFocus: HTMLElement[] = [];

function rememberFocus(el: EventTarget | null): void {
  if (!(el instanceof HTMLElement) || el === document.body || el.closest('[data-note-window]')) return;
  const at = outsideFocus.indexOf(el);
  if (at >= 0) outsideFocus.splice(at, 1);
  outsideFocus.push(el);
  if (outsideFocus.length > 8) outsideFocus.shift();
}

function restoreFocus(): void {
  for (let i = outsideFocus.length - 1; i >= 0; i--) {
    const el = outsideFocus[i];
    if (el.isConnected && el.getClientRects().length > 0) {
      el.focus({ preventScroll: true });
      if (document.activeElement === el) return;
    }
  }
  (document.activeElement as HTMLElement | null)?.blur();
}

const inNoteWindow = (el: Element | null) => Boolean(el?.closest('[data-note-window]'));

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** The root is scaled with CSS zoom, so pointer and window sizes must be divided by it. */
function getZoom(): number {
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

const viewportSize = (): Size => ({ w: window.innerWidth / getZoom(), h: window.innerHeight / getZoom() });

const HANDLES: Array<[string, CSSProperties]> = [
  ['n', { top: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['s', { bottom: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['w', { left: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['e', { right: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['nw', { left: -4, top: -4, width: 12, height: 12, cursor: 'nwse-resize' }],
  ['ne', { right: -4, top: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['sw', { left: -4, bottom: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['se', { right: -4, bottom: -4, width: 14, height: 14, cursor: 'nwse-resize' }],
];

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
  z: number;
  cascade: number;
  /** Reopened after a page reload: must not steal focus. */
  restored: boolean;
  dock: HTMLElement | null;
  onRaise: (id: string) => void;
}

function NoteWindow({ activeDomain, sessionId, notifyError, win, t, fontSize, fontFamily, vp, z, cascade, restored: restoredProp, dock, onRaise }: WindowProps) {
  const { id } = win;
  const [restored] = useState(restoredProp);
  const [doc, setDocState] = useState<Doc | null>(null);
  const docRef = useRef<Doc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autosave, setAutosave] = useState(() => readStored<boolean>(AUTOSAVE_KEY) === true);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftFailed, setDraftFailed] = useState(false);
  const [preview, setPreview] = useState(false);
  const [compare, setCompare] = useState<'incoming' | 'updated' | null>(null);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  // A freshly opened first window goes where the user last put the editor, whichever note that was.
  // Restored and additional windows keep their own place so they don't stack on each other.
  const [geom, setGeom] = useState<Geom>(() => {
    const last = !restoredProp && cascade === 0 ? readStored<Geom>(LAST_GEOM_KEY) : null;
    return initialGeom(last ?? readStored<Geom>(geomKey(id)), cascade, vp);
  });
  const sendingRef = useRef<string | null>(null);
  const closedRef = useRef(false);
  const focusedSeqRef = useRef(restored ? win.focusSeq : 0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const uploads = useRef(new Set<string>());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollTopRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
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
      dragCleanupRef.current?.();
    };
  }, [writeDraft]);

  useEffect(() => {
    writeStored(geomKey(id), geom);
  }, [id, geom]);

  // A clean reload replaces the value; keep the reader where they were.
  useEffect(() => {
    if (textareaRef.current) textareaRef.current.scrollTop = scrollTopRef.current;
  }, [doc?.base.version]);

  useEffect(() => {
    onRaise(id);
  }, [id, win.focusSeq, onRaise]);

  const focusEditor = useCallback(() => {
    window.requestAnimationFrame(() => {
      const area = textareaRef.current;
      if (area && area.getClientRects().length > 0) area.focus({ preventScroll: true });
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
    if (inNoteWindow(document.activeElement) || document.activeElement === document.body) {
      window.requestAnimationFrame(restoreFocus);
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
    window.requestAnimationFrame(restoreFocus);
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
      window.requestAnimationFrame(restoreFocus);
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

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || confirmClose || pendingRestore !== null) return;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyS') void save();
    else if (mod && !e.altKey && !e.shiftKey && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
      void save().then((ok) => ok && minimize());
    } else if (!mod && !e.altKey && !e.shiftKey && e.code === 'Escape') {
      if (tablePickerOpen) closeTablePicker('escape');
      else if (compare) closeCompare();
      else restoreFocus();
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

  const fullscreen = vp.w < FULLSCREEN_BELOW;
  const filled = fullscreen || geom.max;
  const shown = filled ? { ...geom, x: 0, y: 0, w: vp.w, h: vp.h } : clampGeom(geom, vp);

  const toggleMax = () => {
    const next = { ...geom, max: !geom.max };
    writeStored(LAST_GEOM_KEY, next);
    setGeom(next);
  };

  const startDrag = (dir: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || filled || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const start = shown;
    const zoom = getZoom();
    let moved: Geom | undefined;
    const move = (ev: PointerEvent) => {
      moved = dragGeom(start, dir, (ev.clientX - origin.x) / zoom, (ev.clientY - origin.y) / zoom, vp);
      setGeom(moved);
    };
    const stop = () => {
      if (moved) writeStored(LAST_GEOM_KEY, moved);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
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
      <div
        ref={rootRef}
        onDragStartCapture={(e) => { if (!isLocal(doc?.note.domain, activeDomain)) e.preventDefault(); }}
        data-note-window={id}
        role="dialog"
        aria-label={`Editing ${title}`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onPointerDownCapture={() => onRaise(id)}
        onFocusCapture={() => onRaise(id)}
        className={`absolute flex-col pointer-events-auto shadow-2xl outline-none font-mono ${filled ? '' : 'rounded-lg'} ${
          win.minimized ? 'hidden' : 'flex'
        }`}
        style={{
          left: shown.x,
          top: shown.y,
          width: shown.w,
          height: shown.h,
          zIndex: z,
          backgroundColor: t.bgChrome,
          border: `1px solid ${t.border}`,
        }}
      >
        <div
          className={`flex items-center gap-2 px-2 h-8 shrink-0 select-none ${filled ? '' : 'cursor-move'}`}
          style={{ borderBottom: `1px solid ${t.border}`, touchAction: 'none' }}
          onPointerDown={startDrag('move')}
          onDoubleClick={(e) => {
            if (!fullscreen && !(e.target as HTMLElement).closest('button')) toggleMax();
          }}
        >
          <SquarePen className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />
          <span className="truncate text-[12px]" style={{ color: t.textPrimary }} title={doc?.note.relPath}>
            {title}
            {/* The "Saved vN" state already names the version. */}
            {doc && (saving || saveError || dirty) && <span style={{ color: t.textMuted }}> · v{revisionKey(doc.base)}</span>}
          </span>
          <span className="text-[11px] whitespace-nowrap" style={{ color: state.color }}>
            {state.label}
          </span>
          <span className="flex-1" />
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
          <button
            type="button"
            className={iconButton}
            style={{ color: t.textSecondary }}
            aria-label="Minimize"
            title="Minimize (Alt+Shift+M)"
            onClick={minimize}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          {!fullscreen && (
            <button
              type="button"
              className={iconButton}
              style={{ color: t.textSecondary }}
              aria-label={geom.max ? 'Restore size' : 'Maximize'}
              title={geom.max ? 'Restore size' : 'Maximize'}
              onClick={toggleMax}
            >
              {geom.max ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            className={iconButton}
            style={{ color: t.textSecondary }}
            aria-label="Close"
            title="Close (Alt+Shift+W)"
            onClick={requestClose}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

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
                <div className="h-full overflow-auto p-3" style={{ color: t.textPrimary, fontSize }}>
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

        {!filled &&
          HANDLES.map(([dir, style]) => (
            <div key={dir} className="absolute" style={{ ...style, touchAction: 'none' }} onPointerDown={startDrag(dir)} />
          ))}
        {!filled && (
          <span className="absolute right-0.5 bottom-0 text-[9px] pointer-events-none" style={{ color: t.textMuted }}>
            ◢
          </span>
        )}
      </div>

      {win.minimized &&
        dock &&
        createPortal(
          <button
            type="button"
            data-note-window={id}
            className="pointer-events-auto flex items-center gap-1.5 max-w-[14rem] px-2.5 py-1 rounded-lg shadow-xl font-mono text-[11px]"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
            title={dirty ? `${title} (unsaved)` : title}
            onClick={() => openNoteEditor(id)}
          >
            <SquarePen className="w-3 h-3 shrink-0" style={{ color: t.textSecondary }} />
            <span className="truncate">{title}</span>
            {dirty && <span style={{ color: t.yellow }}>●</span>}
            {doc?.incoming && <span style={{ color: t.yellow }}>!</span>}
          </button>,
          dock
        )}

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
  const [vp, setVp] = useState<Size>(viewportSize);
  const [stack, setStack] = useState<string[]>([]);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const [ready, setReady] = useState(false);
  const restoredRef = useRef(new Set<string>());
  const didRestore = useRef(false);
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const stackRef = useRef(stack);
  stackRef.current = stack;

  const raise = useCallback((id: string) => {
    setStack((s) => (s[s.length - 1] === id ? s : [...s.filter((x) => x !== id), id]));
  }, []);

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
    const onResize = () => setVp(viewportSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    rememberFocus(document.activeElement);
    const onFocusIn = (e: FocusEvent) => rememberFocus(e.target);

    // Alt+Shift+E: jump between the top editor and wherever the user was.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyE')) return;
      if (windowsRef.current.length === 0 || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (inNoteWindow(document.activeElement)) {
        restoreFocus();
        return;
      }
      const open = windowsRef.current;
      const rank = (w: NoteWindowState) => stackRef.current.indexOf(w.id) + (w.minimized ? -1000 : 0);
      openNoteEditor([...open].sort((a, b) => rank(b) - rank(a))[0].id);
    };

    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  // Above the Quake terminal (34-35), below Settings (40), modals and menus (50+).
  return (
    <>
      <div className="fixed inset-0 pointer-events-none" style={{ zIndex: 38 }}>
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
            z={stack.indexOf(w.id) + 1}
            cascade={i}
            restored={restoredRef.current.has(w.id)}
            dock={dock}
            onRaise={raise}
          />
        ))}
      </div>
      <div
        ref={setDock}
        className="fixed right-2 bottom-10 flex flex-wrap justify-end gap-1.5 max-w-[calc(100%-1rem)] pointer-events-none"
        style={{ zIndex: 39 }}
      />
    </>
  );
}
