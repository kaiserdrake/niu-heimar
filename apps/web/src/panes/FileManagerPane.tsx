import { SidebarSearch, useSidebarToolbar } from '../components/SidebarSearch';
import { useSessionFilter } from '../lib/sessionFilters';
import { SidebarViewMenu, RadioPill, FilterGroup } from '../components/SidebarViewMenu';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  useCallback,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  File as FileIcon,
  FileSymlink,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Lock,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  Download,
} from 'lucide-react';
import { errorMessage } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  TerminalContextMenu,
  type TerminalContextMenuGroup,
  type TerminalContextMenuItem,
} from '../components/TerminalContextMenu';
import type { ToastItem } from '../components/Toast';
import {
  FilesApiError,
  MAX_FILE_BYTES,
  deletePath,
  downloadFile,
  fileStatus,
  listDir,
  makeDir,
  renamePath,
  uploadFiles,
  type ConflictChoice,
} from '../lib/filesApi';
import type { ThemeTokens } from '../theme';
import type { FileEntry, FileStatusEntry } from '../types';

export interface FileManagerPaneProps {
  sessionId: string;
  t: ThemeTokens;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  /** Changes when agent activity may have touched files. */
  dirtySeq: number;
  /** Puts a file or folder reference into the chat prompt. */
  onInsertPath: (path: string) => void;
  /** A file row was clicked. */
  onOpenFile: (path: string) => void;
}

interface Listing {
  entries: FileEntry[];
  truncated: boolean;
}

interface Row {
  path: string;
  name: string;
  depth: number;
  type: FileEntry['type'];
  ignored: boolean;
  locked: boolean;
  /** Deleted in git and gone from disk. */
  ghost: boolean;
}

type TreeItem = { row: Row } | { note: string; key: string; depth: number; spinner?: boolean };

/** Expanded folders per session, kept for the lifetime of the page. */
const expandedBySession = new Map<string, Set<string>>();
const REFRESH_DEBOUNCE_MS = 1500;
const LONG_PRESS_MS = 500;

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const isUnder = (path: string, dir: string) => dir === '' || path === dir || path.startsWith(`${dir}/`);

const KIND_RANK: Record<FileStatusEntry['kind'], number> = {
  conflict: 5,
  modified: 4,
  deleted: 3,
  renamed: 2,
  added: 1,
  untracked: 0,
};

function kindStyle(kind: FileStatusEntry['kind'], t: ThemeTokens) {
  switch (kind) {
    case 'conflict':
      return { letter: '!', color: t.red, bold: true };
    case 'modified':
      return { letter: 'M', color: t.yellow };
    case 'deleted':
      return { letter: 'D', color: t.red };
    case 'renamed':
      return { letter: 'R', color: t.blue };
    case 'added':
      return { letter: 'A', color: t.green };
    case 'untracked':
      return { letter: '?', color: t.green, faded: true };
  }
}

interface RollUp {
  top: FileStatusEntry['kind'];
  counts: Partial<Record<FileStatusEntry['kind'], number>>;
}

function indexStatus(entries: FileStatusEntry[]) {
  const byPath = new Map<string, FileStatusEntry>();
  for (const raw of entries) {
    const entry = { ...raw, path: raw.path.replace(/\/$/, '') };
    const prev = byPath.get(entry.path);
    if (!prev || KIND_RANK[entry.kind] > KIND_RANK[prev.kind]) byPath.set(entry.path, entry);
  }
  const folders = new Map<string, RollUp>();
  for (const entry of byPath.values()) {
    for (let dir = parentOf(entry.path); dir; dir = parentOf(dir)) {
      const roll = folders.get(dir) ?? { top: entry.kind, counts: {} };
      if (KIND_RANK[entry.kind] > KIND_RANK[roll.top]) roll.top = entry.kind;
      roll.counts[entry.kind] = (roll.counts[entry.kind] ?? 0) + 1;
      folders.set(dir, roll);
    }
  }
  return { byPath, folders };
}

const compareRows = (a: Row, b: Row) =>
  Number(b.type === 'dir') - Number(a.type === 'dir') ||
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

function nameProblem(name: string): string | null {
  if (!name) return 'Enter a name.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  if (/[/\\\0]/.test(name)) return 'Names cannot contain / or \\.';
  return null;
}

