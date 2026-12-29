import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpen, FileText } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { DomainName, SessionRecord } from '../types';
import type { ToastItem } from '../components/Toast';
import { NoteCompare } from '../components/notes/NoteCompare';
import { NoteGraph } from '../components/notes/NoteGraph';
import { NoteReader } from '../components/notes/NoteReader';
import { resolveNoteGraph } from '../lib/noteGraph';
import { useGraphSettings } from '../lib/noteGraphSettings';
import { useGraphEntries } from '../lib/useGraphEntries';
import { useWikiJobs, useWikiUpdateActive, WikiJobsContext } from '../lib/useWikiJobs';
import { errorMessage } from '../api';
import { queueWikiUpdate, readSession } from '../lib/vaultApi';
import { WikiJobsNotice } from '../components/notes/WikiJobsNotice';
import { FloatingGraphPanel } from '../components/notes/FloatingGraphPanel';
import { isAllowedNote } from '../lib/notesViewModel';
import { RIGHT_SIDEBAR_WIDTH } from '../lib/layout';
import { allTreeNotes, NotesTree, useNoteTree, type NoteDraftRequest } from '../components/notes/NotesTree';

// ============================================================================
// Notes & Proposals: reader / compare in the middle, the notes tree on the right
// ============================================================================

const MIN_WIDTH = 280;
const MAX_WIDTH = 480;
const WIDTH_KEY = 'niu:notes:rightSidebarWidth';
const lastKey = (domain: DomainName) => `niu:notes:last:${domain}`;

/** A request from elsewhere in the app to show a note, or to start a new one. */
export interface NotesTarget {
  seq: number;
  noteId?: string;
  line?: number;
  /** 'previous' compares the current version with the one before it. */
  compare?: 'previous';
  draft?: { isProposal: boolean };
}

const clampWidth = (w: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));

