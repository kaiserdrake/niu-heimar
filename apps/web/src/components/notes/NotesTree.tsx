import { revisionKey, canCompare } from '../../lib/noteAutosave';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Archive, Bookmark, ChevronDown, ChevronRight, Loader2, MoreHorizontal, Pencil, Plus, Search, X } from 'lucide-react';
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
  deleteRejectedProposal,
  deleteFolder,
  renameFolder,
  moveNote,
  fetchNoteTree,
  NoteConflictError,
  restoreNote,
  searchNotes,
  setNoteStatus,
  type NoteDetail,
  type NoteSummary,
  type NoteTree,
} from '../../lib/vaultApi';
import { getBookmarkedNote, setBookmarkedNote, useBookmarkedNote } from '../../lib/noteBookmark';
import { copyTextToClipboard } from '../../lib/clipboard';
import { TerminalContextMenu, type TerminalContextMenuGroup } from '../TerminalContextMenu';
import { Modal } from '../Modal';
import { ConfirmDialog } from '../ConfirmDialog';
import { buildRows, domains, isLocal, mergeTrees, type MergedTree, inScope, matchesFilter, noteFolder, type Filter, type Row, type Scope } from './noteRows';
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

export function NoteStatusChip({ status, t }: { status: ProposalStatus; t: ThemePalette }) {
  const color = {
    draft: t.cyan,
    review: t.yellow,
    approved: t.green,
    changes_requested: t.yellow,
    rejected: t.red,
    evergreen: t.purple,
  }[status];
  const outline = status === 'changes_requested';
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
  notify: (message: string, kind?: ToastItem['kind']) => void
): Promise<NoteDetail | null> {
  const unsaved = () => {
    if (!hasUnsavedDraft(note.id)) return false;
    notify(`${note.title} has an unsaved draft. Save or discard it before archiving.`, 'error');
    return true;
  };
  if (unsaved()) return null;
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
  reload: () => void;
  unseenIds: Set<string>;
}

/** The note tree across domains, with session flags only in the active domain, refreshed on vault events. */
export function useNoteTree(domain: DomainName, sessionId?: string): NoteTreeData {
  const key = `${domain}\n${sessionId || ''}`;
  const [state, setState] = useState<{ key: string; tree: MergedTree | null; error: string | null }>({
    key,
    tree: null,
    error: null,
  });
  const seqRef = useRef(0);
  const currentKey = useRef(key);
  useEffect(() => { currentKey.current = key; }, [key]);

  const reload = useCallback(() => {
    if (currentKey.current !== key) return;
    const seq = ++seqRef.current;
    void Promise.allSettled(domains.map((d) => fetchNoteTree(d, d === domain ? sessionId || undefined : undefined)))
      .then((results) => {
        if (seq !== seqRef.current) return;
        const trees = new Map<DomainName, NoteTree>();
        const errors: string[] = [];
        results.forEach((result, i) => {
          if (result.status === 'fulfilled') trees.set(domains[i], result.value);
          else errors.push(`${domains[i]}: ${String(result.reason)}`);
        });
        setState({ key, tree: mergeTrees(domain, trees), error: errors.join(', ') || null });
      });
  }, [domain, sessionId, key]);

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
    for (const note of allTreeNotes(tree)) {
      if (windows.some((w) => w.id === note.id && !w.minimized)) markNoteSeen(note.id, note.version);
    }
  }, [tree, windows]);

  const unseenIds = useMemo(
    () => new Set(allTreeNotes(tree).filter((n) => isUnseen(n, seenState)).map((n) => n.id)),
    [tree, seenState]
  );

  return { tree, error: current ? state.error : null, reload, unseenIds };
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

const SCOPE_KEY = 'niu:notes:scope';
const scopes: Scope[] = ['session', 'project', 'all'];
const protectedFolder = (path: string) => ['Proposals', 'Notes', 'Archive', 'Unsorted'].includes(path);

function loadScope(): Scope {
  try {
    const saved = localStorage.getItem(SCOPE_KEY);
    if (saved === 'session' || saved === 'all') return saved;
  } catch {
    // Storage may be disabled.
  }
  return 'project';
}

const OPEN_KEY = 'niu:notes:treeOpen';

