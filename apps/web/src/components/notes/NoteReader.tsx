import { revisionKey, canCompare } from '../../lib/noteAutosave';
import { noteImages, resolveWikilink } from '../../lib/noteImages';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Archive, ArchiveRestore, ArrowLeft, Check, ChevronDown, ChevronRight, Loader2, Pencil, Search } from 'lucide-react';
import { useNoteSearch } from '../../hooks/useNoteSearch';
import { markNoteSearchTargetInteracted } from '../../lib/noteSearch';
import { NoteSearchBar } from './NoteSearchBar';
import type { ThemeTokens } from '../../theme';
import type { DomainName, ProposalStatus, SessionRecord } from '../../types';
import type { ResolvedNote } from '../../lib/noteGraph';
import { openNoteEditor, subscribeNoteEvents, useLiveDraft } from '../../lib/noteWindows';
import { resolveReaderDraft } from '../../lib/liveDraft';
import {
  fetchNote,
  NoteConflictError,
  readSession,
  setNoteStatus,
  type NoteDetail,
  type NoteSummary,
} from '../../lib/vaultApi';
import { TerminalContextMenu } from '../TerminalContextMenu';
import type { ToastItem } from '../Toast';
import { Markdown } from './Markdown';
import { useConfirm } from '../../lib/useConfirm';
import {
  archiveProposal, markNoteSeen, MemoryTypeChip, NoteStatusChip, restoreProposal, staleLabel, useMemoryStaleness,
} from './NotesTree';
import { isLocal } from './noteRows';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function MemoryMetadata({ note, sessionId, t }: { note: NoteDetail; sessionId?: string; t: ThemeTokens }) {
  const staleness = useMemoryStaleness(
    note.domain === 'UNASSIGNED' ? undefined : note.domain, note.projectId, sessionId,
  );
  const stale = staleLabel(staleness?.[note.id]);
  const statusColor = note.memoryStatus === 'needs_review' ? t.yellow
    : note.memoryStatus === 'superseded' ? t.red : t.textSecondary;
  return (
    <aside
      aria-label="Project memory"
      className="space-y-1.5 rounded-lg px-3 py-2 text-xs"
      style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
    >
      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
        {note.memoryType && <MemoryTypeChip type={note.memoryType} t={t} />}
        {note.memoryStatus && (
          <span className="rounded px-1" style={{ color: statusColor, backgroundColor: `${statusColor}20` }}>
            {note.memoryStatus.replace('_', ' ')}
          </span>
        )}
        {note.sourceCommit && <code title={note.sourceCommit}>{note.sourceCommit.slice(0, 8)}</code>}
        {stale && (
          <span className="rounded px-1" style={{ color: t.yellow, backgroundColor: `${t.yellow}20` }}>{stale}</span>
        )}
      </div>
      {note.summary && <p className="break-words leading-relaxed">{note.summary}</p>}
      {!!note.paths?.length && (
        <div className="flex flex-wrap gap-1">
          {note.paths.map(path => (
            <code key={path} className="break-all rounded px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: t.bgMain }}>
              {path}
            </code>
          ))}
        </div>
      )}
    </aside>
  );
}

