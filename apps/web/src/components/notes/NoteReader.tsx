import { revisionKey, canCompare } from '../../lib/noteAutosave';
import { noteImages } from '../../lib/noteImages';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, ArchiveRestore, ArrowLeft, Check, ChevronDown, ChevronRight, Loader2, Pencil } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { DomainName, ProposalStatus } from '../../types';
import { extractWikilinks } from '../../lib/format';
import { openNoteEditor, subscribeNoteEvents, useLiveDraft } from '../../lib/noteWindows';
import { resolveReaderDraft } from '../../lib/liveDraft';
import {
  fetchNote,
  NoteConflictError,
  searchNotes,
  setNoteStatus,
  type NoteDetail,
  type NoteSummary,
} from '../../lib/vaultApi';
import { TerminalContextMenu } from '../TerminalContextMenu';
import type { ToastItem } from '../Toast';
import { Markdown } from './Markdown';
import { archiveProposal, markNoteSeen, NoteStatusChip, restoreProposal } from './NotesTree';
import { isLocal } from './noteRows';

/** Cap on candidates fetched to confirm backlinks. */
const MAX_BACKLINK_CANDIDATES = 30;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The note a `[[target]]` points at: by id, then title, then file name. */
export function resolveWikilink(target: string, notes: NoteSummary[]): NoteSummary | undefined {
  const lower = target.trim().replace(/\.md$/i, '').toLowerCase();
  if (!lower) return undefined;
  const bare = (n: NoteSummary) => n.relPath.replace(/\.md$/i, '').toLowerCase();
  // A link written before the note was archived still names its old path.
  const paths = (n: NoteSummary) => (n.archived ? [bare(n), bare(n).replace('/archive/', '/')] : [bare(n)]);
  return (
    notes.find((n) => n.id.toLowerCase() === lower) ||
    notes.find((n) => n.title.toLowerCase() === lower) ||
    notes.find((n) => paths(n).some((path) => path === lower || path.endsWith(`/${lower}`)))
  );
}

const linkTargets = (markdown: string) =>
  extractWikilinks(markdown)
    .map((raw) => raw.split('|')[0].split('#')[0].trim())
    .filter(Boolean);

function useBacklinks(note: NoteDetail | null, domain: DomainName | undefined, notes: NoteSummary[]): NoteSummary[] {
  const [ids, setIds] = useState<string[]>([]);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const hasNotes = notes.length > 0;

  useEffect(() => {
    setIds([]);
    if (!note || !domain || !hasNotes) return;
    let cancelled = false;
    void (async () => {
      const found = await Promise.all(
        [note.id, note.title].map((key) => searchNotes(domain, `[[${key}`).catch(() => []))
      );
      const candidates = [...new Set(found.flat())].filter((id) => id !== note.id).slice(0, MAX_BACKLINK_CANDIDATES);
      const confirmed = await Promise.all(
        candidates.map((id) =>
          fetchNote(id)
            .then((other) =>
              isLocal(other.domain, domain) && linkTargets(other.markdown).some((x) => resolveWikilink(x, notesRef.current)?.id === note.id) ? id : null
            )
            .catch(() => null)
        )
      );
      if (!cancelled) setIds(confirmed.filter((id): id is string => id !== null));
    })();
    return () => {
      cancelled = true;
    };
  }, [note?.id, note?.title, domain, hasNotes]);

  return ids.map((id) => notes.find((n) => n.id === id)).filter((n): n is NoteSummary => Boolean(n));
}

export function NoteReader({
  noteId,
  domain: activeDomain,
  sessionId,
  notes: allNotes,
  highlightLine,
  onNavigate,
  onBack,
  onCompare,
  onCreateNote,
  onMissing,
  notify,
  t,
}: {
  noteId: string;
  domain: DomainName;
  /** The active session, linked on restore when the note's own sessions are gone. */
  sessionId?: string;
  /** Every note in the tree, archived ones last, for resolving links. */
  notes: NoteSummary[];
  /** Optional 1-based line number from content search to scroll to and flash. */
  highlightLine?: { line: number; seq: number };
  onNavigate: (id: string) => void;
  onBack?: () => void;
  onCompare: () => void;
  onCreateNote: (title: string) => void;
  /** The note could not be loaded. */
  onMissing?: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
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
      fetchNote(noteId)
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
  }, [noteId]);

  const current = note?.id === noteId ? note : null;
  const draftState = current ? resolveReaderDraft(current, liveDraft, showSaved) : null;
  const hasDraft = Boolean(draftState?.hasDraft);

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
  const backlinks = useBacklinks(current, linkDomain, notes);
  const outgoing = useMemo(() => [...new Set(linkTargets(current?.markdown || ''))], [current?.markdown]);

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
  const noSessionHint = current.hasSession ? undefined : 'No active session to approve for';

  const act = async (status: ProposalStatus, details?: string) => {
    setBusy(true);
    try {
      const next = await setNoteStatus(current.id, current.version, status, current.textHash, details);
      setVerdict(null);
      setFeedback('');
      noteRef.current = next;
      setNote(next);
      markNoteSeen(next.id, next.version);
      notify(next.notice ?? `${next.title}: ${status.replace('_', ' ')}`, 'success');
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
      : await archiveProposal(current, notify);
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
  const meta = (
    <div className="font-mono text-[11px]" style={{ color: t.textMuted }}>
      {current.author} · v{revisionKey(current)} · {new Date(current.updatedAt).toLocaleString()}
    </div>
  );
  const displayMarkdown = draftState?.displayMarkdown ?? current.markdown;
  const startsWithHeading = /^\s*#\s/.test(displayMarkdown);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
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
            onClick={() => openNoteEditor(current.id)}
            className={button}
            style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
            disabled={archived}
            title={archived ? 'Restore this note to edit it' : undefined}
          >
            <Pencil className="w-3 h-3" /> Edit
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
              {(blockedHint ?? noSessionHint) && (
                <span className="text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                  {blockedHint ?? noSessionHint}
                </span>
              )}
              <button
                type="button"
                onClick={() => void act('approved')}
                disabled={blocked || !current.hasSession || current.status === 'approved'}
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

      <div key={current.id} ref={scrollContainerRef} className="flex-1 overflow-y-auto px-5 py-4" style={{ backgroundColor: t.bgPty }}>
        <article ref={articleRef} className="max-w-[76ch] mx-auto space-y-3">
          {!startsWithHeading && (
            <h1 className="text-lg font-bold" style={{ color: t.textPrimary }}>
              {current.title}
            </h1>
          )}
          {meta}
          <Markdown
            text={displayMarkdown} {...noteImages(current.domain)}
            t={t}
            onWikilink={follow}
            canCreateLink={local}
            isMissingLink={(target) => !resolveWikilink(target, notes)}
          />
        </article>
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
          Links: {backlinks.length} backlink{backlinks.length === 1 ? '' : 's'} · {outgoing.length} outgoing
        </button>
        {linksOpen && (
          <div className="px-4 pb-2 max-h-40 overflow-y-auto flex flex-wrap gap-x-3 gap-y-1">
            {backlinks.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onNavigate(b.id)}
                className="hover:underline"
                style={{ color: t.purple }}
              >
                ← {b.title}
              </button>
            ))}
            {outgoing.map((target) => {
              const hit = resolveWikilink(target, notes);
              return (
                <button
                  key={target}
                  type="button"
                  onClick={() => follow(target)}
                  className="hover:underline"
                  style={{ color: hit ? t.cyan : t.textMuted }}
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
                    openNoteEditor(current.id);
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