function loadOpenMap(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function NotesTree({
  data,
  domain,
  sessionId,
  projectId,
  selectedId,
  onSelect,
  onRead,
  onOpenInNotes,
  onInsertReference,
  draftRequest,
  onDraftHandled,
  notify,
  t,
}: {
  data: NoteTreeData;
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
  draftRequest?: NoteDraftRequest | null;
  onDraftHandled?: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
  const { tree, error, reload, unseenIds } = data;
  const windows = useNoteWindows();
  const bookmarkedId = useBookmarkedNote(domain);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ tree: MergedTree; key: string; ids: Set<string> }>();
  const [showArchive, setShowArchive] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(loadOpenMap);
  const [focusKey, setFocusKey] = useState('');
  const [menu, setMenu] = useState<({ x: number; y: number } & ({ note: NoteSummary } | { path: string })) | null>(null);
  const [preferredScope, setPreferredScope] = useState(loadScope);
  const scope = sessionId ? preferredScope : 'all';
  const [folderEdit, setFolderEdit] = useState<{ parent: string; from?: string; name: string } | null>(null);
  const [moving, setMoving] = useState<NoteSummary | null>(null);
  const [deleting, setDeleting] = useState<NoteSummary | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMenu(null);
    setDraft(null);
    setFolderEdit(null);
    setMoving(null);
    setDeleting(null);
  }, [domain, sessionId]);

  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [draft, setDraft] = useState<Omit<NoteDraftRequest, 'seq'> | null>(null);
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const q = query.trim().toLowerCase();

  const searchKey = JSON.stringify([scope, showArchive, q]);
  useEffect(() => {
    if (!q || !tree) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const sources = scope === 'all' ? domains : [domain];
      void Promise.all(sources.map((d) => searchNotes(d, q, showArchive).catch(() => [])))
        .then((ids) => {
          if (!cancelled) setHits({ tree, key: searchKey, ids: new Set(ids.flat()) });
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q, domain, tree, showArchive, scope, searchKey]);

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

  const chooseScope = (value: Scope) => {
    setPreferredScope(value);
    try {
      localStorage.setItem(SCOPE_KEY, value);
    } catch {
      // Keep the in-memory preference.
    }
  };

  const counted = tree ? (showArchive ? [...tree.notes, ...tree.archived] : tree.notes) : [];
  const scoped = counted.filter((n) => inScope(n, scope));
  const narrowed = Boolean(q) || filter !== 'all';
  const [resultOpen, setResultOpen] = useState<Record<string, boolean>>({});
  useEffect(() => setResultOpen({}), [q, filter, scope]);
  const expansion = narrowed ? resultOpen : openMap;
  const rows = useMemo(
    () => tree ? buildRows(tree, scope, filter, q, hits?.tree === tree && hits.key === searchKey ? hits.ids : undefined, showArchive, expansion) : [],
    [tree, scope, filter, q, hits, searchKey, showArchive, expansion]
  );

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
    } else if (e.shiftKey && e.key === 'F10' && (row.type === 'note' || (row.type === 'folder' && row.editable))) {
      const rect = e.currentTarget.getBoundingClientRect();
      const position = { x: rect.left + 24, y: rect.bottom };
      setMenu(row.type === 'note' ? { ...position, note: row.note } : { ...position, path: row.path });
    } else handled = false;
    if (handled) e.preventDefault();
  };

  /** Archived notes are read-only, so "edit" reads them instead. */
  const edit = (note: NoteSummary) => (note.archived ? onRead(note.id) : openNoteEditor(note.id));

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
      openNoteEditor(note.id);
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

  const changeStatus = async (note: NoteSummary, status: ProposalStatus) => {
    try {
      const next = await setNoteStatus(note.id, note.version, status, note.textHash);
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

  const confirmDelete = (note: NoteSummary) => {
    setDeleting(null);
    // A draft may have appeared while the dialog was open.
    if (hasUnsavedDraft(note.id)) {
      notify('Save or discard the unsaved draft before deleting.', 'error');
      return;
    }
    void runMutation(async () => {
      const { trashPath } = await deleteRejectedProposal(note);
      if (!hasUnsavedDraft(note.id)) closeNoteWindow(note.id);
      if (getBookmarkedNote(domain) === note.id) setBookmarkedNote(domain, null);
      notify(`Moved to ${trashPath}`, 'success');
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
        { id: 'note', label: 'New note here', onSelect: () => startDraft(false, path) },
        { id: 'proposal', label: 'New proposal here', onSelect: () => startDraft(true, path) },
        { id: 'subfolder', label: 'New subfolder', onSelect: () => setFolderEdit({ parent: path, name: '' }) },
        { id: 'rename', label: 'Rename', shortcut: 'F2', disabled: locked, onSelect: () => beginRename(path) },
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
            onSelect: () => openNoteEditor(note.id),
          },
          { id: 'read', label: 'Open in Notes view', onSelect: () => onOpenInNotes(note.id) },
          {
            id: 'bookmark', disabled: !local,
            label: note.id === bookmarkedId ? 'Remove bookmark' : 'Bookmark',
            onSelect: () => {
              const remove = note.id === bookmarkedId;
              setBookmarkedNote(domain, remove ? null : note.id);
              notify(remove ? 'Bookmark removed' : `Bookmarked ${note.title}. Ctrl+Space, ? opens it.`);
            },
          },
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
            onSelect: () => onInsertReference(`[[${note.id}]] (vault file: ${note.relPath})`),
          },
          { id: 'wikilink', label: 'Copy [[wikilink]]', onSelect: () => copy(`[[${note.id}]]`, 'wikilink') },
          { id: 'path', label: 'Copy file path', onSelect: () => copy(note.relPath, 'vault path') },
          {
            id: 'move',
            label: 'Move to folder...',
            disabled: !local || note.archived,
            onSelect: () => setMoving(note),
          },
          {
            id: 'new',
            label: 'New note in folder',
            disabled: !local || !noteFolder(note),
            onSelect: () => startDraft(note.isProposal, noteFolder(note)),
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
          items: [{ id: 'archive', label: 'Archive', onSelect: () => void archiveProposal(note, notify).then(reload) }],
        });
      }
    }
    if (note.isProposal && note.status === 'rejected' && note.domain === domain) {
      const unsaved = hasUnsavedDraft(note.id);
      groups.push({
        id: 'delete',
        items: [{
          id: 'delete',
          label: unsaved ? 'Delete (unsaved draft)' : 'Delete',
          accentColor: t.red,
          disabled: busy || unsaved,
          onSelect: () => setDeleting(note),
        }],
      });
    }
    return groups;
  };

  const empty = tree && !narrowed && !scoped.length && !showArchive && !rows.length;
  const filters: Array<[Filter, string]> = [
    ['all', 'All'],
    ['proposals', 'Proposals'],
    ['notes', 'Notes'],
    ['review', 'Review'],
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="p-2 space-y-1.5 shrink-0" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
        <div className="flex items-center gap-1.5">
          <div
            className="flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  focusRow(0);
                }
              }}
              placeholder="Search notes…"
              aria-label="Search notes"
              className="flex-1 min-w-0 bg-transparent outline-none"
              style={{ color: t.textPrimary }}
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search" style={{ color: t.textMuted }}>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowArchive((shown) => !shown)}
            aria-pressed={showArchive}
            aria-label="Show archive"
            title={showArchive ? 'Hide archive' : 'Show archive'}
            className="p-1.5 rounded-lg shrink-0 niu-hover-surface"
            style={{
              color: showArchive ? t.cyan : t.textSecondary,
              backgroundColor: showArchive ? t.bgElevated : undefined,
              border: `1px solid ${showArchive ? t.cyan : t.border}`,
            }}
          >
            <Archive className="w-3.5 h-3.5" />
          </button>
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
        <div
          role="radiogroup"
          aria-label="Notes scope"
          className="flex items-center rounded-lg p-0.5 text-[10.5px] overflow-x-auto"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
        >
          {scopes.map((id, index) => (sessionId || id === 'all') && (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={id === scope}
              tabIndex={id === scope ? 0 : -1}
              onClick={() => { if (sessionId) chooseScope(id); }}
              onKeyDown={(e) => {
                if (!sessionId || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
                e.preventDefault();
                const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
                const next = (index + delta + scopes.length) % scopes.length;
                chooseScope(scopes[next]);
                (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
              }}
              className="flex-1 px-2 py-0.5 rounded-md font-medium whitespace-nowrap"
              style={{
                backgroundColor: id === scope ? t.bgElevated : 'transparent',
                color: id === scope ? t.textPrimary : t.textSecondary,
              }}
            >
              {id[0].toUpperCase() + id.slice(1)} {counted.filter((n) => inScope(n, id)).length}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 flex-wrap text-[10.5px] font-mono">
          {filters.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className="px-2 py-0.5 rounded"
              style={{
                backgroundColor: filter === id ? t.bgElevated : 'transparent',
                color: filter === id ? t.cyan : t.textSecondary,
              }}
            >
              {label} {scoped.filter((n) => matchesFilter(n, id)).length}
            </button>
          ))}
        </div>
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

      {error && (
        <div
          role="alert"
          className="m-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <span className="break-words min-w-0">Could not load notes: {error}</span>
          <button type="button" onClick={reload} className="underline shrink-0">
            Retry
          </button>
        </div>
      )}

      <div ref={listRef} role="tree" aria-label="Notes" className="flex-1 overflow-y-auto py-1 text-xs font-mono">
        {!tree && !error && (
          <div className="p-3 flex justify-center" style={{ color: t.textMuted }}>
            <Loader2 className="w-4 h-4 animate-spin" />
          </div>
        )}
        {empty && (
          <div className="p-4 text-center space-y-2" style={{ color: t.textMuted }}>
            <div>No notes yet. Use + to create one.</div>
          </div>
        )}
        {tree && narrowed && rows.every((row) => row.type === 'group' && !row.count) && (
          <div className="p-4 text-center space-y-1" style={{ color: t.textMuted }}>
            <div>No match</div>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
              className="underline"
            >
              Clear
            </button>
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
                    <span className="truncate flex-1">{row.label}</span>
                    {group && <span>{row.count}</span>}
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
          const open = windows.find((w) => w.id === n.id);
          const selected = n.id === selectedId;
          return (
            <button
              key={row.key}
              {...common}
              aria-selected={selected}
              onClick={() => onSelect(n.id)}
              onDoubleClick={() => edit(n)}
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
              <span className="truncate flex-1 min-w-0 font-sans text-[12px]" style={{ color: t.textPrimary }}>
                {n.title}
              </span>
              {scope !== 'session' && n.inSession && (
                <span title="Current session" className="text-[10px] shrink-0" style={{ color: t.cyan }}>S</span>
              )}
              {isLocal(n.domain, domain) && n.id === bookmarkedId && (
                <Bookmark className="w-3 h-3 shrink-0" style={{ color: t.cyan }} aria-label="Bookmarked" />
              )}
              {(n.conflict || n.domain === 'UNASSIGNED') && (
                <AlertTriangle
                  className="w-3 h-3 shrink-0"
                  style={{ color: t.yellow }}
                  aria-label={n.conflict ? 'Has a conflict' : 'Unsorted'}
                />
              )}
              {n.isProposal && <NoteStatusChip status={n.status} t={t} />}
              <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                v{revisionKey(n)}
              </span>
            </button>
          );
        })}
      </div>

      {deleting && (
        <ConfirmDialog
          title={`Delete proposal “${deleting.title}”?`}
          t={t}
          onClose={() => setDeleting(null)}
          actions={[
            { label: 'Cancel', onClick: () => setDeleting(null) },
            { label: 'Delete', onClick: () => confirmDelete(deleting), color: t.red },
          ]}
        >
          <div className="break-all" style={{ color: t.textSecondary }}>{deleting.relPath}</div>
          <div style={{ color: t.textMuted }}>
            The file moves to the vault trash, where you can restore it by hand. Any synced copy is removed.
          </div>
        </ConfirmDialog>
      )}

      {moving && isLocal(moving.domain, domain) && (
        <Modal ariaLabel="Move to folder" onClose={() => setMoving(null)}>
          <div
            className="w-80 max-w-full rounded-lg shadow-xl p-3 text-xs"
            style={{ color: t.textPrimary, backgroundColor: t.bgElevated, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="truncate font-medium">Move “{moving.title}” to folder</h3>
              <button type="button" aria-label="Cancel" onClick={() => setMoving(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mb-2 break-all" style={{ color: t.textSecondary }}>
              Current folder: {noteFolder(moving) || '(root)'}
            </div>
            <div className="max-h-[50vh] overflow-y-auto">
              {tree?.folders.map((folder) => (
                <button
                  type="button"
                  key={folder}
                  disabled={busy || (moving.domain !== 'UNASSIGNED' && noteFolder(moving) === folder)}
                  className="block w-full rounded px-2 py-1.5 text-left break-all niu-hover-surface disabled:opacity-50"
                  onClick={() => void runMutation(async () => {
                    await moveNote(moving, folder, domain);
                    setMoving(null);
                    notify(`Moved ${moving.title} to ${folder}`, 'success');
                  })}
                >
                  {folder}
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
          onClose={() => setMenu(null)}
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
