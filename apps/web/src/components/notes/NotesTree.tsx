import { SidebarSearch, useSidebarToolbar } from '../SidebarSearch';
import { useSessionFilter } from '../../lib/sessionFilters';
import { isProjectProposalPath, isProtectedWikiFolder, isWikiNote, isWikiRoot, noteLink } from '../../lib/noteImages';
import { revisionKey, canCompare } from '../../lib/noteAutosave';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Bookmark, CheckCheck, ChevronDown, ChevronRight, Loader2, MoreHorizontal, Pencil, Plus, X } from 'lucide-react';
import type { ThemePalette, ThemeTokens } from '../../theme';
import type { DomainName, ProposalStatus } from '../../types';
import {
  closeNoteWindow,
  hasUnsavedDraft,
  openNoteEditor,
  subscribeNoteEvents,
  useNoteWindows,
} from '../../lib/noteWindows';
import {
  archiveNote,
  createNote,
  createFolder,
  deleteNoteToTrash,
  deleteFolder,
  renameFolder,
  moveNote,
  fetchMemoryStaleness,
  fetchNoteTree,
  NoteConflictError,
  readSession,
  restoreNote,
  searchNotes,
  setNoteStatus,
  uploadNoteFile,
  type MemoryType,
  type NoteStaleness,
  type NoteDetail,
  type NoteSummary,
  type NoteTree,
} from '../../lib/vaultApi';
import { removeBookmarkedNote, setPrimaryBookmarkedNote, toggleBookmarkedNote, useBookmarkedNotes, usePrimaryBookmarkedNote } from '../../lib/noteBookmark';
import { copyTextToClipboard } from '../../lib/clipboard';
import { TerminalContextMenu, type TerminalContextMenuGroup } from '../TerminalContextMenu';
import { Modal } from '../Modal';
import { buildRows, isLocal, mergeTrees, type MergedTree, inScope, noteFolder, type Row } from './noteRows';
import { ALL_DOMAINS, effectiveDomains, effectiveScope, loadView, saveView, sameDomains, type NotesSurface, type ViewState } from '../../lib/notesView';
import {
  deleteNoteBody, emptyKind, isMenuKey, emptyMessage, isRestricted, loadState, membershipContext, resultAnnouncement,
  domainOptions, resetFilters, scopeOptions, secondaryText, showEverything, archivedLabel, ARCHIVE_NO_HEARTBEAT,
} from '../../lib/notesViewModel';
import { NotesViewMenu } from './NotesViewMenu';
import { NotesFilterChips } from './NotesFilterChips';
import { NotesRecovery } from './NotesRecovery';
import { NotesNotice } from './NotesNotice';
import { NotesSyncStatus } from './NotesSyncStatus';
import { useConfirm, type AskConfirm } from '../../lib/useConfirm';
import type { ToastItem } from '../Toast';

// ----------------------------------------------------------------------------
// Status colours
// ----------------------------------------------------------------------------

const STATUS_LABEL: Record<ProposalStatus, string> = {
  draft: 'DRAFT',
  review: 'REVIEW',
  approved: 'APPROVED',
  changes_requested: 'CHANGES',
  rejected: 'REJECTED',
  evergreen: 'EVERGREEN',
};

export function noteStatusStyle(status: ProposalStatus, t: ThemePalette) {
  const color = {
    draft: t.cyan,
    review: t.yellow,
    approved: t.green,
    changes_requested: t.yellow,
    rejected: t.red,
    evergreen: t.purple,
  }[status];
  return { color, outline: status === 'changes_requested' };
}

export function MemoryTypeChip({ type, t }: { type: MemoryType; t: ThemePalette }) {
  const color = { gotcha: t.yellow, module: t.cyan, adr: t.purple, invariant: t.blue, spec: t.textMuted }[type];
  return (
    <span className="shrink-0 rounded px-1 font-mono text-[9px]" style={{ color, backgroundColor: `${color}20` }}>
      {type}
    </span>
  );
}

export function staleLabel(info?: NoteStaleness) {
  if (info?.stale !== true) return undefined;
  const count = info.commitsBehind;
  return count == null ? 'Stale: verify in code' : `Stale: ${count} commit${count === 1 ? '' : 's'} behind`;
}

type StalenessMap = Record<string, NoteStaleness>;

// Share one project result while a tree or reader is mounted. A fresh tree refreshes both.
const memoryCache = new Map<string, {
  data?: StalenessMap;
  request?: Promise<StalenessMap>;
  listeners: Set<(data: StalenessMap) => void>;
}>();

export function useMemoryStaleness(
  domain: DomainName | undefined, projectId?: string | null, sessionId?: string, tree?: MergedTree,
) {
  const key = JSON.stringify([domain, projectId, sessionId]);
  const [result, setResult] = useState<{ key: string; data: StalenessMap }>();
  useEffect(() => {
    if (!domain || !projectId) return;
    let entry = memoryCache.get(key);
    if (!entry) {
      entry = { listeners: new Set() };
      memoryCache.set(key, entry);
    }
    const update = (data: StalenessMap) => setResult({ key, data });
    entry.listeners.add(update);
    if (entry.data) update(entry.data);
    const refresh = () => {
      if (entry.request || (!tree && entry.data)) return;
      const request = fetchMemoryStaleness(domain, projectId, sessionId);
      entry.request = request;
      void request.then(data => {
        if (entry.request !== request) return;
        entry.data = data;
        entry.request = undefined;
        entry.listeners.forEach(listener => listener(data));
      });
    };
    const idle = typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(refresh, { timeout: 1000 })
      : undefined;
    const timer = idle === undefined ? window.setTimeout(refresh, 150) : undefined;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
      entry.listeners.delete(update);
      if (!entry.listeners.size) memoryCache.delete(key);
    };
  }, [key, domain, projectId, sessionId, tree]);
  return result?.key === key ? result.data : undefined;
}