export function NotesVaultView({
  active = true,
  activeDomain,
  sessionId,
  sessions,
  projectId,
  target,
  onTargetHandled,
  onInsertReference,
  onOpenProposalSession,
  onOpenInstructions,
  notify,
  sidebarToasts,
  t,
}: {
  active?: boolean;
  activeDomain: DomainName;
  sessionId: string;
  sessions?: SessionRecord[];
  projectId?: string;
  target: NotesTarget | null;
  onTargetHandled: () => void;
  onInsertReference: (text: string) => void;
  onOpenProposalSession?: (sessionId?: string | null) => void;
  onOpenInstructions?: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  sidebarToasts?: ReactNode;
  t: ThemeTokens;
}) {
  // The same saved filters as the side panel, so they hold across views.
  const data = useNoteTree(activeDomain, sessionId, 'sidebar');
  const notes = allTreeNotes(data.tree);
  const [mode, setMode] = useState<'Note' | 'Graph'>('Note');
  const [wikiQueueRequests, setWikiQueueRequests] = useState(() => new Set<string>());
  const [depth, setDepth] = useState(1);
  const [graphSettings, changeGraphSettings] = useGraphSettings(activeDomain);
  const wikiJobs = useWikiJobs(activeDomain, projectId, sessionId);
  const wikiProjectKey = JSON.stringify([activeDomain, projectId]);
  const wikiQueueBusy = wikiQueueRequests.has(wikiProjectKey);
  const wikiUpdateActive = useWikiUpdateActive(wikiJobs.jobs);
  const wikiBusy = wikiQueueBusy || wikiUpdateActive;

  const [view, setView] = useState(() => ({
    domain: activeDomain,
    id: localStorage.getItem(lastKey(activeDomain)) || '',
    history: [] as string[],
    compare: false as boolean | 'previous',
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
  const contextKey = JSON.stringify([activeDomain, sessionId]);
  const okRef = useRef({ key: contextKey, ids: new Set<string>() });
  if (okRef.current.key !== contextKey) okRef.current = { key: contextKey, ids: new Set() };
  // "For review" can list proposals from domains that are not selected.
  const review = data.tree?.review ?? [];
  if (data.tree && isAllowedNote(selectedId, [...data.tree.notes, ...review], data.tree.archived)) okRef.current.ids.add(selectedId);
  const allowed = okRef.current.ids.has(selectedId);
  const selectedDomain = [...notes, ...review].find(n => n.id === selectedId)?.domain;
  const readSid = readSession(selectedDomain && selectedDomain !== 'UNASSIGNED' ? selectedDomain : activeDomain, sessionId, activeDomain);
  const graphKey = JSON.stringify([contextKey, data.domains]);
  const reading = mode === 'Note' && Boolean(selectedId && allowed && !compare);
  const graphResult = useGraphEntries(active && (mode === 'Graph' || reading), activeDomain, sessionId, data.domains.join(','));
  const resolvedGraph = useMemo(() => data.tree
    ? resolveNoteGraph(data.tree, graphResult?.entries ?? new Map(), data.domains)
    : undefined, [data.tree, graphResult, graphKey]);
  const selectedLinks = resolvedGraph?.get(selectedId);
  const linksStatus = selectedLinks?.entry ? 'ready' : graphResult ? 'unavailable' : 'loading';

  const navigate = (id: string, withCompare: boolean | 'previous' = false, lineTarget?: { line: number; seq: number }) => {
    setMode('Note');
    setView((v) => ({
      ...v,
      id,
      compare: withCompare,
      highlightLine: lineTarget,
      history: v.id && v.id !== id ? [...v.history.slice(-30), v.id] : v.history,
    }));
  };
  const back = () => {
    setMode('Note');
    setView((v) =>
      v.history.length
        ? { ...v, id: v.history[v.history.length - 1], history: v.history.slice(0, -1), compare: false, highlightLine: undefined }
        : v
    );
  };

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

  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || RIGHT_SIDEBAR_WIDTH));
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

  const pane = (
    <div data-notes-vault-view="" className="flex-1 flex min-w-0 overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <div
        className="relative flex-1 flex flex-col min-w-0 overflow-hidden"
        onDragStartCapture={(e) => {
          const section = data.tree?.sections.get(activeDomain);
          if (!section || ![...section.notes, ...section.archived].some(n => n.id === selectedId)) e.preventDefault();
        }}
      >
        <div className="relative z-30 flex shrink-0 items-center gap-1 border-b px-2 py-1 text-xs"
          role="group" aria-label="Notes main pane" style={{ backgroundColor: t.bgMain, borderColor: t.border }}>
          {(['Note', 'Graph'] as const).map(label => (
            <button key={label} type="button" aria-pressed={mode === label} onClick={() => setMode(label)}
              className="rounded px-2 py-0.5"
              style={{ color: mode === label ? t.textPrimary : t.textMuted, backgroundColor: mode === label ? t.bgElevated : undefined }}>
              {label}
            </button>
          ))}
          {projectId && (
            <div className="ml-auto flex items-center gap-1">
              {onOpenInstructions && (
                <button type="button" aria-label="Project instructions" title="Project instructions"
                  className="rounded px-1.5 py-0.5 flex items-center gap-1 niu-hover-surface"
                  style={{ color: t.textSecondary }}
                  onClick={onOpenInstructions}>
                  <FileText aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Instructions</span>
                </button>
              )}
              <button type="button" disabled={wikiBusy} aria-label="Update wiki" title="Update wiki"
                className="rounded p-1 niu-hover-surface disabled:opacity-50"
                style={{ color: t.textSecondary }}
                onClick={async () => {
                  setWikiQueueRequests(pending => new Set(pending).add(wikiProjectKey));
                  try {
                    await queueWikiUpdate(activeDomain, projectId, sessionId);
                    notify('Wiki update queued', 'success');
                    await wikiJobs.refresh();
                  } catch (err) {
                    notify(errorMessage(err), 'error');
                  } finally {
                    setWikiQueueRequests(pending => {
                      const next = new Set(pending);
                      next.delete(wikiProjectKey);
                      return next;
                    });
                  }
                }}>
                <BookOpen aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
        <NoteGraph
          key={graphKey}
          active={active && mode === 'Graph'}
          domain={activeDomain}
          data={data}
          result={graphResult}
          resolved={resolvedGraph}
          settings={graphSettings}
          onSettings={changeGraphSettings}
          selectedId={selectedId}
          onNavigate={navigate}
          onCreateNote={(title) => requestDraft(title, false)}
          t={t}
        />
        <div className={mode === 'Note' ? 'flex flex-1 flex-col min-h-0 overflow-hidden' : 'hidden'}>
          {!selectedId || !allowed ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 font-mono text-xs" style={{ color: t.textMuted }}>
              <BookOpen className="w-6 h-6" />
              <div>{!data.tree && selectedId ? 'Loading…' : data.tree && notes.length === 0 ? 'No notes yet' : 'Pick a note from the tree'}</div>
            </div>
          ) : compare ? (
            <NoteCompare
              key={selectedId}
              noteId={selectedId}
              previous={compare === 'previous'}
              sessionId={readSid}
              t={t}
              onClose={() => setView((v) => ({ ...v, compare: false }))}
            />
          ) : (
            <NoteReader
              key={contextKey}
              active={active && reading}
              noteId={selectedId}
              domain={activeDomain}
              sessionId={sessionId}
              sessions={sessions}
              notes={[...notes, ...(data.tree?.archived ?? [])]}
              graphLinks={selectedLinks}
              linksStatus={linksStatus}
              renderLocalGraph={reading ? openNote => (
                <FloatingGraphPanel title="Local Graph" t={t}>
                  <NoteGraph
                    key={JSON.stringify([graphKey, selectedId])}
                    active={active && reading}
                    openNote={openNote}
                    domain={activeDomain}
                    data={data}
                    result={graphResult}
                    resolved={resolvedGraph}
                    settings={graphSettings}
                    onSettings={changeGraphSettings}
                    selectedId={selectedId}
                    depth={depth}
                    onDepth={setDepth}
                    onNavigate={navigate}
                    onCreateNote={(title) => requestDraft(title, false)}
                    t={t}
                  />
                </FloatingGraphPanel>
              ) : undefined}
              highlightLine={highlightLine}
              onNavigate={(id) => navigate(id)}
              onBack={history.length ? back : undefined}
              onCompare={() => setView((v) => ({ ...v, compare: true }))}
              onCreateNote={(title) => requestDraft(title, false)}
              onMissing={() => localStorage.removeItem(lastKey(activeDomain))}
              onOpenProposalSession={onOpenProposalSession}
              notify={notify}
              t={t}
            />
          )}
        </div>
        {projectId && (
          <WikiJobsNotice key={JSON.stringify([activeDomain, projectId, sessionId])}
            domain={activeDomain} projectId={projectId} sessionId={sessionId} stacked t={t} />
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
      <aside className="relative shrink-0 flex flex-col min-h-0 overflow-hidden" style={{ width, backgroundColor: t.bgChrome }}>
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
          onOpenProposalSession={onOpenProposalSession}
          draftRequest={draftRequest}
          onDraftHandled={() => setDraftRequest(null)}
          notify={notify}
          t={t}
        />
        {sidebarToasts}
      </aside>
    </div>
  );
  return <WikiJobsContext.Provider value={wikiJobs}>{pane}</WikiJobsContext.Provider>;
}
