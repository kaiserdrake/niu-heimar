import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Archive, ChevronDown, ChevronRight, Loader2, Pencil, Plus, Search, X } from 'lucide-react';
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
  fetchNoteTree,
  NoteConflictError,
  restoreNote,
  searchNotes,
  setNoteStatus,
  type NoteDetail,
  type NoteSummary,
  type NoteTree,
} from '../../lib/vaultApi';
import { copyTextToClipboard } from '../../XtermPane';
import { TerminalContextMenu, type TerminalContextMenuGroup } from '../TerminalContextMenu';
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
  return tree ? [...tree.session, ...tree.project, ...tree.all] : [];
}

export interface NoteTreeData {
  tree: NoteTree | null;
  error: string | null;
  reload: () => void;
  unseenIds: Set<string>;
}

/** The note tree for one domain + session, refreshed on vault events. */
export function useNoteTree(domain: DomainName, sessionId?: string): NoteTreeData {
  const key = `${domain}\n${sessionId || ''}`;
  const [state, setState] = useState<{ key: string; tree: NoteTree | null; error: string | null }>({
    key,
    tree: null,
    error: null,
  });
  const seqRef = useRef(0);

  const reload = useCallback(() => {
    const seq = ++seqRef.current;
    fetchNoteTree(domain, sessionId || undefined)
      .then((tree) => {
        if (seq === seqRef.current) setState({ key, tree, error: null });
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return;
        const error = err instanceof Error ? err.message : String(err);
        setState((prev) => ({ key, tree: prev.key === key ? prev.tree : null, error }));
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

type Filter = 'all' | 'proposals' | 'notes' | 'review';
type GroupKey = keyof NoteTree;

type Row =
  | { type: 'group'; key: string; level: 0; label: string; count: number; open: boolean }
  | { type: 'folder'; key: string; level: 1; label: string; open: boolean }
  | { type: 'note'; key: string; level: 2; note: NoteSummary };

const OPEN_KEY = 'niu:notes:treeOpen';

function loadOpenMap(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

const matchesFilter = (n: NoteSummary, filter: Filter) =>
  filter === 'all' ||
  (filter === 'proposals' && n.isProposal) ||
  (filter === 'notes' && !n.isProposal) ||
  (filter === 'review' && n.isProposal && n.status === 'review');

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
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ q: string; ids: Set<string> }>({ q: '', ids: new Set() });
  const [showArchive, setShowArchive] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(loadOpenMap);
  const [focusKey, setFocusKey] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; note: NoteSummary } | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [draft, setDraft] = useState<Omit<NoteDraftRequest, 'seq'> | null>(null);
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const q = query.trim().toLowerCase();

  useEffect(() => {
    if (!q) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      searchNotes(domain, q, showArchive)
        .then((ids) => {
          if (!cancelled) setHits({ q, ids: new Set(ids) });
        })
        .catch(() => undefined); // title matches still work
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q, domain, tree, showArchive]);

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

  const reviewCount = useMemo(
    () => allTreeNotes(tree).filter((n) => matchesFilter(n, 'review')).length,
    [tree]
  );

  const narrowed = Boolean(q) || filter !== 'all';

  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!tree) return out;
    const match = (n: NoteSummary) =>
      matchesFilter(n, filter) &&
      (!q || n.title.toLowerCase().includes(q) || (hits.q === q && hits.ids.has(n.id)));
    const groups: Array<{ id: GroupKey; label: string; defaultOpen: boolean }> = [
      { id: 'session', label: 'This session', defaultOpen: true },
      { id: 'project', label: 'This project', defaultOpen: false },
      { id: 'all', label: 'All vault', defaultOpen: !tree.session.length && !tree.project.length },
      ...(showArchive ? [{ id: 'archived' as const, label: 'Archived', defaultOpen: true }] : []),
    ];
    for (const g of groups) {
      const notes = tree[g.id].filter(match);
      // An empty "Archived" header still shows, so the toggle visibly does something.
      const keepEmpty = (g.id === 'session' && sessionId) || g.id === 'archived';
      if (!notes.length && (narrowed || !keepEmpty)) continue;
      const open = narrowed || (openMap[g.id] ?? g.defaultOpen);
      out.push({ type: 'group', key: g.id, level: 0, label: g.label, count: notes.length, open });
      if (!open) continue;
      const folders = new Map<string, NoteSummary[]>();
      for (const n of notes) folders.set(n.folder, [...(folders.get(n.folder) || []), n]);
      for (const folder of [...folders.keys()].sort((a, b) => a.localeCompare(b))) {
        const key = `${g.id}/${folder}`;
        const folderOpen = narrowed || (openMap[key] ?? true);
        out.push({ type: 'folder', key, level: 1, label: folder || '(root)', open: folderOpen });
        if (!folderOpen) continue;
        for (const note of folders.get(folder)!.sort((a, b) => a.title.localeCompare(b.title))) {
          out.push({ type: 'note', key: `${g.id}:${note.id}`, level: 2, note });
        }
      }
    }
    return out;
  }, [tree, q, filter, hits, openMap, sessionId, narrowed, showArchive]);

  const setOpen = (key: string, open: boolean) => {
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
      else if (row.type !== 'note') focusRow(index + 1);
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
    else if (row.type === 'note' && e.shiftKey && e.key === 'F10') {
      const rect = e.currentTarget.getBoundingClientRect();
      setMenu({ x: rect.left + 24, y: rect.bottom, note: row.note });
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
      await setNoteStatus(note.id, note.version, status);
      notify(`${note.title}: ${STATUS_LABEL[status].toLowerCase()}`, 'success');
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

  const menuGroups = (note: NoteSummary): TerminalContextMenuGroup[] => {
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
            id: 'compare',
            label: 'Compare with previous',
            disabled: note.version < 2,
            onSelect: () => onOpenInNotes(note.id, true),
          },
        ],
      },
      {
        id: 'ref',
        items: [
          {
            id: 'insert',
            label: 'Insert reference in prompt',
            onSelect: () => onInsertReference(`[[${note.id}]] (vault file: ${note.relPath})`),
          },
          { id: 'wikilink', label: 'Copy [[wikilink]]', onSelect: () => copy(`[[${note.id}]]`, 'wikilink') },
          { id: 'path', label: 'Copy file path', onSelect: () => copy(note.relPath, 'vault path') },
          {
            id: 'new',
            label: 'New note in folder',
            onSelect: () => startDraft(note.isProposal, note.folder || undefined),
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
            onSelect: () => void restoreProposal(note, sessionId, notify).then(reload),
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
          action('approved', `Approve v${note.version}`, t.green),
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
    return groups;
  };

  const empty = tree && allTreeNotes(tree).length === 0 && !(showArchive && tree.archived.length);
  const filters: Array<[Filter, string]> = [
    ['all', 'All'],
    ['proposals', 'Proposals'],
    ['notes', 'Notes'],
    ['review', reviewCount ? `Review ${reviewCount}` : 'Review'],
  ];

  const createButtons = (
    <div className="flex items-center justify-center gap-2">
      <button
        type="button"
        onClick={() => startDraft(false)}
        className="px-2 py-0.5 rounded"
        style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
      >
        New note
      </button>
      <button
        type="button"
        onClick={() => startDraft(true)}
        className="px-2 py-0.5 rounded"
        style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
      >
        New proposal
      </button>
    </div>
  );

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
              title="New note or proposal"
              aria-label="New note or proposal"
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
              </div>
            )}
          </div>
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
              {label}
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
            <div>No notes yet</div>
            {createButtons}
          </div>
        )}
        {!empty && !narrowed && sessionId && tree && tree.session.length === 0 && (
          <div className="px-3 py-2 text-center space-y-2 text-[11px]" style={{ color: t.textMuted }}>
            <div>Nothing from this session yet. Ask the lead to write a proposal, or start one.</div>
            {createButtons}
          </div>
        )}
        {tree && !empty && narrowed && rows.length === 0 && (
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
            return (
              <button
                key={row.key}
                {...common}
                aria-expanded={row.open}
                onClick={() => setOpen(row.key, !row.open)}
                className={`w-full flex items-center gap-1 py-1 pr-2 text-left niu-hover-surface ${
                  group ? 'uppercase text-[10px] font-semibold' : ''
                }`}
                style={{ paddingLeft: 6 + row.level * 12, color: group ? t.textMuted : t.textSecondary }}
              >
                <Chevron className="w-3 h-3 shrink-0" />
                <span className="truncate flex-1">{row.label}</span>
                {row.type === 'group' && <span>{row.count}</span>}
              </button>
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
              style={{ paddingLeft: 30, backgroundColor: selected ? t.bgElevated : undefined }}
              title={`${n.title}\n${n.author} · ${new Date(n.updatedAt).toLocaleString()}\n${n.relPath}`}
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
              {(n.conflict || n.domain === 'UNASSIGNED') && (
                <AlertTriangle
                  className="w-3 h-3 shrink-0"
                  style={{ color: t.yellow }}
                  aria-label={n.conflict ? 'Has a conflict' : 'Unsorted'}
                />
              )}
              {n.isProposal && <NoteStatusChip status={n.status} t={t} />}
              <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                v{n.version}
              </span>
            </button>
          );
        })}
      </div>

      {menu && (
        <TerminalContextMenu
          x={menu.x}
          y={menu.y}
          groups={menuGroups(menu.note)}
          onClose={() => setMenu(null)}
          ariaLabel={`Actions for ${menu.note.title}`}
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