export function NoteStatusChip({ status, t }: { status: ProposalStatus; t: ThemePalette }) {
  const { color, outline } = noteStatusStyle(status, t);
  return (
    <span
      className="text-[9px] font-mono px-1 rounded shrink-0"
      style={{
        backgroundColor: outline ? 'transparent' : `${color}24`,
        border: `1px solid ${outline ? color : 'transparent'}`,
        color,
      }}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

// ----------------------------------------------------------------------------
// Archive
// ----------------------------------------------------------------------------

/** Archives a proposal and closes its editor. Returns null when nothing was moved. */
export async function archiveProposal(
  note: NoteSummary,
  notify: (message: string, kind?: ToastItem['kind']) => void,
  confirm: AskConfirm
): Promise<NoteDetail | null> {
  const unsaved = () => {
    if (!hasUnsavedDraft(note.id)) return false;
    notify(`${note.title} has an unsaved draft. Save or discard it before archiving.`, 'error');
    return true;
  };
  if (unsaved()) return null;
  if (!note.syncRunning) {
    const ok = await confirm({ title: `Archive “${note.title}”?`, paths: [note.relPath], detail: ARCHIVE_NO_HEARTBEAT, confirmLabel: 'Archive anyway' });
    if (!ok) return null;
  }
  try {
    const next = await archiveNote(note.id, note.version);
    // Typing may have started while the request was out; that window stays, read-only.
    if (!hasUnsavedDraft(note.id)) closeNoteWindow(note.id);
    notify(`Archived ${next.title}`, 'success');
    return next;
  } catch (err) {
    notify(
      err instanceof NoteConflictError
        ? `${note.title} changed. Review the newest version first.`
        : `Could not archive: ${err instanceof Error ? err.message : String(err)}`,
      'error'
    );
    return null;
  }
}

export async function restoreProposal(
  note: NoteSummary,
  sessionId: string | undefined,
  notify: (message: string, kind?: ToastItem['kind']) => void
): Promise<NoteDetail | null> {
  try {
    const next = await restoreNote(note.id, sessionId || undefined);
    notify(`Restored ${next.title}`, 'success');
    return next;
  } catch (err) {
    notify(`Could not restore: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return null;
  }
}

// ----------------------------------------------------------------------------
// Seen state: which note versions this browser has read
// ----------------------------------------------------------------------------

const SEEN_KEY = 'niu:notes:seen';

interface SeenState {
  /** Notes never opened count as new only if they changed after this. */
  since: number;
  versions: Record<string, number>;
}

function loadSeen(): SeenState {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null') as SeenState | null;
    if (parsed && typeof parsed.since === 'number' && parsed.versions) return parsed;
  } catch {
    // fall through to a fresh state
  }
  const fresh = { since: Date.now(), versions: {} };
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(fresh));
  } catch {
    // ignore
  }
  return fresh;
}

let seen: SeenState | null = null;
const seenListeners = new Set<() => void>();
const getSeen = () => (seen ??= loadSeen());

export function markNoteSeen(id: string, version: number): void {
  const cur = getSeen();
  if ((cur.versions[id] ?? 0) >= version) return;
  seen = { ...cur, versions: { ...cur.versions, [id]: version } };
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // ignore
  }
  for (const l of seenListeners) l();
}

export function markNoteUnseen(id: string): void {
  const cur = getSeen();
  seen = { ...cur, versions: { ...cur.versions, [id]: 0 } };
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* ignore */ }
  for (const l of seenListeners) l();
}

export function markAllNotesSeen(notes: ReadonlyArray<Pick<NoteSummary, 'id' | 'version'>>): void {
  const cur = getSeen();
  const versions = { ...cur.versions };
  for (const n of notes) versions[n.id] = Math.max(cur.versions[n.id] ?? 0, n.version);
  seen = { since: Date.now(), versions };
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* ignore */ }
  for (const l of seenListeners) l();
}

function useSeen(): SeenState {
  return useSyncExternalStore((l) => {
    seenListeners.add(l);
    return () => seenListeners.delete(l);
  }, getSeen);
}

function isUnseen(note: NoteSummary, state: SeenState): boolean {
  const version = state.versions[note.id];
  if (version !== undefined) return note.version > version;
  return Date.parse(note.updatedAt) > state.since;
}

// ----------------------------------------------------------------------------
// Tree data
// ----------------------------------------------------------------------------

/** The active notes; archived ones are only in `tree.archived`. */
export function allTreeNotes(tree: NoteTree | null): NoteSummary[] {
  return tree?.notes ?? [];
}

export interface NoteTreeData {
  tree: MergedTree | null;
  error: string | null;
  /** Domains whose tree failed to load (all of them = nothing usable; some = a partial list). */
  failed: DomainName[];
  /** Unselected domains that did not load, so "For review" may be incomplete. */
  reviewFailed: DomainName[];
  reload: () => void;
  unseenIds: Set<string>;
  /** The effective view (a saved scope or domain choice this context cannot honour is substituted). */
  view: ViewState;
  changeView: (next: ViewState) => void;
  /** The selected domains: the only ones listed and counted, apart from "For review". */
  domains: DomainName[];
}

/**
 * The saved view for one surface and session domain. A saved scope or domain choice that this context
 * cannot honour is shown as the best available one; the saved data is kept.
 */
export function useNotesView(surface: NotesSurface, domain: DomainName, sessionId?: string) {
  const ctx = { ...membershipContext(sessionId), domain };
  const viewId = `${surface}:${domain}`;
  const [saved, setSaved] = useState(() => ({ id: viewId, view: loadView(surface, domain, ctx) }));
  let savedView = saved.view;
  if (saved.id !== viewId) {
    savedView = loadView(surface, domain, ctx);
    setSaved({ id: viewId, view: savedView });
  }
  const scope = effectiveScope(savedView.scope, ctx);
  const domains = effectiveDomains(savedView.domains, domain);
  const view: ViewState = { ...savedView, scope, domains };
  const changeView = (next: ViewState) => {
    const keep: ViewState = {
      ...next,
      scope: next.scope === scope ? savedView.scope : next.scope,
      domains: sameDomains(next.domains, domains) ? savedView.domains : next.domains,
    };
    setSaved({ id: viewId, view: keep });
    saveView(surface, domain, keep);
  };
  return { view, changeView, domains };
}

/**
 * The note tree of the selected domains, with session flags only in the session's own domain, refreshed on
 * vault events. Unselected domains are also requested for their pending proposals; a WORK session adds only
 * WORK for that.
 */
export function useNoteTree(domain: DomainName, sessionId?: string, surface: NotesSurface = 'sidebar'): NoteTreeData {
  const vaultSessionId = sessionId && !sessionId.startsWith('project:') ? sessionId : undefined;
  const { view, changeView, domains } = useNotesView(surface, domain, vaultSessionId);
  const domainsKey = domains.join();
  const key = `${domain}\n${vaultSessionId || ''}\n${domainsKey}`;
  const [state, setState] = useState<{ key: string; tree: MergedTree | null; error: string | null; failed: DomainName[]; reviewFailed: DomainName[] }>({
    key,
    tree: null,
    error: null,
    failed: [],
    reviewFailed: [],
  });
  const seqRef = useRef(0);
  const currentKey = useRef(key);
  useEffect(() => { currentKey.current = key; }, [key]);

  const reload = useCallback(() => {
    if (currentKey.current !== key) return;
    const seq = ++seqRef.current;
    const listed = domainsKey.split(',') as DomainName[];
    const sources = [...new Set<DomainName>([...listed, ...(domain === 'WORK' ? ['WORK' as const] : ALL_DOMAINS)])];
    void Promise.allSettled(sources.map((d) => fetchNoteTree(d, d === domain ? vaultSessionId : undefined)))
      .then((results) => {
        if (seq !== seqRef.current) return;
        const trees = new Map<DomainName, NoteTree>();
        const errors: string[] = [];
        const failed: DomainName[] = [];
        const reviewFailed: DomainName[] = [];
        results.forEach((result, i) => {
          if (result.status === 'fulfilled') trees.set(sources[i], result.value);
          else if (!listed.includes(sources[i])) reviewFailed.push(sources[i]);
          else {
            errors.push(`${sources[i]}: ${String(result.reason)}`);
            failed.push(sources[i]);
          }
        });
        setState({ key, tree: mergeTrees(domain, trees, listed), error: errors.join(', ') || null, failed, reviewFailed });
      });
  }, [domain, vaultSessionId, key, domainsKey]);

  useEffect(() => {
    reload();
    let timer: number | undefined;
    const unsubscribe = subscribeNoteEvents(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 250);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [reload]);

  // Never show another domain's (or session's) notes while the new tree loads.
  const current = state.key === key;
  const tree = current ? state.tree : null;
  const seenState = useSeen();
  const windows = useNoteWindows();

  // A note that is on screen in an editor has been read.
  useEffect(() => {
    for (const note of [...allTreeNotes(tree), ...(tree?.review ?? [])]) {
      if (windows.some((w) => w.id === note.id && !w.minimized)) markNoteSeen(note.id, note.version);
    }
  }, [tree, windows]);

  const unseenIds = useMemo(
    () => new Set([...allTreeNotes(tree), ...(tree?.review ?? [])].filter((n) => isUnseen(n, seenState)).map((n) => n.id)),
    [tree, seenState]
  );

  return { tree, error: current ? state.error : null, failed: current ? state.failed : [], reviewFailed: current ? state.reviewFailed : [], reload, unseenIds, view, changeView, domains };
}

// ----------------------------------------------------------------------------
// Tree component
// ----------------------------------------------------------------------------

export interface NoteDraftRequest {
  title: string;
  isProposal: boolean;
  folder?: string;
  /** Changes for each new request. */
  seq: number;
}

const protectedFolder = (path: string) => isProtectedWikiFolder(path) || ['Proposals', 'Notes', 'Archive', 'Unsorted'].includes(path);

const OPEN_KEY = 'niu:notes:treeOpen';

function loadOpenMap(): Record<string, boolean> {
  try {
    const parsed = JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') as Record<string, boolean>;
    // Archived notes always start collapsed on entry rather than restoring a previously expanded state.
    delete parsed.archived;
    return parsed;
  } catch {
    return {};
  }
}

export function NotesTree({
  data,
  surface = 'sidebar',
  domain,
  sessionId,
  projectId,
  selectedId,
  onSelect,
  onRead,
  onOpenInNotes,
  onInsertReference,
  onOpenProposalSession,
  draftRequest,
  onDraftHandled,
  notify,
  t,
}: {
  data: NoteTreeData;
  /** Where this tree is shown; each surface remembers its own view. */
  surface?: NotesSurface;
  domain: DomainName;
  sessionId?: string;
  projectId?: string;
  selectedId?: string;
  /** Single click. */
  onSelect: (id: string) => void;
  /** Enter key. */
  onRead: (id: string) => void;
  onOpenInNotes: (id: string, compare?: boolean) => void;
  onInsertReference: (text: string) => void;
  onOpenProposalSession?: (sessionId?: string | null) => void;
  draftRequest?: NoteDraftRequest | null;
  onDraftHandled?: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
  const { tree, error, failed, reviewFailed, reload, unseenIds, view, changeView, domains: selected } = data;
  const markAllRead = () => { if (!tree || unseenIds.size === 0) return; markAllNotesSeen([...tree.notes, ...tree.archived, ...tree.review]); };
  const staleness = useMemoryStaleness(
    domain, tree && selected.includes(domain) ? projectId : undefined, readSession(domain, sessionId), tree ?? undefined,
  );
  const { ask, dialog: confirmDialog } = useConfirm(t);
  // Trash & sync is closed on every entry, even when a returned file exists; the notice is the only prompt.
  const [trashOpen, setTrashOpen] = useState(false);
  const windows = useNoteWindows();
  const bookmarks = useBookmarkedNotes(domain);
  const primaryBookmarkId = usePrimaryBookmarkedNote(domain);
  const bookmarkedIds = useMemo(() => new Set(bookmarks), [bookmarks]);
  const [query, setQuery] = useSessionFilter(`notes:query:${surface}:${domain}`, sessionId, '');
  const [hits, setHits] = useState<{ tree: MergedTree; key: string; ids: Set<string>; failed: DomainName[] }>();
  // Archived notes are always listed in their own group, collapsed until opened.
  const showArchive = true;
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(loadOpenMap);
  const [focusKey, setFocusKey] = useState('');
  /** The row a keyboard-opened menu came from: Escape and a chosen action hand focus back to it. */
  const menuOrigin = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState<({ x: number; y: number } & ({ note: NoteSummary } | { path: string })) | null>(null);
  const { scope } = view;
  const selectedKey = selected.join();
  const [viewOpen, setViewOpen] = useState(false);
  const viewTriggerRef = useRef<HTMLButtonElement | null>(null);
  const { searchRef, toolbarRef, rootRef, narrow } = useSidebarToolbar(setViewOpen, viewTriggerRef);
  const [retrySearch, setRetrySearch] = useState(0);
  const [announce, setAnnounce] = useState('');
  const [folderEdit, setFolderEdit] = useState<{ parent: string; from?: string; name: string } | null>(null);
  const [moving, setMoving] = useState<NoteSummary | string | null>(null);
  const [busy, setBusy] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadFolder = useRef('');
  useEffect(() => {
    setMenu(null);
    setDraft(null);
    setFolderEdit(null);
    setMoving(null);
    setViewOpen(false);
    setTrashOpen(false);
  }, [domain, sessionId]);

  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [draft, setDraft] = useState<Omit<NoteDraftRequest, 'seq'> | null>(null);
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const q = query.trim().toLowerCase();

  const searchKey = JSON.stringify([scope, selectedKey, showArchive, q, retrySearch]);
  useEffect(() => {
    if (!q || !tree) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      // Only selected domains are searched; outside scope `all` only the session's own domain matters.
      // "For review" can list other domains, which need the same content search.
      const sources = [...new Set<DomainName>([
        ...(scope === 'all' ? selected : selected.filter((d) => d === domain)),
        ...tree.review.map((n) => n.domain === 'UNASSIGNED' ? 'PERSONAL' : n.domain),
      ])];
      const failedDomains: DomainName[] = [];
      void Promise.all(sources.map((d) => searchNotes(d, q, showArchive, d === domain ? sessionId || undefined : undefined).catch(() => {
        failedDomains.push(d);
        return [] as string[];
      })))
        .then((ids) => {
          if (!cancelled) setHits({ tree, key: searchKey, ids: new Set(ids.flat()), failed: failedDomains });
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q, domain, sessionId, tree, showArchive, scope, searchKey]);

  useEffect(() => {
    if (!draftRequest) return;
    setDraft({ title: draftRequest.title, isProposal: draftRequest.isProposal, folder: draftRequest.folder });
    onDraftHandled?.();
  }, [draftRequest?.seq]);

  useEffect(() => {
    if (!createMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest('[data-note-create-menu]')) setCreateMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [createMenuOpen]);

  const narrowed = Boolean(q) || view.type !== 'both' || view.statuses.length > 0;
  const [resultOpen, setResultOpen] = useState<Record<string, boolean>>({});
  const statusKey = view.statuses.join();
  useEffect(() => setResultOpen({}), [q, view.type, statusKey, scope]);
  const expansion = narrowed ? resultOpen : openMap;
  const currentHits = hits?.tree === tree && hits.key === searchKey ? hits : undefined;
  const built = useMemo(
    () => tree ? buildRows(tree, view, q, currentHits?.ids, showArchive, expansion) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tree, scope, view.type, statusKey, view.group, q, currentHits, showArchive, expansion]
  );
  const rows = built?.rows ?? [];
  const live = (built?.counts.live ?? 0) + (built?.reviewOnly ?? 0);
  const scopeCounts = useMemo(() => ({
    session: tree?.notes.filter((n) => inScope(n, 'session')).length ?? 0,
    project: tree?.notes.filter((n) => inScope(n, 'project')).length ?? 0,
    all: tree?.notes.length ?? 0,
  }), [tree]);
  const status = loadState(!!tree, failed, selected);
  const kind = tree && status !== 'error' && !(q && !currentHits) ? emptyKind({ live, total: tree.notes.length, view, query: q }) : null;

  // Announce the settled result count politely, not on every keystroke.
  useEffect(() => {
    if (!tree) return;
    const timer = window.setTimeout(() => setAnnounce(resultAnnouncement(live)), 400);
    return () => window.clearTimeout(timer);
  }, [tree, live]);

  const setOpen = (key: string, open: boolean) => {
    if (narrowed) {
      setResultOpen((prev) => ({ ...prev, [key]: open }));
      return;
    }
    setOpenMap((prev) => {
      const next = { ...prev, [key]: open };
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const tabKey = rows.some((r) => r.key === focusKey)
    ? focusKey
    : (rows.find((r) => r.type === 'note' && r.note.id === selectedId) || rows[0])?.key;

  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setFocusKey(row.key);
    listRef.current?.querySelector<HTMLElement>(`[data-tree-index="${index}"]`)?.focus();
  };

  const onRowKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, row: Row, index: number) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let handled = true;
    if (e.key === 'ArrowDown') focusRow(index + 1);
    else if (e.key === 'ArrowUp') focusRow(index - 1);
    else if (e.key === 'ArrowRight') {
      if (row.type !== 'note' && !row.open) setOpen(row.key, true);
      else if (rows[index + 1]?.level > row.level) focusRow(index + 1);
    } else if (e.key === 'ArrowLeft') {
      if (row.type !== 'note' && row.open) setOpen(row.key, false);
      else {
        for (let i = index - 1; i >= 0; i--) {
          if (rows[i].level < row.level) {
            focusRow(i);
            break;
          }
        }
      }
    } else if (row.type === 'note' && e.key === 'Enter') onRead(row.note.id);
    else if (row.type === 'note' && e.code === 'KeyE') edit(row.note);
    else if (row.type === 'folder' && row.editable && e.key === 'F2' && !protectedFolder(row.path)) {
      beginRename(row.path);
    } else if (isMenuKey(e) && (row.type === 'note' || (row.type === 'folder' && row.editable))) {
      const rect = e.currentTarget.getBoundingClientRect();
      const position = { x: rect.left + 24, y: rect.bottom };
      menuOrigin.current = e.currentTarget;
      setMenu(row.type === 'note' ? { ...position, note: row.note } : { ...position, path: row.path });
    } else handled = false;
    if (handled) e.preventDefault();
  };

  /** Archived notes are read-only, so "edit" reads them instead. */
  const edit = (note: NoteSummary) => (note.archived ? onRead(note.id) : openNoteEditor(note.id, undefined, { preview: false }));

  const startDraft = (isProposal: boolean, folder?: string) => {
    setCreateMenuOpen(false);
    setDraft({ title: '', isProposal, folder });
  };

  const submitDraft = async () => {
    const title = draft?.title.trim();
    if (!draft || !title || creating) return;
    setCreating(true);
    try {
      const note: NoteDetail = await createNote({
        title,
        folder: draft.folder || (draft.isProposal ? 'Proposals' : 'Notes'),
        domain,
        isProposal: draft.isProposal,
        sessionId: sessionId || undefined,
        projectId,
      });
      setDraft(null);
      markNoteSeen(note.id, note.version);
      reload();
      onSelect(note.id);
      openNoteEditor(note.id, undefined, { preview: false });
    } catch (err) {
      notify(`Could not create note: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setCreating(false);
    }
  };

  const copy = (text: string, label: string) => {
    copyTextToClipboard(text);
    notify(`Copied ${label}`);
  };

  const changeStatus = async (note: NoteSummary & { sessionId?: string | null }, status: ProposalStatus) => {
    try {
      const next = await setNoteStatus(note, status);
      if (status === 'approved') {
        onOpenProposalSession?.(note.sessionId);
      } else if (status === 'changes_requested' && next.targetSessionId) {
        onOpenProposalSession?.(next.targetSessionId);
      }
      notify(next.notice ?? `${note.title}: ${STATUS_LABEL[status].toLowerCase()}`, 'success');
    } catch (err) {
      notify(
        err instanceof NoteConflictError
          ? `${note.title} changed. Review the newest version first.`
          : `Proposal update failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    }
    reload();
  };

  const runMutation = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
      reload();
    }
  };

  const startUpload = (folder: string) => {
    if (busy) return;
    setCreateMenuOpen(false);
    uploadFolder.current = folder;
    uploadInput.current?.click();
  };

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;

    const folder = uploadFolder.current;
    const uploaded: NoteDetail[] = [];
    const errors: string[] = [];
    await runMutation(async () => {
      for (const file of files) {
        try {
          const note = await uploadNoteFile({ domain, folder, file, sessionId: sessionId || undefined, projectId });
          uploaded.push(note);
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (uploaded.length && folder) setOpen(`${domain}/folder/${folder}`, true);
    });

    const lastUploaded = uploaded[uploaded.length - 1];
    if (lastUploaded) {
      onSelect(lastUploaded.id);
      notify(
        uploaded.length === 1 ? `Uploaded ${lastUploaded.title}` : `Uploaded ${uploaded.length} files to ${folder || 'vault'}`,
        'success'
      );
    }
    if (errors.length) notify(errors.join('\n'), 'error');
  };

  const requestDelete = async (note: NoteSummary) => {
    if (hasUnsavedDraft(note.id)) {
      notify('Save or discard the unsaved draft before deleting.', 'error');
      return;
    }
    if (!(await ask(deleteNoteBody(note)))) return;
    // A draft may have appeared while the dialog was open.
    if (hasUnsavedDraft(note.id)) {
      notify('Save or discard the unsaved draft before deleting.', 'error');
      return;
    }
    void runMutation(async () => {
      // The session id goes only with a WORK note deleted from a WORK session; never from PERSONAL/EXTRAS.
      await deleteNoteToTrash(note, readSession(note.domain === 'UNASSIGNED' ? domain : note.domain, sessionId, domain));
      if (!hasUnsavedDraft(note.id)) closeNoteWindow(note.id);
      removeBookmarkedNote(note.id);
      notify(`Moved ${note.title} to Trash`, 'success');
    });
  };

  const beginRename = (from: string) => {
    const parts = from.split('/');
    const name = parts.pop()!;
    setFolderEdit({ from, name, parent: parts.join('/') });
  };

  const saveFolder = () => {
    if (!folderEdit) return;
    const { parent, from } = folderEdit;
    const name = folderEdit.name.trim();
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
      notify('Enter a single folder name without slashes.', 'error');
      return;
    }
    const path = parent ? `${parent}/${name}` : name;
    if (path === from) return setFolderEdit(null);
    void runMutation(async () => {
      if (from) await renameFolder(domain, from, path);
      else await createFolder(domain, path);
      setFolderEdit(null);
      if (!from && (scope !== 'all' || narrowed)) notify(`Created ${path}. Empty folders appear in All.`, 'success');
      if (parent) setOpen(`${domain}/folder/${parent}`, true);
    });
  };

  const folderGroups = (path: string): TerminalContextMenuGroup[] => {
    const locked = protectedFolder(path);
    const populated = tree?.sections.get(domain)?.notes.some((n) => {
      const folder = noteFolder(n);
      return folder === path || folder.startsWith(path + '/');
    }) ||
      tree?.folders.some((folder) => folder.startsWith(path + '/'));
    return [{
      id: 'folder',
      items: [
        { id: 'mark-all-read', label: 'Mark All as Read', disabled: unseenIds.size === 0, onSelect: markAllRead },
        { id: 'note', label: 'New note here', disabled: isProtectedWikiFolder(path), onSelect: () => startDraft(false, path) },
        { id: 'proposal', label: 'New proposal here', disabled: isProtectedWikiFolder(path), onSelect: () => startDraft(true, path) },
        { id: 'upload', label: 'Upload file', disabled: isProtectedWikiFolder(path), onSelect: () => startUpload(path) },
        { id: 'subfolder', label: 'New subfolder', disabled: isProtectedWikiFolder(path) && !isWikiRoot(path), onSelect: () => setFolderEdit({ parent: path, name: '' }) },
        { id: 'rename', label: 'Rename', shortcut: 'F2', disabled: locked, onSelect: () => beginRename(path) },
        { id: 'move', label: 'Move to folder...', disabled: locked, onSelect: () => setMoving(path) },
        {
          id: 'delete', label: 'Delete empty folder', disabled: locked || populated, accentColor: t.red,
          onSelect: () => void runMutation(async () => { await deleteFolder(domain, path); }),
        },
      ],
    }];
  };

  const folderInput = (level: number) => folderEdit && (
    <div className="flex py-1 pr-2" style={{ paddingLeft: 12 + level * 12 }}>
      <input
        autoFocus
        onFocus={(e) => e.target.select()}
        aria-label={folderEdit.from ? 'Rename folder' : 'New folder name'}
        placeholder="Folder name"
        readOnly={busy}
        value={folderEdit.name}
        onChange={(e) => setFolderEdit({ ...folderEdit, name: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') saveFolder();
          else if (e.key === 'Escape') setFolderEdit(null);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onBlur={() => { if (!busy) setFolderEdit(null); }}
        className="flex-1 min-w-0 rounded px-1 outline-none"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.blue}`, color: t.textPrimary }}
      />
    </div>
  );

  const menuGroups = (note: NoteSummary): TerminalContextMenuGroup[] => {
    const local = isLocal(note.domain, domain);
    const dirty = windows.some((w) => w.id === note.id && w.dirty);
    const groups: TerminalContextMenuGroup[] = [
      {
        id: 'open',
        items: [
          {
            id: 'edit',
            label: note.archived ? 'Edit (restore first)' : 'Edit',
            shortcut: 'E',
            disabled: note.archived,
            onSelect: () => openNoteEditor(note.id, undefined, { preview: false }),
          },
          { id: 'read', label: 'Open in Notes view', onSelect: () => onOpenInNotes(note.id) },
          { id: 'toggle-read', label: unseenIds.has(note.id) ? 'Mark as Read' : 'Mark as Unread', onSelect: () => { if (unseenIds.has(note.id)) markNoteSeen(note.id, note.version); else markNoteUnseen(note.id); } },
          { id: 'mark-all-read', label: 'Mark All as Read', disabled: unseenIds.size === 0, onSelect: markAllRead },
          {
            id: 'bookmark',
            label: bookmarkedIds.has(note.id) ? 'Remove bookmark' : 'Bookmark',
            onSelect: () => {
              const added = toggleBookmarkedNote(note.id);
              notify(added ? `Bookmarked ${note.title}. Ctrl+Space, * shows bookmarks. Ctrl+Space, ? opens Quick Edit.` : 'Bookmark removed');
            },
          },
          ...(bookmarkedIds.has(note.id) && note.id !== primaryBookmarkId ? [{
            id: 'quick-edit',
            label: 'Set as Quick Edit (?)',
            onSelect: () => {
              setPrimaryBookmarkedNote(note.id);
              notify(`Quick Edit (?) set to ${note.title}. Ctrl+Space, ? opens it.`);
            },
          }] : []),
          {
            id: 'compare',
            label: 'Compare with previous',
            disabled: !canCompare(note),
            onSelect: () => onOpenInNotes(note.id, true),
          },
        ],
      },
      {
        id: 'ref',
        items: [
          {
            id: 'insert', disabled: !local,
            label: 'Insert reference in prompt',
            onSelect: () => onInsertReference(`${noteLink(note)} (vault file: ${note.relPath})`),
          },
          { id: 'wikilink', label: 'Copy [[wikilink]]', onSelect: () => copy(noteLink(note), 'wikilink') },
          { id: 'path', label: 'Copy file path', onSelect: () => copy(note.relPath, 'vault path') },
          {
            id: 'move',
            label: 'Move to folder...',
            disabled: !local || note.archived || isWikiNote(note) || isProjectProposalPath(note.relPath) ||
              isProtectedWikiFolder(noteFolder(note)),
            onSelect: () => setMoving(note),
          },
          {
            id: 'new',
            label: 'New note in folder',
            disabled: !local || !noteFolder(note) || isProtectedWikiFolder(noteFolder(note)),
            onSelect: () => startDraft(note.isProposal, noteFolder(note)),
          },
          {
            id: 'upload',
            label: 'Upload file in folder',
            disabled: !local || !noteFolder(note) || isProtectedWikiFolder(noteFolder(note)),
            onSelect: () => startUpload(noteFolder(note)),
          },
        ],
      },
    ];
    if (note.archived) {
      groups.push({
        id: 'archive',
        items: [
          {
            id: 'restore',
            label: 'Restore',
            onSelect: () => void restoreProposal(note, local ? sessionId : undefined, notify).then(reload),
          },
        ],
      });
    } else if (note.isProposal) {
      const action = (status: ProposalStatus, label: string, accentColor: string) => ({
        id: status,
        label: dirty ? `${label} (unsaved draft)` : label,
        accentColor,
        disabled: dirty || note.status === status,
        onSelect: () => void changeStatus(note, status),
      });
      groups.push({
        id: 'proposal',
        items: [
          {
            ...action('approved', `Approve v${revisionKey(note)}${note.hasSession ? '' : ' (no session)'}`, t.green),
            disabled: dirty || !note.hasSession || note.status === 'approved',
          },
          action('changes_requested', 'Request changes', t.yellow),
          action('rejected', 'Reject', t.red),
        ],
      });
      if (note.domain !== 'UNASSIGNED') {
        groups.push({
          id: 'archive',
          items: [{ id: 'archive', label: 'Archive', onSelect: () => void archiveProposal(note, notify, ask).then(reload) }],
        });
      }
    }
    // Delete uses the note's own domain, so a WORK note listed in a PERSONAL session can be deleted too.
    if (note.domain !== 'UNASSIGNED') {
      const unsaved = hasUnsavedDraft(note.id);
      groups.push({
        id: 'delete',
        items: [{
          id: 'delete',
          label: unsaved ? 'Delete (unsaved draft)' : 'Delete',
          accentColor: t.red,
          disabled: busy || unsaved,
          onSelect: () => void requestDelete(note),
        }],
      });
    }
    return groups;
  };

  const showAll = () => {
    changeView(showEverything(view, domain));
    setQuery('');
    setViewOpen(false);
  };

  const movingFolder = typeof moving === 'string' ? moving : null;
  const movingNote = typeof moving === 'string' ? null : moving;
  const currentFolder = movingFolder === null
    ? movingNote && noteFolder(movingNote)
    : movingFolder.split('/').slice(0, -1).join('/');
  const domainFolders = tree?.sections.get(domain)?.folders ?? [];
  const moveTargets = movingFolder === null
    ? domainFolders.filter(folder => !isProtectedWikiFolder(folder))
    : ['', ...(!domainFolders.some(isWikiRoot) ? ['Wiki'] : []), ...domainFolders].filter(folder =>
      (!isProtectedWikiFolder(folder) || isWikiRoot(folder)) &&
      folder !== movingFolder && !folder.startsWith(movingFolder + '/'));

  const moveToFolder = (folder: string) => void runMutation(async () => {
    if (movingFolder !== null) {
      const name = movingFolder.split('/').pop()!;
      await renameFolder(domain, movingFolder, folder ? `${folder}/${name}` : name);
    } else if (movingNote) {
      await moveNote(movingNote, folder, domain);
    }
    if (folder) setOpen(`${domain}/folder/${folder}`, true);
    setMoving(null);
    notify(`Moved ${movingFolder ?? movingNote?.title} to ${folder || 'the vault root'}`, 'success');
  });

  return (
    <div ref={rootRef} className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <input
        ref={uploadInput}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        multiple
        className="hidden"
        onChange={handleUpload}
      />
      <div className="relative p-2 space-y-1.5 shrink-0" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
        <div ref={toolbarRef} className="flex items-center gap-1.5">
          <SidebarSearch t={t} searchRef={searchRef} label="Search notes" query={query} setQuery={setQuery}
            focusFirst={() => focusRow(0)} focusCurrent={() => focusRow(Math.max(0, rows.findIndex((r) => r.key === tabKey)))} />
          <div data-notes-view className="contents">
            <NotesViewMenu
              t={t}
              view={view}
              scopes={scopeOptions({ sessionId, projectId }, scopeCounts)}
              domainOptions={domainOptions(domain, view)}
              active={domain}
              narrow={narrow}
              open={viewOpen}
              onOpenChange={setViewOpen}
              triggerRef={viewTriggerRef}
              onChange={changeView}
              onShowEverything={showAll}
            />
          </div>
          <button type="button" onClick={markAllRead} disabled={unseenIds.size === 0}
            className="p-1.5 rounded-lg niu-hover-surface disabled:opacity-40" style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
            title="Mark all as read" aria-label="Mark all as read"><CheckCheck className="w-3.5 h-3.5" /></button>
          <div className="relative shrink-0" data-note-create-menu>
            <button
              type="button"
              onClick={() => setCreateMenuOpen((o) => !o)}
              className="p-1.5 rounded-lg niu-hover-surface"
              style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              title="New note, proposal or folder"
              aria-label="New note, proposal or folder"
              aria-haspopup="menu"
              aria-expanded={createMenuOpen}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {createMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1 w-36 rounded-lg shadow-2xl py-1 z-50 text-[11.5px] font-mono"
                style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}` }}
              >
                {[false, true].map((isProposal) => (
                  <button
                    key={String(isProposal)}
                    type="button"
                    role="menuitem"
                    onClick={() => startDraft(isProposal)}
                    className="w-full px-3 py-1.5 text-left niu-hover-surface"
                    style={{ color: t.textPrimary }}
                  >
                    {isProposal ? 'New proposal' : 'New note'}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    setFolderEdit({ parent: '', name: '' });
                    listRef.current?.scrollTo(0, 0);
                  }}
                  className="w-full px-3 py-1.5 text-left niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  New folder
                </button>
              </div>
            )}
          </div>
        </div>
        <NotesFilterChips t={t} view={view} domain={domain} onChange={changeView} triggerRef={viewTriggerRef} />
        {draft && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitDraft();
            }}
            className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${draft.isProposal ? t.purple : t.blue}` }}
          >
            <input
              autoFocus
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setDraft(null);
              }}
              placeholder={draft.isProposal ? 'Proposal title, then Enter' : 'Note title, then Enter'}
              aria-label={draft.isProposal ? 'New proposal title' : 'New note title'}
              className="flex-1 min-w-0 bg-transparent outline-none"
              style={{ color: t.textPrimary }}
            />
            {creating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: t.textMuted }} />
            ) : (
              <button type="button" onClick={() => setDraft(null)} aria-label="Cancel" style={{ color: t.textMuted }}>
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </form>
        )}
      </div>

      <div role="status" aria-live="polite" className="sr-only">{announce}</div>
      {(status === 'error' || status === 'partial') && (
        <div
          role="alert"
          className="m-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2"
          style={status === 'error'
            ? { backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }
            : { backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}55`, color: t.yellow }}
        >
          <span className="break-words min-w-0">
            {status === 'error'
              ? `Could not load notes: ${error}`
              : `Showing a partial list. ${failed.join(', ')} did not load: ${error}`}
          </span>
          <button type="button" onClick={reload} className="underline shrink-0">
            Retry
          </button>
        </div>
      )}
      {!!reviewFailed.length && (
        <div
          role="alert"
          className="m-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2"
          style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}55`, color: t.yellow }}
        >
          <span className="break-words min-w-0">For review may be incomplete. {reviewFailed.join(', ')} did not load.</span>
          <button type="button" onClick={reload} className="underline shrink-0">
            Retry
          </button>
        </div>
      )}
      {!!currentHits?.failed.length && (
        <div
          role="alert"
          className="m-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2"
          style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}55`, color: t.yellow }}
        >
          <span className="break-words min-w-0">Content search failed for {currentHits.failed.join(', ')}. Title matches are shown.</span>
          <button type="button" onClick={() => setRetrySearch((n) => n + 1)} className="underline shrink-0">
            Retry
          </button>
        </div>
      )}

      <div ref={listRef} className="flex-1 overflow-y-auto text-xs font-mono">
      <div role="tree" aria-label="Notes" className="py-1">
        {status === 'loading' && (
          <div role="status" className="motion-safe:animate-pulse">
            <span className="sr-only">Loading notes…</span>
            {[46, 64, 52, 38, 58, 44].map((width, index) => (
              <div key={index} aria-hidden="true" className="flex h-6 items-center gap-1.5 pr-2"
                style={{ paddingLeft: index % 3 === 0 ? 6 : 18 }}>
                <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: t.borderSubtle }} />
                <span className="h-2.5 rounded" style={{ width: `${width}%`, backgroundColor: t.bgElevated }} />
              </div>
            ))}
          </div>
        )}
        {kind && (
          <div className="p-4 text-center space-y-2" style={{ color: t.textMuted }}>
            <div>{emptyMessage(kind, scope)}</div>
            <div className="flex items-center justify-center gap-1.5 flex-wrap">
              {kind === 'scope' && (
                <>
                  <button type="button" onClick={showAll} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>Show everything</button>
                  <button type="button" onClick={() => startDraft(false)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>New note</button>
                </>
              )}
              {kind === 'filter' && (
                <>
                  {q && <button type="button" onClick={() => setQuery('')} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>Clear search</button>}
                  {isRestricted(view, domain) && <button type="button" onClick={() => { changeView(resetFilters(view, domain)); setQuery(''); setViewOpen(false); }} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>Reset filters</button>}
                </>
              )}
              {kind === 'vault' && (
                <>
                  <button type="button" onClick={() => startDraft(false)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>New note</button>
                  <button type="button" onClick={() => startDraft(true)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium" style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.border}` }}>New proposal</button>
                </>
              )}
            </div>
          </div>
        )}
        {folderEdit && !folderEdit.parent && !folderEdit.from && folderInput(0)}
        {rows.map((row, index) => {
          const common = {
            type: 'button' as const,
            role: 'treeitem',
            'aria-level': row.level + 1,
            'data-tree-index': index,
            tabIndex: row.key === tabKey ? 0 : -1,
            onFocus: () => setFocusKey(row.key),
            onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => onRowKeyDown(e, row, index),
          };
          if (row.type !== 'note') {
            const Chevron = row.open ? ChevronDown : ChevronRight;
            const group = row.type === 'group';
            const path = !group && row.editable ? row.path : undefined;
            if (path && folderEdit?.from === path) {
              return <React.Fragment key={row.key}>{folderInput(row.level)}</React.Fragment>;
            }
            return (
              <React.Fragment key={row.key}>
                <div
                  className="group flex items-center niu-hover-surface"
                  onContextMenu={(e) => {
                    if (!path) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setMenu({ x: e.clientX, y: e.clientY, path });
                  }}
                >
                  <button
                    {...common}
                    aria-expanded={row.open}
                    onClick={() => setOpen(row.key, !row.open)}
                    className={`flex-1 min-w-0 flex items-center gap-1 py-1 pr-2 text-left ${
                      group ? 'uppercase text-[10px] font-semibold' : ''
                    }`}
                    style={{ paddingLeft: 6 + row.level * 12, color: group ? t.textMuted : t.textSecondary }}
                  >
                    <Chevron className="w-3 h-3 shrink-0" />
                    <span className="truncate flex-1">{group && row.key === 'archived' ? archivedLabel(row.count) : row.label}</span>
                    {group && row.key !== 'archived' && <span>{row.count}</span>}
                  </button>
                  {path && (
                    <button
                      type="button"
                      aria-label={`Actions for ${path}`}
                      aria-haspopup="menu"
                      tabIndex={row.key === tabKey ? 0 : -1}
                      className="px-2 py-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                      style={{ color: t.textSecondary }}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setMenu({ x: rect.left, y: rect.bottom, path });
                      }}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  )}
                </div>
                {path && !folderEdit?.from && folderEdit?.parent === path && folderInput(row.level + 1)}
              </React.Fragment>
            );
          }
          const n = row.note;
          const memoryIndex = n.relPath.endsWith('/_index.md');
          const folder = noteFolder(n);
          const projectName = /^Wiki\/Projects\/([^/]+)\//.exec(folder + '/')?.[1];
          const displayTitle = (() => {
            if (memoryIndex) return 'Memory Index';
            if (!projectName) return n.title;
            if (/\/index\.md$/i.test(n.relPath) && folder === `Wiki/Projects/${projectName}`) return 'Overview';
            const escaped = projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const stripped = n.title
              .replace(new RegExp(`^${escaped}\\s*(?:·|\\s)\\s*`, 'i'), '')
              .replace(new RegExp(`\\s*·\\s*${escaped}$`, 'i'), '')
              .trim();
            return stripped ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : n.title;
          })();
          // Rows out of their folder say where they live, and which domain when it is not the session's.
          const subtitle = view.group === 'recent' || row.review
            ? secondaryText(n, projectName ?? folder, false, !!row.review && n.domain !== domain)
            : '';
          const stale = n.domain === domain ? staleLabel(staleness?.[n.id]) : undefined;
          const primary = n.id === primaryBookmarkId;
          const open = windows.find((w) => w.id === n.id);
          const selected = n.id === selectedId;
          return (
            <button
              key={row.key}
              {...common}
              aria-selected={selected}
              onClick={() => onSelect(n.id)}
              onDoubleClick={() => n.archived
                ? onRead(n.id)
                : openNoteEditor(n.id, undefined, { preview: !bookmarkedIds.has(n.id) })}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ x: e.clientX, y: e.clientY, note: n });
              }}
              className="w-full flex items-center gap-1.5 py-1 pr-2 text-left niu-hover-surface"
              style={{ paddingLeft: 6 + row.level * 12, backgroundColor: selected ? t.bgElevated : undefined }}
              title={`${n.domain} · ${n.title}\n${n.author} · ${new Date(n.updatedAt).toLocaleString()}\n${n.relPath}`}
            >
              <span className="w-3 shrink-0 flex justify-center">
                {open ? (
                  <Pencil
                    className="w-3 h-3"
                    style={{ color: open.dirty ? t.yellow : t.textMuted }}
                    aria-label={open.dirty ? 'Unsaved in editor' : 'Open in editor'}
                  />
                ) : (
                  unseenIds.has(n.id) && (
                    <span
                      className="w-1.5 h-1.5 rounded-full self-center"
                      style={{ backgroundColor: t.blue }}
                      aria-label="New or changed"
                    />
                  )
                )}
              </span>
              <span className="flex-1 min-w-0 flex items-baseline gap-1.5 font-sans text-[12px]">
                <span className="truncate" style={{ color: memoryIndex ? t.textMuted : t.textPrimary }}>
                  {displayTitle}
                </span>
                {subtitle && (
                  <span className="shrink-0 max-w-[35%] truncate text-[10px]" style={{ color: t.textMuted }}>
                    {subtitle}
                  </span>
                )}
              </span>
              {scope !== 'session' && n.inSession && (
                <span title="Current session" className="text-[10px] shrink-0" style={{ color: t.cyan }}>S</span>
              )}
              {bookmarkedIds.has(n.id) && (
                <span className="shrink-0" title={primary ? 'Quick Edit bookmark (Ctrl+Space, ?)' : 'Bookmarked (Ctrl+Space, *)'}>
                  <Bookmark className="w-3 h-3" style={{ color: primary ? t.cyan : t.textMuted }}
                    fill={primary ? 'currentColor' : 'none'} aria-label={primary ? 'Quick Edit bookmark' : 'Bookmarked'} />
                </span>
              )}
              {(n.conflict || n.domain === 'UNASSIGNED') && (
                <AlertTriangle
                  className="w-3 h-3 shrink-0"
                  style={{ color: t.yellow }}
                  aria-label={n.conflict ? 'Has a conflict' : 'Unsorted'}
                />
              )}
              {stale && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: t.yellow }}
                  title={stale} aria-label={stale} />
              )}
              {view.group === 'recent' && n.memoryType && <MemoryTypeChip type={n.memoryType} t={t} />}
              {n.isProposal && <NoteStatusChip status={n.status} t={t} />}
              <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                v{revisionKey(n)}
              </span>
            </button>
          );
        })}
      </div>
      {tree && (
        <>
          <NotesNotice
            t={t}
            expanded={trashOpen}
            onOpen={() => setTrashOpen(true)}
            counts={{
              pending: tree.pendingDeletes?.length ?? 0,
              returned: tree.deleted?.filter((n) => n.cameBack).length ?? 0,
              conflicts: [...tree.notes, ...tree.archived].filter((n) => n.conflict).length,
              hiddenConflicts: built?.hiddenConflicts ?? 0,
            }}
          />
          <NotesRecovery
            tree={tree}
            domain={domain}
            sessionId={sessionId}
            view={view}
            open={trashOpen}
            onToggle={() => setTrashOpen((v) => !v)}
            ask={ask}
            onDone={reload}
            notify={notify}
            t={t}
          />
        </>
      )}
      </div>
      {tree && <NotesSyncStatus entries={tree.sync} t={t} />}
      {confirmDialog}

      {moving && (typeof moving === 'string' || isLocal(moving.domain, domain)) && (
        <Modal ariaLabel="Move to folder" onClose={() => setMoving(null)}>
          <div
            className="w-80 max-w-full rounded-lg shadow-xl p-3 text-xs"
            style={{ color: t.textPrimary, backgroundColor: t.bgElevated, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="truncate font-medium">Move “{movingFolder ?? movingNote?.title}” to folder</h3>
              <button type="button" aria-label="Cancel" onClick={() => setMoving(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mb-2 break-all" style={{ color: t.textSecondary }}>
              Current folder: {currentFolder || '(root)'}
            </div>
            <div className="max-h-[50vh] overflow-y-auto">
              {moveTargets.map((folder) => (
                <button
                  type="button"
                  key={folder}
                  disabled={busy || (movingNote?.domain !== 'UNASSIGNED' && currentFolder === folder)}
                  className="block w-full rounded px-2 py-1.5 text-left break-all niu-hover-surface disabled:opacity-50"
                  onClick={() => moveToFolder(folder)}
                >
                  {folder || '(root)'}
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
      {menu && (
        <TerminalContextMenu
          x={menu.x}
          y={menu.y}
          groups={'note' in menu ? menuGroups(menu.note) : folderGroups(menu.path)}
          onClose={() => {
            setMenu(null);
            const origin = menuOrigin.current;
            menuOrigin.current = null;
            if (origin?.isConnected) origin.focus();
          }}
          ariaLabel={`Actions for ${'note' in menu ? menu.note.title : menu.path}`}
          bgElevated={t.bgElevated}
          border={t.border}
          borderSubtle={t.borderSubtle}
          textPrimary={t.textPrimary}
          textSecondary={t.textSecondary}
          textMuted={t.textMuted}
          accentBlue={t.blue}
        />
      )}
    </div>
  );
}
