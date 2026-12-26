import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Lock, Search, X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { DomainName, SessionRecord } from '../../types';
import { ALL_DOMAINS } from '../../lib/notesView';
import { subscribeNoteEvents } from '../../lib/noteWindows';
import { fetchNoteTree, searchNotes, type NoteTree, type TreeNote } from '../../lib/vaultApi';
import type { NotesTarget } from '../../views/NotesVaultView';
import type { ToastItem } from '../Toast';
import { mergeTrees, noteFolder, type MergedTree } from '../notes/noteRows';
import { NoteStatusChip } from '../notes/NotesTree';
import { MobileHeader } from './MobileHeader';
import { MobileNoteReader } from './MobileNoteReader';

export interface MobileNotesViewProps {
  activeDomain: DomainName;
  sessionId?: string;
  sessions: SessionRecord[];
  /** A request from elsewhere in the app to show a note. */
  target: NotesTarget | null;
  onTargetHandled: () => void;
  onLock: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  fontSize: number;
  t: ThemeTokens;
}

function useMobileNoteTree(activeDomain: DomainName, sessionId?: string) {
  const [state, setState] = useState<{ tree: MergedTree | null; error: string | null }>({ tree: null, error: null });
  const seqRef = useRef(0);

  const reload = useCallback(() => {
    const seq = ++seqRef.current;
    void Promise.allSettled(ALL_DOMAINS.map((d) => fetchNoteTree(d, d === activeDomain ? sessionId : undefined)))
      .then((results) => {
        if (seq !== seqRef.current) return;
        const trees = new Map<DomainName, NoteTree>();
        const failed: string[] = [];
        results.forEach((result, i) => {
          if (result.status === 'fulfilled') trees.set(ALL_DOMAINS[i], result.value);
          else failed.push(ALL_DOMAINS[i]);
        });
        setState({
          tree: mergeTrees(activeDomain, trees, ALL_DOMAINS),
          error: failed.length ? `Could not load ${failed.join(', ')} notes.` : null,
        });
      });
  }, [activeDomain, sessionId]);

  useEffect(() => {
    setState({ tree: null, error: null });
    reload();
    let timer: number | undefined;
    const unsubscribe = subscribeNoteEvents(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 250);
    });
    return () => {
      seqRef.current++;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [reload]);

  return { ...state, reload };
}

/** Ids of notes whose text matches `query`; title matching is done by the caller. */
function useContentHits(query: string, activeDomain: DomainName, sessionId?: string) {
  const [result, setResult] = useState<{ query: string; ids: Set<string>; failed: boolean } | null>(null);

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void Promise.allSettled(
        ALL_DOMAINS.map((d) => searchNotes(d, query, false, d === activeDomain ? sessionId : undefined)),
      ).then((results) => {
        if (cancelled) return;
        setResult({
          query,
          ids: new Set(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))),
          failed: results.some((r) => r.status === 'rejected'),
        });
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, activeDomain, sessionId]);

  return result?.query === query ? result : null;
}

interface FolderGroup {
  key: string;
  section: string;
  folder: string;
  notes: TreeNote[];
}