export function FileManagerPane(props: FileManagerPaneProps) {
  if (!props.sessionId) {
    return (
      <div
        className="flex-1 p-6 text-center text-xs font-mono"
        style={{ backgroundColor: props.t.bgChrome, color: props.t.textMuted }}
      >
        Select a session to browse its files
      </div>
    );
  }
  return <FileTree {...props} />;
}

function FileTree({ sessionId, t, notify, dirtySeq, onInsertPath, onOpenFile }: FileManagerPaneProps) {
  const [dirs, setDirs] = useState<Record<string, Listing>>({});
  const [status, setStatus] = useState<{ isRepo: boolean; entries: FileStatusEntry[] } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => expandedBySession.get(sessionId) ?? new Set()
  );
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [root, setRoot] = useState('');
  const [problem, setProblem] = useState<{ gone: boolean; message: string } | null>(null);
  const [focusPath, setFocusPath] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; row: Row | null } | null>(null);
  const [newFolder, setNewFolder] = useState<{ dir: string; name: string } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    row: Row;
    items: string | null;
    dirty: number;
  } | null>(null);
  const [conflict, setConflict] = useState<{
    names: string[];
    resolve: (choice: ConflictChoice | null) => void;
  } | null>(null);
  const [busy, setBusy] = useState('');
  const [query, setQuery] = useSessionFilter('files:query', sessionId, '');
  const [view, setView] = useSessionFilter<'all' | 'modified'>('files:view', sessionId, 'all');
  const [viewOpen, setViewOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const filterName = useId();
  const { searchRef, toolbarRef, rootRef, narrow } = useSidebarToolbar(setViewOpen, triggerRef);
  /** Folders opened by the active filter; kept apart from `expanded` so 'Show All' restores it. */
  const autoOpenRef = useRef<Set<string>>(new Set());
  const modifiedRequested = useRef(new Set<string>());

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  expandedBySession.set(sessionId, expanded);

  const rowEls = useRef(new Map<string, HTMLDivElement>());
  const fileInput = useRef<HTMLInputElement | null>(null);
  const uploadDir = useRef('');
  /** Only the newest response per path is applied. */
  const requestSeq = useRef(new Map<string, number>());

  const collapse = (path: string) =>
    setExpanded((prev) => new Set([...prev].filter((p) => !isUnder(p, path))));

  const loadDir = useCallback(
    async (path: string) => {
      const seq = (requestSeq.current.get(path) ?? 0) + 1;
      requestSeq.current.set(path, seq);
      setLoading((prev) => new Set(prev).add(path));
      try {
        const res = await listDir(sessionId, path);
        if (requestSeq.current.get(path) !== seq) return;
        setDirs((prev) => ({ ...prev, [path]: { entries: res.entries, truncated: res.truncated } }));
        setRoot(res.root);
        if (!path) setProblem(null);
      } catch (err) {
        if (requestSeq.current.get(path) !== seq) return;
        if (err instanceof FilesApiError && err.status === 404 && path) {
          // The folder is gone.
          setDirs(({ [path]: _gone, ...rest }) => rest);
          setExpanded((prev) => new Set([...prev].filter((p) => !isUnder(p, path))));
        } else {
          setProblem({
            gone: err instanceof FilesApiError && err.status === 404,
            message: errorMessage(err),
          });
        }
      } finally {
        if (requestSeq.current.get(path) === seq) {
          setLoading((prev) => new Set([...prev].filter((p) => p !== path)));
        }
      }
    },
    [sessionId]
  );

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await fileStatus(sessionId));
    } catch {
      // The listing reports connection and session errors; keep the last badges.
    }
  }, [sessionId]);

  const refresh = useCallback(() => {
    void loadStatus();
    void loadDir('');
    expandedRef.current.forEach((path) => void loadDir(path));
    autoOpenRef.current.forEach((path) => void loadDir(path));
  }, [loadDir, loadStatus]);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const pendingRefresh = useRef<number | null>(null);
  const seenDirty = useRef(dirtySeq);
  useEffect(() => {
    if (seenDirty.current === dirtySeq) return;
    seenDirty.current = dirtySeq;
    // Not rescheduled while pending, so a busy agent can't postpone it forever.
    if (pendingRefresh.current !== null) return;
    pendingRefresh.current = window.setTimeout(() => {
      pendingRefresh.current = null;
      if (!document.hidden) refresh();
    }, REFRESH_DEBOUNCE_MS);
  }, [dirtySeq, refresh]);
  useEffect(
    () => () => {
      if (pendingRefresh.current !== null) window.clearTimeout(pendingRefresh.current);
    },
    []
  );

  const { byPath, folders } = useMemo(() => indexStatus(status?.entries ?? []), [status]);

  const q = query.trim().toLowerCase();
  const modifiedOnly = view === 'modified';

  /** Folders above any loaded entry whose path matches the search. */
  const matchAncestors = useMemo(() => {
    const set = new Set<string>();
    if (!q) return set;
    for (const [dir, listing] of Object.entries(dirs)) {
      for (const e of listing.entries) {
        const path = join(dir, e.name);
        if (!path.toLowerCase().includes(q)) continue;
        for (let up = parentOf(path); up; up = parentOf(up)) set.add(up);
      }
    }
    return set;
  }, [dirs, q]);

  const autoOpen = useMemo(() => {
    const set = new Set(matchAncestors);
    if (modifiedOnly) for (const dir of folders.keys()) set.add(dir);
    return set;
  }, [matchAncestors, modifiedOnly, folders]);
  autoOpenRef.current = autoOpen;

  // Fetch the folders the filter opens, once each.
  useEffect(() => {
    if (!modifiedOnly) {
      modifiedRequested.current.clear();
      return;
    }
    for (const dir of folders.keys()) {
      if (dirs[dir] || modifiedRequested.current.has(dir)) continue;
      modifiedRequested.current.add(dir);
      void loadDir(dir);
    }
  }, [modifiedOnly, folders, dirs, loadDir]);

  const isOpen = (row: Row) => row.type === 'dir' && (expanded.has(row.path) || autoOpen.has(row.path));

  const visible = (row: Row) => {
    if (modifiedOnly && !byPath.has(row.path) && !folders.has(row.path)) {
      let inUntracked = false;
      for (let dir = parentOf(row.path); dir && !inUntracked; dir = parentOf(dir)) {
        inUntracked = byPath.get(dir)?.kind === 'untracked';
      }
      if (!inUntracked) return false;
    }
    return !q || row.path.toLowerCase().includes(q) || matchAncestors.has(row.path);
  };

  const items = useMemo(() => {
    const out: TreeItem[] = [];
    const deleted = [...byPath.values()].filter((e) => e.kind === 'deleted').map((e) => e.path);

    const walk = (dir: string, depth: number, parent: Row | null) => {
      const listing = dirs[dir];
      if (!listing && !parent?.ghost) return;
      const rows = new Map<string, Row>();
      for (const e of listing?.entries ?? []) {
        rows.set(e.name, {
          path: join(dir, e.name),
          name: e.name,
          depth,
          type: e.type,
          ignored: e.ignored || Boolean(parent?.ignored),
          locked: Boolean(e.locked || parent?.locked || e.name === '.git'),
          ghost: false,
        });
      }
      // Ghost rows: deleted files, plus the folders that disappeared with them.
      for (const path of deleted) {
        if (!isUnder(path, dir)) continue;
        const rest = dir ? path.slice(dir.length + 1) : path;
        const name = rest.split('/')[0];
        if (!name || rows.has(name) || listing?.truncated) continue;
        rows.set(name, {
          path: join(dir, name),
          name,
          depth,
          type: rest.includes('/') ? 'dir' : 'file',
          ignored: false,
          locked: false,
          ghost: true,
        });
      }
      for (const row of [...rows.values()].sort(compareRows)) {
        if (!visible(row)) continue;
        out.push({ row });
        if (newFolder?.dir === row.path) out.push({ note: '', key: '__new', depth: depth + 1 });
        if (isOpen(row)) {
          if (!row.ghost && !dirs[row.path]) {
            out.push({ note: 'Loading…', key: `${row.path}/__loading`, depth: depth + 1, spinner: true });
          } else {
            walk(row.path, depth + 1, row);
          }
        }
      }
      if (listing?.truncated) {
        out.push({ note: '+ more entries (truncated)', key: `${dir}/__more`, depth });
      }
    };

    if (newFolder?.dir === '') out.push({ note: '', key: '__new', depth: 0 });
    walk('', 0, null);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirs, expanded, autoOpen, byPath, folders, q, modifiedOnly, matchAncestors, newFolder?.dir]);

  const rows = useMemo(() => items.flatMap((i) => ('row' in i ? [i.row] : [])), [items]);
  const tabPath = rows.some((r) => r.path === focusPath) ? focusPath : rows[0]?.path;

  const focusRow = (path: string) => {
    setFocusPath(path);
    rowEls.current.get(path)?.focus();
  };

  const expand = (row: Row) => {
    if (row.type !== 'dir' || row.name === '.git') return;
    setExpanded((prev) => new Set(prev).add(row.path));
    if (!row.ghost) void loadDir(row.path);
  };
  const toggle = (row: Row) => (isOpen(row) ? collapse(row.path) : expand(row));

  const startNewFolder = (dir: string) => {
    if (dir) {
      setExpanded((prev) => new Set(prev).add(dir));
      if (!dirs[dir]) void loadDir(dir);
    }
    setNewFolder({ dir, name: '' });
  };

  const commitNewFolder = async () => {
    if (!newFolder || busy) return;
    const { dir } = newFolder;
    const name = newFolder.name.trim();
    const bad = nameProblem(name);
    if (bad) {
      notify(bad, 'error');
      return;
    }
    setBusy('Creating folder…');
    try {
      await makeDir(sessionId, join(dir, name));
      setNewFolder(null);
      refresh();
    } catch (err) {
      notify(`Could not create folder: ${errorMessage(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const pickFiles = (dir: string) => {
    uploadDir.current = dir;
    fileInput.current?.click();
  };

  const upload = async (dir: string, picked: File[]) => {
    if (picked.length === 0) return;
    if (busy) {
      notify('Wait for the current operation to finish', 'error');
      return;
    }
    const tooBig = picked.filter((f) => f.size > MAX_FILE_BYTES);
    if (tooBig.length > 0) {
      notify(`Over the 25 MB limit, not uploaded: ${tooBig.map((f) => f.name).join(', ')}`, 'error');
    }
    const files = picked.filter((f) => f.size <= MAX_FILE_BYTES);
    if (files.length === 0) return;
    setBusy(`Uploading ${files.length} file${files.length === 1 ? '' : 's'}…`);
    try {
      const listing = await listDir(sessionId, dir);
      const count = await uploadFiles(
        sessionId,
        dir,
        files,
        new Set(listing.entries.map((e) => e.name)),
        (names) =>
          new Promise((resolve) =>
            setConflict({
              names,
              resolve: (choice) => {
                setConflict(null);
                resolve(choice);
              },
            })
          )
      );
      if (count > 0) notify(`Uploaded ${count} file${count === 1 ? '' : 's'} to ${dir || '/'}`, 'success');
    } catch (err) {
      notify(`Upload failed: ${errorMessage(err)}`, 'error');
    } finally {
      setBusy('');
      if (dir) setExpanded((prev) => new Set(prev).add(dir));
      refresh();
      if (dir) void loadDir(dir);
    }
  };

  const askDelete = async (row: Row) => {
    if (row.locked || row.ghost) return;
    const dirty = [...byPath.values()].filter(
      (e) => e.kind !== 'untracked' && e.kind !== 'deleted' && isUnder(e.path, row.path)
    ).length;
    setDeleteTarget({ row, dirty, items: null });
    if (row.type !== 'dir') return;
    let listing: Listing | undefined = dirs[row.path];
    try {
      listing ??= await listDir(sessionId, row.path);
    } catch {
      return;
    }
    const n = listing.entries.length;
    const items = `${n}${listing.truncated ? '+' : ''} item${n === 1 ? '' : 's'}`;
    setDeleteTarget((prev) => (prev?.row.path === row.path ? { ...prev, items } : prev));
  };

  const startRename = (row: Row) => {
    if (row.locked || row.ghost || row.name === '.git') return;
    setNewFolder(null);
    setRenaming({ path: row.path, name: row.name });
  };

  const commitRename = async () => {
    if (!renaming || busy) return;
    const { path } = renaming;
    const name = renaming.name.trim();
    if (name === nameOf(path)) {
      setRenaming(null);
      return;
    }
    const bad = nameProblem(name);
    if (bad) {
      notify(bad, 'error');
      return;
    }
    setBusy('Renaming…');
    try {
      const done = await renamePath(sessionId, path, name);
      setRenaming(null);
      // Anything open under the old path is stale now.
      collapse(path);
      notify(`Renamed to ${done.path}`, 'success');
      refresh();
      focusRow(done.path);
    } catch (err) {
      notify(`Rename failed: ${errorMessage(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const { row } = deleteTarget;
    setDeleteTarget(null);
    setBusy('Deleting…');
    try {
      await deletePath(sessionId, row.path);
      notify(`Deleted ${row.path}`, 'success');
    } catch (err) {
      // Already gone: just refresh.
      if (!(err instanceof FilesApiError && err.status === 404)) {
        notify(`Delete failed: ${errorMessage(err)}`, 'error');
      }
    } finally {
      setBusy('');
      collapse(row.path);
      refresh();
      focusRow(parentOf(row.path));
    }
  };

  const copyPath = async (path: string) => {
    if (await copyTextToClipboard(path)) notify('Path copied', 'success');
    else notify('Clipboard is not available', 'error');
  };

  const menuGroups = (row: Row | null): TerminalContextMenuGroup[] => {
    const icon = 'w-3.5 h-3.5';
    const item = (
      id: string,
      label: string,
      Icon: typeof Copy,
      onSelect: () => void,
      accentColor?: string
    ): TerminalContextMenuItem => ({ id, label, icon: <Icon className={icon} />, onSelect, accentColor });
    const reload = item('refresh', 'Refresh', RefreshCw, refresh);
    const mkdir = (dir: string) => item('mkdir', 'New folder…', FolderPlus, () => startNewFolder(dir));
    const up = (dir: string, label = 'Upload file(s)…') => item('upload', label, Upload, () => pickFiles(dir));
    const group = (id: string, ...list: TerminalContextMenuItem[]) => ({ id, items: list });

    if (!row) return [group('root', mkdir(''), up(''), reload)];
    if (row.locked || row.ghost) return [group('locked', reload)];
    const del = item('delete', 'Delete…', Trash2, () => void askDelete(row), t.red);
    const rename = item('rename', 'Rename…', Pencil, () => startRename(row));
    const insert = item('insert', 'Insert into chat', MessageSquarePlus, () => insertPath(row));
    if (row.type === 'dir') {
      return [group('create', insert, mkdir(row.path), up(row.path)), group('edit', rename), group('view', reload), group('delete', del)];
    }
    const download = item('download', 'Download', Download, () => {
      downloadFile(sessionId, row.path, row.name).catch((err: Error) => notify(`Download failed: ${err.message}`, 'error'));
    });
    return [
      group(
        'file',
        insert,
        ...(row.type === 'file' ? [download] : []),
        up(parentOf(row.path), 'Upload file(s) here…'),
        item('copy', 'Copy relative path', Copy, () => void copyPath(row.path))
      ),
      group('edit', rename),
      group('delete', del),
    ];
  };

  const insertPath = (row: Row) => onInsertPath(row.type === 'dir' ? `${row.path}/` : row.path);

  const openMenuAt = (el: Element, row: Row | null) => {
    const rect = el.getBoundingClientRect();
    setMenu({ x: rect.left + 24, y: rect.bottom, row });
  };

  const onRowKeyDown = (e: KeyboardEvent, row: Row) => {
    if (e.target !== e.currentTarget) return;
    const index = rows.findIndex((r) => r.path === row.path);
    const open = isOpen(row);
    if (e.key === 'ArrowDown') focusRow(rows[Math.min(rows.length - 1, index + 1)].path);
    else if (e.key === 'ArrowUp') focusRow(rows[Math.max(0, index - 1)].path);
    else if (e.key === 'Home') focusRow(rows[0].path);
    else if (e.key === 'End') focusRow(rows[rows.length - 1].path);
    else if (e.key === 'ArrowRight') {
      if (!open) expand(row);
      else if (rows[index + 1] && parentOf(rows[index + 1].path) === row.path) focusRow(rows[index + 1].path);
    } else if (e.key === 'ArrowLeft') {
      if (open) collapse(row.path);
      else if (parentOf(row.path)) focusRow(parentOf(row.path));
    } else if (e.key === 'Enter') {
      toggle(row);
      if (row.type !== 'dir') onOpenFile(row.path);
    }
    else if (e.key === 'Delete') void askDelete(row);
    else if (e.key === 'F2') startRename(row);
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) openMenuAt(e.currentTarget, row);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  useEffect(() => cancelPress, []);

  const longPress = (row: Row) => ({
    onPointerDown: (e: PointerEvent) => {
      cancelPress();
      press.current = null;
      if (e.pointerType === 'mouse') return;
      const { clientX: x, clientY: y } = e;
      const state = { x, y, fired: false, timer: 0 };
      state.timer = window.setTimeout(() => {
        state.fired = true;
        setMenu({ x, y, row });
      }, LONG_PRESS_MS);
      press.current = state;
    },
    onPointerMove: (e: PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) cancelPress();
    },
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    // Suppresses the emulated mouse events that would otherwise close the menu.
    onTouchEnd: (e: { preventDefault: () => void }) => {
      if (press.current?.fired) e.preventDefault();
    },
  });

  const dropTarget = (dir: string, allowed: boolean) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      if (allowed) void upload(dir, Array.from(e.dataTransfer.files));
    },
  });

  const moreButton = (row: Row | null, label: string) => (
    <button
      type="button"
      tabIndex={row ? -1 : 0}
      aria-label={label}
      aria-haspopup="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        openMenuAt(e.currentTarget, row);
      }}
      className={`p-0.5 rounded shrink-0 niu-hover-surface ${row ? 'niu-file-more' : ''}`}
      style={{ color: t.textSecondary }}
    >
      <MoreHorizontal className="w-3.5 h-3.5" />
    </button>
  );

  const renderRow = (row: Row) => {
    const isDir = row.type === 'dir';
    const open = isOpen(row);
    const own = byPath.get(row.path);
    const roll = isDir && !open ? folders.get(row.path) : undefined;
    const badge = own ? kindStyle(own.kind, t) : null;
    const Icon =
      row.name === '.git' ? Lock : isDir ? (open ? FolderOpen : Folder) : row.type === 'symlink' ? FileSymlink : FileIcon;
    const Chevron = open ? ChevronDown : ChevronRight;
    const muted = row.ignored || row.name === '.git';

    return (
      <div
        key={row.path}
        ref={(el) => {
          if (el) rowEls.current.set(row.path, el);
          else rowEls.current.delete(row.path);
        }}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-expanded={isDir && row.name !== '.git' ? open : undefined}
        aria-selected={tabPath === row.path}
        tabIndex={tabPath === row.path ? 0 : -1}
        title={own?.origPath ? `← ${own.origPath}` : undefined}
        className="niu-file-row niu-hover-surface flex items-center gap-1.5 py-1 pr-2 text-[12px] font-sans cursor-pointer"
        style={{ backgroundColor: focusPath === row.path ? t.bgElevated : undefined, paddingLeft: 6 + row.depth * 12 }}
        onFocus={() => setFocusPath(row.path)}
        onClick={() => {
          if (press.current?.fired) {
            press.current = null;
            return;
          }
          focusRow(row.path);
          toggle(row);
          if (row.type !== 'dir') onOpenFile(row.path);
        }}
        // The two clicks before this toggle a folder twice, leaving it as it was.
        onDoubleClick={() => insertPath(row)}
        onKeyDown={(e) => onRowKeyDown(e, row)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          cancelPress();
          setFocusPath(row.path);
          setMenu({ x: e.clientX, y: e.clientY, row });
        }}
        {...longPress(row)}
        {...dropTarget(isDir ? row.path : parentOf(row.path), !row.locked && !row.ghost)}
      >
        <span className="w-3 shrink-0 inline-flex" style={{ color: t.textMuted }}>
          {isDir && row.name !== '.git' && <Chevron className="w-3 h-3" />}
        </span>
        <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: muted || row.ghost ? t.textMuted : t.textSecondary }} />
        {renaming?.path === row.path ? (
          <input
            autoFocus
            aria-label={`New name for ${row.name}`}
            value={renaming.name}
            onFocus={(e) => {
              // Select the name without its extension, as most file managers do.
              const dot = row.type === 'dir' ? -1 : renaming.name.lastIndexOf('.');
              e.currentTarget.setSelectionRange(0, dot > 0 ? dot : renaming.name.length);
            }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') void commitRename();
              else if (e.key === 'Escape') {
                setRenaming(null);
                focusRow(row.path);
              } else return;
              e.preventDefault();
            }}
            onBlur={() => {
              if (!busy) setRenaming(null);
            }}
            className="flex-1 min-w-0 rounded px-1 outline-none"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.blue}`, color: t.textPrimary }}
          />
        ) : (
          <span
            className={`flex-1 min-w-0 truncate ${row.ghost ? 'line-through' : ''}`}
            style={{ color: muted || row.ghost ? t.textMuted : t.textPrimary, opacity: row.ignored ? 0.75 : 1 }}
          >
            {row.name}
          </span>
        )}
        {roll && (
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            title={Object.entries(roll.counts)
              .map(([kind, n]) => `${n} ${kind}`)
              .join(', ')}
            style={{ backgroundColor: kindStyle(roll.top, t).color }}
          />
        )}
        {badge && (
          <span
            className="w-3 text-center shrink-0"
            aria-label={own?.kind}
            style={{ color: badge.color, fontWeight: badge.bold ? 700 : 500, opacity: badge.faded ? 0.65 : 1 }}
          >
            {badge.letter}
          </span>
        )}
        {moreButton(row, `Actions for ${row.name}`)}
      </div>
    );
  };

  const renderItem = (item: TreeItem) => {
    if ('row' in item) return renderRow(item.row);
    if (item.key === '__new' && newFolder) {
      return (
        <div
          key="__new"
          className="flex items-center gap-1.5 pr-1.5"
          style={{ height: 22, paddingLeft: 22 + item.depth * 12 }}
        >
          <FolderPlus className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
          <input
            autoFocus
            aria-label="New folder name"
            placeholder="folder name"
            value={newFolder.name}
            onChange={(e) => setNewFolder({ ...newFolder, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitNewFolder();
              else if (e.key === 'Escape') setNewFolder(null);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            onBlur={() => {
              if (!busy) setNewFolder(null);
            }}
            className="flex-1 min-w-0 rounded px-1 outline-none"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.blue}`, color: t.textPrimary }}
          />
        </div>
      );
    }
    return (
      <div
        key={item.key}
        className="flex items-center gap-1.5"
        style={{ height: 22, paddingLeft: 22 + item.depth * 12, color: t.textMuted }}
      >
        {item.spinner && <Loader2 className="w-3 h-3 animate-spin" />}
        {item.note}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="flex-1 min-h-0 flex flex-col text-xs"
      style={{ backgroundColor: t.bgChrome }}
    >
      <div
        className="px-2.5 py-1.5 flex items-center gap-1.5 shrink-0"
        style={{ borderBottom: `1px solid ${t.borderSubtle}`, backgroundColor: t.bgChrome }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, row: null });
        }}
        {...dropTarget('', true)}
      >
        <div className="flex-1 min-w-0">
          <div className="truncate" style={{ color: t.textSecondary, direction: 'rtl', textAlign: 'left' }} title={root}>
            <bdi>{root || '…'}</bdi>
          </div>
          {status && !status.isRepo && <div style={{ color: t.textMuted }}>not a git repository</div>}
        </div>
        <button
          type="button"
          onClick={refresh}
          aria-label="Refresh files"
          title="Refresh"
          className="p-0.5 rounded shrink-0 niu-hover-surface"
          style={{ color: t.textSecondary }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading.size > 0 ? 'animate-spin' : ''}`} />
        </button>
        {moreButton(null, 'Actions for the root folder')}
      </div>

      <div ref={toolbarRef} className="relative p-2 flex items-center gap-1.5 shrink-0" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
        <SidebarSearch t={t} searchRef={searchRef} label="Search files" query={query} setQuery={setQuery}
          focusFirst={() => rows[0] && focusRow(rows[0].path)} focusCurrent={() => tabPath && focusRow(tabPath)} />
        <SidebarViewMenu t={t} narrow={narrow} open={viewOpen} onOpenChange={setViewOpen} triggerRef={triggerRef}>
          <FilterGroup t={t} label="Show">
            <RadioPill t={t} name={filterName} label="Show All" checked={!modifiedOnly} onChange={() => setView('all')} />
            <RadioPill t={t} name={filterName} label="Show modified" checked={modifiedOnly} onChange={() => setView('modified')} />
          </FilterGroup>
        </SidebarViewMenu>
      </div>

      {problem && (
        <div
          role="alert"
          className="px-2.5 py-2 flex items-start justify-between gap-2 shrink-0"
          style={{ color: t.red, backgroundColor: `${t.red}14` }}
        >
          <span className="min-w-0 break-words">
            {problem.gone ? 'Folder unavailable. It may have been moved or removed.' : problem.message}
          </span>
          <button type="button" onClick={refresh} className="underline shrink-0">
            Retry
          </button>
        </div>
      )}
      {busy && (
        <div role="status" className="px-2.5 py-1 flex items-center gap-1.5 shrink-0" style={{ color: t.cyan }}>
          <Loader2 className="w-3 h-3 animate-spin" /> {busy}
        </div>
      )}

      <div
        className="flex-1 min-h-0 overflow-auto py-1"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, row: null });
        }}
        {...dropTarget('', true)}
      >
        <div role="tree" aria-label="Files">
          {items.map(renderItem)}
        </div>
        {!dirs[''] && !problem && (
          <div className="px-3 py-2" style={{ color: t.textMuted }}>
            Loading…
          </div>
        )}
        {dirs[''] && items.length === 0 && (
          <div className="px-3 py-2" style={{ color: t.textMuted }}>
            {q || modifiedOnly ? 'No matching files.' : 'This folder is empty.'}
          </div>
        )}
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void upload(uploadDir.current, files);
        }}
      />

      {menu && (
        <TerminalContextMenu
          x={menu.x}
          y={menu.y}
          ariaLabel="File actions"
          groups={menuGroups(menu.row)}
          onClose={() => {
            setMenu(null);
            if (menu.row) focusRow(menu.row.path);
          }}
          bgElevated={t.bgElevated}
          border={t.border}
          borderSubtle={t.borderSubtle}
          textPrimary={t.textPrimary}
          textSecondary={t.textSecondary}
          textMuted={t.textMuted}
          accentBlue={t.blue}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={`Delete ${deleteTarget.row.type === 'dir' ? 'folder' : 'file'} “${nameOf(deleteTarget.row.path)}”?`}
          t={t}
          onClose={() => setDeleteTarget(null)}
          // Cancel comes first so it receives the initial focus.
          actions={[
            { label: 'Cancel', onClick: () => setDeleteTarget(null) },
            { label: 'Delete', onClick: () => void confirmDelete(), color: t.red },
          ]}
        >
          <div className="break-all" style={{ color: t.textSecondary }}>
            {deleteTarget.row.path}
            {deleteTarget.items && ` · ${deleteTarget.items}`}
          </div>
          {deleteTarget.dirty > 0 && (
            <div style={{ color: t.red }}>
              {deleteTarget.dirty} tracked file(s) have uncommitted changes. These will be lost.
            </div>
          )}
        </ConfirmDialog>
      )}

      {conflict && (
        <ConfirmDialog
          title={`${conflict.names.length} file${conflict.names.length === 1 ? '' : 's'} already exist${conflict.names.length === 1 ? 's' : ''}`}
          t={t}
          onClose={() => conflict.resolve(null)}
          actions={[
            { label: 'Skip', onClick: () => conflict.resolve('skip') },
            { label: 'Keep both', onClick: () => conflict.resolve('rename') },
            { label: 'Replace', onClick: () => conflict.resolve('replace'), color: t.red },
          ]}
        >
          <ul className="max-h-40 overflow-auto break-all" style={{ color: t.textSecondary }}>
            {conflict.names.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          <div style={{ color: t.textMuted }}>“Keep both” saves as name (1).ext.</div>
        </ConfirmDialog>
      )}
    </div>
  );
}