export function NoteReader({
  active = true,
  noteId,
  domain: activeDomain,
  sessionId,
  sessions = [],
  notes: allNotes,
  graphLinks,
  linksStatus,
  renderLocalGraph,
  highlightLine,
  onNavigate,
  onBack,
  onCompare,
  onCreateNote,
  onMissing,
  onOpenProposalSession,
  notify,
  t,
}: {
  active?: boolean;
  noteId: string;
  domain: DomainName;
  /** The active session, linked on restore when the note's own sessions are gone. */
  sessionId?: string;
  sessions?: SessionRecord[];
  /** Every note in the tree, archived ones last, for resolving links. */
  notes: NoteSummary[];
  graphLinks?: ResolvedNote;
  linksStatus: 'ready' | 'loading' | 'unavailable';
  renderLocalGraph?: (note: NoteSummary) => ReactNode;
  /** Optional 1-based line number from content search to scroll to and flash. */
  highlightLine?: { line: number; seq: number };
  onNavigate: (id: string) => void;
  onBack?: () => void;
  onCompare: () => void;
  onCreateNote: (title: string) => void;
  /** The note could not be loaded. */
  onMissing?: () => void;
  onOpenProposalSession?: (sessionId?: string | null) => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
  /** Sent for the session's own WORK notes so the hub enforces them; other domains are read by the dashboard, unscoped. */
  const noteDomain = allNotes.find(n => n.id === noteId)?.domain;
  const readSid = readSession(noteDomain && noteDomain !== 'UNASSIGNED' ? noteDomain : activeDomain, sessionId, activeDomain);
  const { ask, dialog: confirmDialog } = useConfirm(t);
  const [note, setNote] = useState<NoteDetail | null>(null);
  /** A newer body that arrived while reading a proposal; it must be viewed before it can be approved. */
  const [pending, setPending] = useState<NoteDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Which verdict is being written up, and the details typed so far. */
  const [verdict, setVerdict] = useState<'rejected' | 'changes_requested' | null>(null);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    setVerdict(null);
    setFeedback('');
  }, [noteId]);
  const [linksOpen, setLinksOpen] = useState(() => localStorage.getItem('niu:notes:linksOpen') === '1');
  const [showSaved, setShowSaved] = useState(false);
  const [draftMenuPos, setDraftMenuPos] = useState<{ x: number; y: number } | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  const readerRootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const liveDraft = useLiveDraft(noteId);

  useEffect(() => {
    if (!highlightLine || !note || note.id !== noteId) return;
    const container = scrollContainerRef.current;
    const article = articleRef.current;
    if (!container || !article) return;

    // Blocks are in source order. Continuation lines belong to the preceding marker.
    let targetEl: HTMLElement | null = null;
    for (const block of Array.from(article.querySelectorAll<HTMLElement>('[data-source-line]'))) {
      if (Number(block.dataset.sourceLine) > highlightLine.line) break;
      targetEl = block;
    }

    if (!targetEl) {
      const lines = note.markdown.split(/\r?\n/);
      const ratio = lines.length > 1 ? (highlightLine.line - 1) / (lines.length - 1) : 0;
      container.scrollTo({ top: Math.max(0, ratio * container.scrollHeight - container.clientHeight / 3), behavior: 'smooth' });
      return;
    }

    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const prevBg = targetEl.style.backgroundColor;
    const prevOutline = targetEl.style.outline;
    const prevRadius = targetEl.style.borderRadius;
    const prevTransition = targetEl.style.transition;
    targetEl.style.transition = 'background-color 250ms ease, outline-color 250ms ease';
    targetEl.style.backgroundColor = `${t.yellow}33`;
    targetEl.style.outline = `1px solid ${t.yellow}88`;
    targetEl.style.borderRadius = '4px';

    const el = targetEl;
    const timer = window.setTimeout(() => {
      el.style.backgroundColor = prevBg;
      el.style.outline = prevOutline;
      el.style.borderRadius = prevRadius;
      el.style.transition = prevTransition;
    }, 1500);

    return () => {
      window.clearTimeout(timer);
      el.style.backgroundColor = prevBg;
      el.style.outline = prevOutline;
      el.style.borderRadius = prevRadius;
      el.style.transition = prevTransition;
    };
  }, [note?.id, noteId, highlightLine?.seq, highlightLine?.line, t.yellow]);

  useEffect(() => {
    let cancelled = false;
    setNote(null);
    setPending(null);
    setLoadError(null);
    setDeleted(false);
    setBusy(false);
    setShowSaved(false);
    setDraftMenuPos(null);

    const load = () => {
      fetchNote(noteId, readSid)
        .then((next) => {
          if (cancelled) return;
          const cur = noteRef.current;
          setLoadError(null);
          setDeleted(false);
          if (cur && cur.id === next.id && cur.isProposal && cur.markdown !== next.markdown) {
            setPending(next);
          } else {
            noteRef.current = next;
            setNote(next);
            setPending(null);
          }
        })
        .catch((err: unknown) => {
          if (cancelled || noteRef.current) return;
          setLoadError(errorText(err));
          onMissing?.();
        });
    };
    noteRef.current = null;
    load();
    const unsubscribe = subscribeNoteEvents((e) => {
      if (e.type === 'resync') load();
      else if (e.id !== noteId) return;
      else if (e.type === 'deleted') setDeleted(true);
      else load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [noteId, readSid]);

  const current = note?.id === noteId ? note : null;
  const [targetOverride, setTargetOverride] = useState('');
  useEffect(() => {
    setTargetOverride('');
  }, [current?.id]);

  const draftState = current ? resolveReaderDraft(current, liveDraft, showSaved) : null;
  const hasDraft = Boolean(draftState?.hasDraft);
  const displayMarkdown = draftState?.displayMarkdown ?? current?.markdown ?? '';

  const search = useNoteSearch({
    targetId: 'reader',
    kind: 'reader',
    scopeKey: `${activeDomain}:${noteId}`,
    contentKey: `${current?.id ?? ''}:${current?.version ?? ''}:${displayMarkdown}`,
    active: Boolean(active && current && !deleted),
    mode: 'dom',
    rootRef: readerRootRef,
    scrollContainerRef,
    contentRef: articleRef,
  });

  useEffect(() => {
    if (active && current) markNoteSearchTargetInteracted('reader');
  }, [active, current?.id]);

  useEffect(() => {
    if (!hasDraft) {
      setShowSaved(false);
      setDraftMenuPos(null);
    }
  }, [hasDraft]);

  useEffect(() => {
    if (current) markNoteSeen(current.id, current.version);
  }, [current?.id, current?.version]);

  useEffect(() => {
    try {
      localStorage.setItem('niu:notes:linksOpen', linksOpen ? '1' : '0');
    } catch {
      // ignore
    }
  }, [linksOpen]);

  const domain = current?.domain;
  const local = isLocal(domain, activeDomain);
  // Links resolve among the note's own section only.
  const linkDomain = local ? activeDomain : domain === 'UNASSIGNED' ? undefined : domain;
  const notes = allNotes.filter((n) => (linkDomain ? isLocal(n.domain, linkDomain) : n.domain === domain));
  const backlinks = graphLinks?.backlinks ?? [];
  const outgoing = graphLinks?.outgoing ?? [];

  const follow = (target: string) => {
    const hit = resolveWikilink(target, notes);
    if (hit) onNavigate(hit.id);
    else if (local) onCreateNote(target);
  };

  if (!current) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 font-mono text-xs" style={{ color: t.textMuted }}>
        {loadError ? (
          <>
            <span role="alert" style={{ color: t.red }}>
              Could not open this note: {loadError}
            </span>
            {onBack && (
              <button type="button" onClick={onBack} className="underline">
                Back
              </button>
            )}
          </>
        ) : (
          <Loader2 className="w-4 h-4 animate-spin" />
        )}
      </div>
    );
  }

  const viewingDraft = Boolean(draftState?.viewingDraft);
  const archived = current.archived;
  const blocked = busy || viewingDraft || deleted || Boolean(pending) || archived;
  const blockedHint = archived
    ? 'Archived: restore to edit or review'
    : viewingDraft
      ? 'Viewing unsaved draft'
      : pending
        ? 'View the new version first'
        : deleted
          ? 'This file was deleted'
          : undefined;
  const proposalDomain = noteDomain ?? current.domain;
  const targetDomain = proposalDomain === 'UNASSIGNED' ? activeDomain : proposalDomain;
  const eligibleSessions = sessions.filter(
    (s) => s.status !== 'archived' && 'domain' in s && s.domain === targetDomain
  );
  const boundSessionId = current.sessionIds[0];
  const boundSession = sessions.find((s) => s.id === boundSessionId);
  const boundLabel = boundSession?.title || boundSessionId;
  const boundTooltip = boundSessionId
    ? [
        boundLabel && boundLabel !== boundSessionId ? `${boundLabel} (${boundSessionId})` : boundSessionId,
        boundSession?.description?.trim(),
      ]
        .filter(Boolean)
        .join('\n')
    : undefined;
  const selectedTargetSessionId = [targetOverride, boundSessionId, sessionId].find(
    (id) => id && eligibleSessions.some((s) => s.id === id)
  ) ?? eligibleSessions[0]?.id ?? '';
  const selectedTargetSession = eligibleSessions.find((s) => s.id === selectedTargetSessionId);
  const showSessionSelector = current.status !== 'approved' && eligibleSessions.length > 0;
  const selectedTargetTooltip = [
    boundTooltip ? `Bound: ${boundTooltip}` : 'Unbound',
    selectedTargetSession && selectedTargetSessionId !== boundSessionId
      ? `Target: ${selectedTargetSession.title || selectedTargetSessionId} (${selectedTargetSessionId})`
      : undefined,
    selectedTargetSessionId !== boundSessionId && selectedTargetSession?.description?.trim(),
  ].filter(Boolean).join('\n');
  const hasTarget = Boolean(selectedTargetSessionId) || current.hasSession;
  const canApprove = !blocked && current.status !== 'approved' && hasTarget;
  const noSessionHint = hasTarget || current.status === 'approved' ? undefined : 'No active session to approve for';

  const act = async (status: ProposalStatus, details?: string) => {
    setBusy(true);
    try {
      const next = await setNoteStatus(
        current, status, details,
        showSessionSelector && status !== 'rejected' ? selectedTargetSessionId : undefined
      );
      setVerdict(null);
      setFeedback('');
      noteRef.current = next;
      setNote(next);
      markNoteSeen(next.id, next.version);
      notify(next.notice ?? `${next.title}: ${status.replace('_', ' ')}`, 'success');
      if (status === 'approved') {
        onOpenProposalSession?.(selectedTargetSessionId || next.sessionIds[0] || current.sessionIds[0] || sessionId);
      } else if (status === 'changes_requested' && next.targetSessionId) {
        onOpenProposalSession?.(next.targetSessionId);
      }
    } catch (err) {
      if (err instanceof NoteConflictError) setPending(err.current);
      else notify(`Proposal update failed: ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    setBusy(true);
    const next = archived
      ? await restoreProposal(current, local ? sessionId : undefined, notify)
      : await archiveProposal(current, notify, ask);
    setBusy(false);
    // The reader may have moved on to another note while this was out.
    if (!next || noteRef.current?.id !== next.id) return;
    noteRef.current = next;
    setNote(next);
    setPending(null);
  };

  const viewPending = () => {
    if (!pending) return;
    noteRef.current = pending;
    setNote(pending);
    setPending(null);
  };

  const button = 'px-2.5 py-1 rounded text-xs flex items-center gap-1 disabled:opacity-40';
  const isWiki = !current.isProposal && current.projectId && current.domain !== 'UNASSIGNED' && current.author === 'wiki-curator';
  const meta = (
    <div className="font-mono text-[11px]" style={{ color: t.textMuted }}>
      {current.author} · v{revisionKey(current)} · {isWiki && 'Last updated '}{new Date(current.updatedAt).toLocaleString()}
    </div>
  );
  const startsWithHeading = /^\s*#\s/.test(displayMarkdown);

  return (
    <div ref={readerRootRef} className="flex-1 flex flex-col min-h-0 min-w-0">
      {confirmDialog}
      <div className="shrink-0" style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}>
        <div className="px-4 pt-2 flex items-center gap-2 flex-wrap font-mono text-xs">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="p-0.5 rounded niu-hover-surface"
              style={{ color: t.textSecondary }}
              title="Back (Alt+←)"
              aria-label="Back"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="min-w-0 truncate" title={current.projectId ?? undefined} style={{ color: t.textPrimary }}>
            {current.projectId && `${current.projectId} · `}{current.relPath}
          </span>
          <span
            className="text-[10px] px-1.5 py-0.5 rounded"
            style={{
              backgroundColor: current.domain === 'WORK' ? `${t.yellow}20` : `${t.cyan}20`,
              color: current.domain === 'WORK' ? t.yellow : t.cyan,
            }}
          >
            {current.domain === 'UNASSIGNED' ? 'UNSORTED' : current.domain}
          </span>
          {current.isProposal && <NoteStatusChip status={current.status} t={t} />}
          {draftState?.hasDraft && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setDraftMenuPos({ x: rect.left, y: rect.bottom + 4 });
                }}
                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 niu-hover-surface"
                style={{
                  border: `1px dashed ${t.yellow}`,
                  backgroundColor: `${t.yellow}14`,
                  color: t.yellow,
                }}
                title={draftState.chipTooltip}
                aria-haspopup="menu"
                aria-expanded={draftMenuPos !== null}
              >
                <Pencil className="w-2.5 h-2.5 shrink-0" />
                <span>{draftState.chipLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowSaved((s) => !s)}
                className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 niu-hover-surface"
                style={{
                  border: `1px solid ${t.border}`,
                  color: t.textSecondary,
                }}
              >
                {draftState.viewingDraft ? 'Show saved' : 'Show draft'}
              </button>
            </>
          )}
          {archived && (
            <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ border: `1px solid ${t.border}`, color: t.textMuted }}>
              ARCHIVED
            </span>
          )}
          {current.statusWarning && <span role="alert">Status can only be changed in 9hub</span>}
          {current.conflict && (
            <span className="flex items-center gap-1" style={{ color: t.yellow }}>
              <AlertTriangle className="w-3 h-3" /> conflict
            </span>
          )}
        </div>
        <div className="px-4 py-2 flex items-center gap-2 flex-wrap">
          <button type="button" className={button} style={{ backgroundColor: t.bgElevated, color: t.cyan }} aria-pressed>
            Read
          </button>
          <button
            type="button"
            onClick={onCompare}
            className={button}
            style={{ color: t.textSecondary }}
            disabled={!canCompare(current)}
            title={!canCompare(current) ? 'No earlier revision' : undefined}
          >
            Compare
          </button>
          <button
            type="button"
            onClick={() => openNoteEditor(current.id, undefined, { preview: false })}
            className={button}
            style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
            disabled={archived}
            title={archived ? 'Restore this note to edit it' : undefined}
          >
            <Pencil className="w-3 h-3" /> Edit
          </button>
          <button
            type="button"
            onClick={search.open ? search.closeSearch : search.openSearch}
            className={button}
            style={{
              backgroundColor: search.open ? t.bgElevated : undefined,
              color: search.open ? t.cyan : t.textSecondary,
            }}
            aria-pressed={search.open}
            aria-label="Find in note"
            title="Find in note (/)"
          >
            <Search className="w-3 h-3" /> Find
          </button>
          {(archived || (current.isProposal && current.domain !== 'UNASSIGNED')) && (
            <button
              type="button"
              onClick={() => void toggleArchive()}
              disabled={busy || deleted}
              className={button}
              style={{ color: archived ? t.cyan : t.textSecondary, border: `1px solid ${t.border}` }}
            >
              {archived ? <ArchiveRestore className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
              {archived ? 'Restore' : 'Archive'}
            </button>
          )}
          {current.isProposal && (
            <div className="ml-auto flex items-center gap-2 flex-wrap" title={blockedHint}>
              {!showSessionSelector && (
                <span
                  className="max-w-48 truncate rounded px-2 py-1 text-xs"
                  style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
                  title={boundTooltip}
                >
                  {boundSessionId ? `Bound: ${boundLabel}` : 'Unbound'}
                </span>
              )}
              {(blockedHint ?? noSessionHint) && (
                <span className="text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                  {blockedHint ?? noSessionHint}
                </span>
              )}
              {showSessionSelector && (
                <select
                  aria-label="Target session for approval or change requests"
                  title={selectedTargetTooltip}
                  className="max-w-48 rounded px-1.5 py-1 text-xs"
                  style={{ backgroundColor: t.bgElevated, color: t.textPrimary, border: `1px solid ${t.border}` }}
                  disabled={blocked}
                  value={selectedTargetSessionId}
                  onChange={(event) => setTargetOverride(event.target.value)}
                >
                  {eligibleSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.id === boundSessionId ? 'Bound: ' : ''}{s.title || s.id}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => void act('approved')}
                disabled={!canApprove}
                className={`${button} font-semibold`}
                style={{ backgroundColor: t.green, color: '#1e2227' }}
              >
                <Check className="w-3.5 h-3.5" /> Approve v{revisionKey(current)}
              </button>
              <button
                type="button"
                onClick={() => setVerdict(verdict === 'changes_requested' ? null : 'changes_requested')}
                disabled={blocked || current.status === 'changes_requested'}
                className={button}
                style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
              >
                Request changes
              </button>
              <button
                type="button"
                onClick={() => setVerdict(verdict === 'rejected' ? null : 'rejected')}
                disabled={blocked || current.status === 'rejected'}
                className={button}
                style={{ backgroundColor: `${t.red}20`, color: t.red }}
              >
                Reject
              </button>
            </div>
          )}
        </div>
      </div>

      {current.isProposal && verdict && (
        <div className="px-4 py-2 shrink-0 space-y-1.5" style={{ borderBottom: `1px solid ${t.border}`, backgroundColor: t.bgElevated }}>
          <label className="block text-[11px] font-mono" style={{ color: t.textSecondary }} htmlFor="proposal-feedback">
            {verdict === 'rejected' ? 'Why is it rejected? (optional)' : 'What should change?'} Sent to the session lead, who passes it to the planner.
          </label>
          <textarea
            id="proposal-feedback"
            autoFocus
            rows={4}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setVerdict(null);
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (verdict === 'rejected' || feedback.trim())) {
                e.preventDefault();
                void act(verdict, feedback.trim());
              }
            }}
            maxLength={2000}
            className="w-full rounded px-2 py-1.5 text-[12px] font-mono resize-y outline-none"
            style={{ backgroundColor: t.bgPty, color: t.textPrimary, border: `1px solid ${t.border}` }}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void act(verdict, feedback.trim())}
              disabled={blocked || (verdict === 'changes_requested' && !feedback.trim())}
              className={`${button} font-semibold`}
              style={verdict === 'rejected' ? { backgroundColor: `${t.red}20`, color: t.red } : { backgroundColor: `${t.yellow}20`, color: t.yellow }}
            >
              {verdict === 'rejected' ? 'Reject' : 'Request changes'}
            </button>
            <button type="button" onClick={() => setVerdict(null)} className={button} style={{ color: t.textSecondary }}>
              Cancel
            </button>
            <span className="ml-auto text-[10.5px] font-mono" style={{ color: t.textMuted }}>Ctrl+Enter to send · {feedback.length}/2000</span>
          </div>
        </div>
      )}

      {(pending || deleted) && (
        <div
          role="status"
          className="px-4 py-1.5 shrink-0 flex items-center gap-3 font-mono text-[11.5px]"
          style={{ backgroundColor: `${t.yellow}18`, color: t.yellow, borderBottom: `1px solid ${t.yellow}55` }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {deleted ? (
            <span>This file was deleted on disk.</span>
          ) : (
            <>
              <span>
                Updated to v{revisionKey(pending!)} by {pending!.author}.
              </span>
              <button type="button" onClick={viewPending} className="underline">
                View v{revisionKey(pending!)}
              </button>
            </>
          )}
        </div>
      )}

      {/* The local graph floats over the note, above the links bar below. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {search.open && (
        <NoteSearchBar
          inputRef={search.inputRef}
          query={search.query}
          matchIndex={search.matchIndex}
          matchCount={search.matchCount}
          t={t}
          onQueryChange={search.setQuery}
          onConfirm={search.confirmSearch}
          onPrev={search.prevMatch}
          onNext={search.nextMatch}
          onClose={search.closeSearch}
        />
      )}
      <div key={current.id} ref={scrollContainerRef} tabIndex={-1} className="flex-1 overflow-y-auto px-5 py-4 outline-none" style={{ backgroundColor: t.bgPty }}>
        <article ref={articleRef} className="max-w-[76ch] mx-auto space-y-3">
          {!startsWithHeading && (
            <h1 className="text-lg font-bold" style={{ color: t.textPrimary }}>
              {current.title}
            </h1>
          )}
          {meta}
          {current.memoryType && <MemoryMetadata note={current} sessionId={readSid} t={t} />}
          <Markdown
            text={isWiki
              ? displayMarkdown.replace(/ <!-- wiki-event: (?:approval:[A-Za-z0-9_-]+:\d+|(?:archive|delete):[A-Za-z0-9_-]+:[\dT:Z.-]+|update:[\dT:Z.-]+) -->$/gm, '')
              : displayMarkdown}
            {...noteImages(current.domain, current.relPath)}
            t={t}
            onWikilink={follow}
            canCreateLink={local}
            isMissingLink={(target) => !resolveWikilink(target, notes)}
          />
        </article>
      </div>
      {!deleted && renderLocalGraph?.(current)}
      </div>

      <div
        className="shrink-0 font-mono text-[11px]"
        style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.border}` }}
      >
        <button
          type="button"
          onClick={() => setLinksOpen((o) => !o)}
          aria-expanded={linksOpen}
          className="w-full px-4 py-1.5 flex items-center gap-1.5 text-left niu-hover-surface"
          style={{ color: t.textMuted }}
        >
          {linksOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          {linksStatus === 'loading' ? 'Loading links…' : linksStatus === 'unavailable' ? 'Links unavailable' :
            `Links: ${backlinks.length} backlink${backlinks.length === 1 ? '' : 's'} · ${outgoing.length} outgoing`}
        </button>
        {linksOpen && (
          <div className="px-4 pb-2 max-h-40 overflow-y-auto flex flex-wrap gap-x-3 gap-y-1">
            {backlinks.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onNavigate(b.id)}
                className="hover:underline"
                style={{ color: t.textSecondary }}
              >
                ← {b.title}
              </button>
            ))}
            {outgoing.map(({ target, note: hit }) => {
              return (
                <button
                  key={hit ? `note:${hit.id}` : `missing:${target}`}
                  type="button"
                  onClick={() => hit ? onNavigate(hit.id) : onCreateNote(target)}
                  className="hover:underline"
                  style={{ color: hit ? t.textSecondary : t.textMuted }}
                  disabled={!hit && !local}
                  title={hit || !local ? undefined : 'Create note'}
                >
                  → {hit?.title ?? target}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {draftMenuPos && draftState?.hasDraft && (
        <TerminalContextMenu
          x={draftMenuPos.x}
          y={draftMenuPos.y}
          ariaLabel="Draft actions"
          onClose={() => setDraftMenuPos(null)}
          bgElevated={t.bgElevated}
          border={t.border}
          borderSubtle={t.borderSubtle}
          textPrimary={t.textPrimary}
          textSecondary={t.textSecondary}
          textMuted={t.textMuted}
          accentBlue={t.blue}
          groups={[
            {
              id: 'draft',
              items: [
                {
                  id: 'open-editor',
                  label: 'Open in editor',
                  icon: <Pencil className="w-3.5 h-3.5" />,
                  onSelect: () => {
                    setDraftMenuPos(null);
                    openNoteEditor(current.id, undefined, { preview: false });
                  },
                },
                {
                  id: 'toggle-view',
                  label: draftState.viewingDraft ? 'Show saved' : 'Show draft',
                  onSelect: () => {
                    setDraftMenuPos(null);
                    setShowSaved((s) => !s);
                  },
                },
              ],
            },
          ]}
        />
      )}
    </div>
  );
}
