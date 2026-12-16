import { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';
import type { ToastItem } from '../components/Toast';
import { NoteCompare } from '../components/notes/NoteCompare';
import { NoteReader } from '../components/notes/NoteReader';
import { readSession } from '../lib/vaultApi';
import { isAllowedNote } from '../lib/notesViewModel';
import { allTreeNotes, NotesTree, useNoteTree, type NoteDraftRequest } from '../components/notes/NotesTree';

// ============================================================================
// Notes & Proposals: reader / compare in the middle, the notes tree on the right
// ============================================================================

const MIN_WIDTH = 280;
const MAX_WIDTH = 480;
const WIDTH_KEY = 'niu:notes:sidebarWidth';
const lastKey = (domain: DomainName) => `niu:notes:last:${domain}`;

/** A request from elsewhere in the app to show a note, or to start a new one. */
export interface NotesTarget {
  seq: number;
  noteId?: string;
  line?: number;
  compare?: boolean;
  draft?: { isProposal: boolean };
}

const clampWidth = (w: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));

export function NotesVaultView({
  activeDomain,
  sessionId,
  projectId,
  target,
  onTargetHandled,
  onInsertReference,
  notify,
  t,
}: {
  activeDomain: DomainName;
  sessionId: string;
  projectId?: string;
  target: NotesTarget | null;
  onTargetHandled: () => void;
  onInsertReference: (text: string) => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
  const data = useNoteTree(activeDomain, sessionId, 'full');
  const notes = allTreeNotes(data.tree);

  const [view, setView] = useState(() => ({
    domain: activeDomain,
    id: localStorage.getItem(lastKey(activeDomain)) || '',
    history: [] as string[],
    compare: false,
    highlightLine: undefined as { line: number; seq: number } | undefined,
  }));
  if (view.domain !== activeDomain) {
    setView({
      domain: activeDomain,
      id: localStorage.getItem(lastKey(activeDomain)) || '',
      history: [],
      compare: false,
      highlightLine: undefined,
    });
  }
  const { id: selectedId, history, compare, highlightLine } = view;
  // A stored, routed or linked id is only loaded once it is in the allowed tree, so the reader never
  // asks for a foreign note (the hub still enforces this for WORK through the session on each read).
  // Once a note has been allowed in this domain it stays mounted, so a note that is deleted or moved
  // away while open still shows the reader's own deleted state rather than vanishing.
  const okRef = useRef({ domain: activeDomain, ids: new Set<string>() });
  if (okRef.current.domain !== activeDomain) okRef.current = { domain: activeDomain, ids: new Set() };
  if (data.tree && isAllowedNote(selectedId, data.tree.notes, data.tree.archived)) okRef.current.ids.add(selectedId);
  const allowed = okRef.current.ids.has(selectedId);
  const readSid = readSession(activeDomain, sessionId);

  const navigate = (id: string, withCompare = false, lineTarget?: { line: number; seq: number }) =>
    setView((v) => ({
      ...v,
      id,
      compare: withCompare,
      highlightLine: lineTarget,
      history: v.id && v.id !== id ? [...v.history.slice(-30), v.id] : v.history,
    }));
  const back = () =>
    setView((v) =>
      v.history.length
        ? { ...v, id: v.history[v.history.length - 1], history: v.history.slice(0, -1), compare: false, highlightLine: undefined }
        : v
    );

  useEffect(() => {
    if (view.domain === activeDomain && selectedId) localStorage.setItem(lastKey(activeDomain), selectedId);
  }, [view, activeDomain, selectedId]);

  const draftSeqRef = useRef(0);
  const [draftRequest, setDraftRequest] = useState<NoteDraftRequest | null>(null);
  const requestDraft = (title: string, isProposal: boolean) =>
    setDraftRequest({ title, isProposal, seq: ++draftSeqRef.current });

  useEffect(() => {
    if (!target) return;
    if (target.noteId) {
      navigate(
        target.noteId,
        target.compare,
        target.line ? { line: target.line, seq: target.seq } : undefined
      );
    }
    if (target.draft) requestDraft('', target.draft.isProposal);
    onTargetHandled();
  }, [target?.seq]);

  useEffect(() => {
    if (!history.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.key !== 'ArrowLeft') return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('[data-note-window], input, textarea, .xterm')) return;
      e.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history.length]);

  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 320));
  useEffect(() => {
    localStorage.setItem(WIDTH_KEY, String(width));
  }, [width]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const startX = e.clientX;
    const startWidth = width;
    const move = (ev: PointerEvent) => setWidth(clampWidth(startWidth + (startX - ev.clientX) / zoom));
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  return (
    <div className="flex-1 flex min-w-0 overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <div
        className="flex-1 flex flex-col min-w-0 overflow-hidden"
        onDragStartCapture={(e) => {
          const section = data.tree?.sections.get(activeDomain);
          if (!section || ![...section.notes, ...section.archived].some(n => n.id === selectedId)) e.preventDefault();
        }}
      >
        {!selectedId || !allowed ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 font-mono text-xs" style={{ color: t.textMuted }}>
            <BookOpen className="w-6 h-6" />
            <div>{!data.tree && selectedId ? 'Loading…' : data.tree && notes.length === 0 ? 'No notes yet' : 'Pick a note from the tree'}</div>
          </div>
        ) : compare ? (
          <NoteCompare
            key={selectedId}
            noteId={selectedId}
            sessionId={readSid}
            t={t}
            onClose={() => setView((v) => ({ ...v, compare: false }))}
          />
        ) : (
          <NoteReader
            noteId={selectedId}
            domain={activeDomain}
            sessionId={sessionId}
            notes={[...notes, ...(data.tree?.archived ?? [])]}
            highlightLine={highlightLine}
            onNavigate={(id) => navigate(id)}
            onBack={history.length ? back : undefined}
            onCompare={() => setView((v) => ({ ...v, compare: true }))}
            onCreateNote={(title) => requestDraft(title, false)}
            onMissing={() => localStorage.removeItem(lastKey(activeDomain))}
            notify={notify}
            t={t}
          />
        )}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize notes tree"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          setWidth((w) => clampWidth(w + (e.key === 'ArrowLeft' ? 16 : -16)));
        }}
        className="w-1 shrink-0 cursor-col-resize touch-none"
        style={{ backgroundColor: t.border }}
      />
      <aside className="shrink-0 flex flex-col min-h-0 overflow-hidden" style={{ width, backgroundColor: t.bgChrome }}>
        <NotesTree
          data={data}
          surface="full"
          domain={activeDomain}
          sessionId={sessionId}
          projectId={projectId}
          selectedId={selectedId}
          onSelect={(id) => navigate(id)}
          onRead={(id) => navigate(id)}
          onOpenInNotes={navigate}
          onInsertReference={onInsertReference}
          draftRequest={draftRequest}
          onDraftHandled={() => setDraftRequest(null)}
          notify={notify}
          t={t}
        />
      </aside>
    </div>
  );
}