/** Live notes by section (the session's domain first) and folder. */
function groupByFolder(notes: TreeNote[], activeDomain: DomainName): FolderGroup[] {
  const order: string[] = [activeDomain, ...ALL_DOMAINS.filter((d) => d !== activeDomain), 'UNSORTED'];
  const groups = new Map<string, FolderGroup>();
  for (const note of notes) {
    const section = note.domain === 'UNASSIGNED' ? 'UNSORTED' : note.domain;
    const folder = noteFolder(note);
    const key = `${section}/${folder}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { key, section, folder, notes: [] }));
    group.notes.push(note);
  }
  for (const group of groups.values()) group.notes.sort((a, b) => a.title.localeCompare(b.title));
  return [...groups.values()].sort(
    (a, b) => order.indexOf(a.section) - order.indexOf(b.section) || a.folder.localeCompare(b.folder),
  );
}

/** Read-only notes for the mobile layout: a list by folder, search, and a full-screen reader. */
export function MobileNotesView({
  activeDomain,
  sessionId,
  sessions,
  target,
  onTargetHandled,
  onLock,
  notify,
  fontSize,
  t,
}: MobileNotesViewProps) {
  const vaultSessionId = sessionId || undefined;
  const { tree, error, reload } = useMobileNoteTree(activeDomain, vaultSessionId);
  const [query, setQuery] = useState('');
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set());
  /** Notes opened by following links; the last one is on screen. */
  const [history, setHistory] = useState<string[]>([]);

  useEffect(() => {
    if (!target) return;
    if (target.noteId) setHistory([target.noteId]);
    else if (target.draft) notify('Notes can only be created on the desktop.');
    onTargetHandled();
  }, [target?.seq]);

  const q = query.trim();
  const hits = useContentHits(q, activeDomain, vaultSessionId);
  const needle = q.toLowerCase();
  const matches = (n: TreeNote) => !q || n.title.toLowerCase().includes(needle) || Boolean(hits?.ids.has(n.id));

  const review = (tree?.review ?? []).filter(matches);
  const groups = groupByFolder((tree?.notes ?? []).filter(matches), activeDomain);

  const toggle = (key: string) =>
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const row = (note: TreeNote, key: string, detail?: string) => (
    <li key={key}>
      <button
        type="button"
        onClick={() => setHistory([note.id])}
        className="w-full min-h-[44px] px-4 py-2 flex items-center gap-2 text-left active:opacity-70"
        style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm break-words" style={{ color: t.textPrimary }}>{note.title}</span>
          {detail && <span className="block truncate text-[11px]" style={{ color: t.textMuted }}>{detail}</span>}
        </span>
        {note.isProposal && <NoteStatusChip status={note.status} t={t} />}
      </button>
    </li>
  );

  const heading = 'px-4 pt-4 pb-1 text-[11px] font-semibold tracking-wide';

  return (
    <>
      <MobileHeader
        title="Notes"
        subtitle="Read and review"
        rightActions={
          <button
            type="button"
            onClick={onLock}
            aria-label="Lock screen"
            className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
            style={{ color: t.textSecondary }}
          >
            <Lock size={17} strokeWidth={1.8} />
          </button>
        }
        t={t}
      />

      <div className="shrink-0 px-3 py-2" style={{ borderBottom: `1px solid ${t.border}` }}>
        <div className="flex items-center gap-2 rounded-lg px-2" style={{ backgroundColor: t.bgElevated }}>
          <Search className="w-4 h-4 shrink-0" style={{ color: t.textMuted }} />
          <input
            type="search"
            aria-label="Search notes"
            placeholder="Search notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 min-h-[40px] bg-transparent text-base outline-none"
            style={{ color: t.textPrimary }}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="p-2" style={{ color: t.textMuted }}>
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-4">
        {(error || hits?.failed) && (
          <div role="alert" className="px-4 py-2 flex items-center gap-3 text-xs" style={{ color: t.red }}>
            <span className="flex-1">{error ?? 'Some note text could not be searched.'}</span>
            {error && (
              <button type="button" onClick={reload} className="underline">
                Try again
              </button>
            )}
          </div>
        )}

        {!tree ? (
          <div className="flex justify-center py-10" style={{ color: t.textMuted }}>
            <Loader2 aria-label="Loading notes" className="w-5 h-5 animate-spin" />
          </div>
        ) : (
          <>
            {review.length > 0 && (
              <section>
                <h2 className={heading} style={{ color: t.yellow }}>FOR REVIEW ({review.length})</h2>
                <ul>
                  {review.map((note) =>
                    row(note, `review/${note.id}`, `${note.domain === 'UNASSIGNED' ? 'UNSORTED' : note.domain} · ${noteFolder(note)}`),
                  )}
                </ul>
              </section>
            )}

            {groups.map((group, i) => {
              // Search results are always expanded.
              const open = Boolean(q) || openFolders.has(group.key);
              return (
                <section key={group.key}>
                  {group.section !== groups[i - 1]?.section && (
                    <h2 className={heading} style={{ color: t.textMuted }}>{group.section}</h2>
                  )}
                  <button
                    type="button"
                    onClick={() => toggle(group.key)}
                    aria-expanded={open}
                    disabled={Boolean(q)}
                    className="w-full min-h-[44px] px-3 flex items-center gap-2 text-left text-[13px] active:opacity-70"
                    style={{ color: t.textSecondary, borderBottom: `1px solid ${t.borderSubtle}` }}
                  >
                    {open ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
                    <span className="min-w-0 flex-1 break-words">{group.folder || '(top level)'}</span>
                    <span className="text-[11px]" style={{ color: t.textMuted }}>{group.notes.length}</span>
                  </button>
                  {open && <ul className="pl-4">{group.notes.map((note) => row(note, note.id))}</ul>}
                </section>
              );
            })}

            {!review.length && !groups.length && (
              <div className="px-4 py-10 text-center text-sm" style={{ color: t.textMuted }}>
                {!q ? 'No notes.' : hits ? 'No matching notes.' : 'Searching…'}
              </div>
            )}
          </>
        )}
      </div>

      {history.length > 0 && (
        <MobileNoteReader
          key={history[history.length - 1]}
          noteId={history[history.length - 1]}
          activeDomain={activeDomain}
          sessionId={vaultSessionId}
          sessions={sessions}
          notes={tree ? [...tree.notes, ...tree.archived] : []}
          notesLoaded={Boolean(tree)}
          onNavigate={(id) => setHistory((prev) => [...prev, id])}
          onBack={() => setHistory((prev) => prev.slice(0, -1))}
          notify={notify}
          fontSize={fontSize}
          t={t}
        />
      )}
    </>
  );
}
