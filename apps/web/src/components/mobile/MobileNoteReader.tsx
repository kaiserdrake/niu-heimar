import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, Loader2, X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { DomainName, SessionRecord } from '../../types';
import { useMobileViewportHeight } from '../../hooks/useIsMobile';
import { revisionKey } from '../../lib/noteAutosave';
import { noteImages, resolveWikilink } from '../../lib/noteImages';
import { subscribeNoteEvents } from '../../lib/noteWindows';
import {
  fetchNote,
  NoteConflictError,
  readSession,
  setNoteStatus,
  type NoteDetail,
  type NoteSummary,
} from '../../lib/vaultApi';
import type { ToastItem } from '../Toast';
import { Markdown } from '../notes/Markdown';
import { isLocal } from '../notes/noteRows';
import { markNoteSeen, NoteStatusChip } from '../notes/NotesTree';
import { MobileHeader } from './MobileHeader';

export interface MobileNoteReaderProps {
  noteId: string;
  /** The active session's domain. */
  activeDomain: DomainName;
  sessionId?: string;
  sessions: SessionRecord[];
  /** Every loaded note, archived ones included, for resolving wiki links. */
  notes: NoteSummary[];
  /** False until the note list has loaded; links cannot be judged missing before then. */
  notesLoaded: boolean;
  onNavigate: (id: string) => void;
  onBack: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  fontSize: number;
  t: ThemeTokens;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const WIKI_EVENT_COMMENT =
  / <!-- wiki-event: (?:approval:[A-Za-z0-9_-]+:\d+|(?:archive|delete):[A-Za-z0-9_-]+:[\dT:Z.-]+|update:[\dT:Z.-]+) -->$/gm;

/** Full-screen, read-only note view. The only writes are the Approve and Reject proposal decisions. */
export function MobileNoteReader({
  noteId,
  activeDomain,
  sessionId,
  sessions,
  notes: allNotes,
  notesLoaded,
  onNavigate,
  onBack,
  notify,
  fontSize,
  t,
}: MobileNoteReaderProps) {
  const listed = allNotes.find((n) => n.id === noteId);
  const listedDomain = listed && listed.domain !== 'UNASSIGNED' ? listed.domain : activeDomain;
  const readSid = readSession(listedDomain, sessionId, activeDomain);
  const viewportHeight = useMobileViewportHeight();

  const [note, setNote] = useState<NoteDetail | null>(null);
  /** A changed proposal body that arrived while reading; it must be shown before it can be decided. */
  const [pending, setPending] = useState<NoteDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  /** A refused decision, kept on screen until the next one. */
  const [problem, setProblem] = useState<string | null>(null);
  const [targetOverride, setTargetOverride] = useState('');
  const noteRef = useRef<NoteDetail | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const show = (next: NoteDetail) => {
    noteRef.current = next;
    setNote(next);
    setPending(null);
  };

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    const load = () => {
      fetchNote(noteId, readSid)
        .then((next) => {
          if (cancelled) return;
          const cur = noteRef.current;
          setLoadError(null);
          setDeleted(false);
          if (cur && cur.isProposal && cur.markdown !== next.markdown) {
            setPending(next);
            setRejecting(false);
          } else show(next);
        })
        .catch((err: unknown) => {
          if (!cancelled && !noteRef.current) setLoadError(errorText(err));
        });
    };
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
  }, [noteId, readSid, attempt]);

  useEffect(() => {
    if (note) markNoteSeen(note.id, note.version);
  }, [note?.id, note?.version]);

  const screen = (title: string, subtitle: string | null, body: React.ReactNode) => (
    <div
      className="fixed inset-x-0 top-0 z-30 flex flex-col"
      style={{ height: viewportHeight ? `${viewportHeight}px` : '100%', backgroundColor: t.bgPty, color: t.textPrimary }}
    >
      <MobileHeader
        title={title}
        subtitle={subtitle}
        onMenuClick={onBack}
        menuIcon={<ArrowLeft size={20} strokeWidth={1.8} />}
        menuAriaLabel="Back"
        t={t}
      />
      {body}
    </div>
  );

  if (!note) {
    return screen('Note', null, (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm" style={{ color: t.textMuted }}>
        {loadError ? (
          <>
            <span role="alert" style={{ color: t.red }}>Could not open this note: {loadError}</span>
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="min-h-[44px] rounded-lg px-4"
              style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
            >
              Try again
            </button>
          </>
        ) : (
          <Loader2 aria-label="Loading note" className="w-5 h-5 animate-spin" />
        )}
      </div>
    ));
  }

  // Links resolve among the note's own section only, as on desktop.
  const local = isLocal(note.domain, activeDomain);
  const linkDomain = local ? activeDomain : note.domain === 'UNASSIGNED' ? undefined : note.domain;
  const linkable = allNotes.filter((n) => (linkDomain ? isLocal(n.domain, linkDomain) : n.domain === note.domain));
  const follow = (target: string) => {
    const hit = resolveWikilink(target, linkable);
    if (hit) onNavigate(hit.id);
  };

  const targetDomain = note.domain === 'UNASSIGNED' ? activeDomain : note.domain;
  const eligible = sessions.filter((s) => s.status !== 'archived' && 'domain' in s && s.domain === targetDomain);
  const boundSessionId = note.sessionIds[0];
  const selectedSessionId =
    [targetOverride, boundSessionId, sessionId].find((id) => id && eligible.some((s) => s.id === id)) ??
    eligible[0]?.id ?? '';
  const showSessionSelector = note.status !== 'approved' && eligible.length > 0;
  const hasTarget = Boolean(selectedSessionId) || note.hasSession;
  const blocked = busy || deleted || Boolean(pending) || note.archived;
  const hint = note.archived
    ? 'Archived: it cannot be reviewed'
    : deleted
      ? 'This note was deleted'
      : pending
        ? 'Show the new version before deciding'
        : !hasTarget && note.status !== 'approved'
          ? 'No active session to approve for'
          : null;

  const decide = async (status: 'approved' | 'rejected') => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await setNoteStatus(
        note,
        status,
        status === 'rejected' ? feedback.trim() : undefined,
        status === 'approved' && showSessionSelector ? selectedSessionId : undefined,
      );
      show(next);
      setRejecting(false);
      setFeedback('');
      markNoteSeen(next.id, next.version);
      notify(next.notice ?? `${next.title}: ${status}`, 'success');
    } catch (err) {
      let message: string;
      if (err instanceof NoteConflictError) {
        show(err.current);
        // Close the panel so the new text is read before anything is sent; the typed reason is kept.
        setRejecting(false);
        scrollRef.current?.scrollTo({ top: 0 });
        message = `This proposal changed, so your decision was not saved. Version ${revisionKey(err.current)} is now shown. Read it and decide again.`;
      } else {
        message = `The decision was not saved: ${errorText(err)}`;
      }
      if (mountedRef.current) setProblem(message);
      else notify(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const isWiki = !note.isProposal && note.projectId && note.domain !== 'UNASSIGNED' && note.author === 'wiki-curator';
  const markdown = isWiki ? note.markdown.replace(WIKI_EVENT_COMMENT, '') : note.markdown;
  const banner = 'shrink-0 flex items-start gap-2 px-3 py-2 text-[13px]';
  const action = 'flex-1 min-h-[44px] rounded-lg flex items-center justify-center gap-1.5 text-sm font-semibold disabled:opacity-40';

  return screen(note.title, `${note.domain === 'UNASSIGNED' ? 'UNSORTED' : note.domain} · v${revisionKey(note)}`, (
    <>
      {problem && (
        <div role="alert" className={banner} style={{ backgroundColor: `${t.yellow}18`, color: t.yellow }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="flex-1 min-w-0 break-words">{problem}</span>
          <button type="button" onClick={() => setProblem(null)} aria-label="Dismiss" className="shrink-0 p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {(pending || deleted) && (
        <div role="status" className={banner} style={{ backgroundColor: `${t.yellow}18`, color: t.yellow }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          {deleted ? (
            <span>This note was deleted.</span>
          ) : (
            <>
              <span className="flex-1 min-w-0">Updated to v{revisionKey(pending!)} by {pending!.author}.</span>
              <button
                type="button"
                onClick={() => {
                  show(pending!);
                  setProblem(null);
                  scrollRef.current?.scrollTo({ top: 0 });
                }}
                className="shrink-0 underline"
              >
                Show it
              </button>
            </>
          )}
        </div>
      )}

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4">
        <article
          className="mx-auto max-w-[76ch] min-w-0 space-y-3 break-words [overflow-wrap:anywhere]"
          style={{ ['--niu-font-size' as string]: `${Math.max(15, fontSize)}px` }}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: t.textMuted }}>
            {note.isProposal && <NoteStatusChip status={note.status} t={t} />}
            {note.archived && <span>ARCHIVED</span>}
            {note.conflict && <span style={{ color: t.yellow }}>conflict</span>}
            <span>{note.author} · {new Date(note.updatedAt).toLocaleString()}</span>
          </div>
          <div className="text-xs font-mono" style={{ color: t.textMuted }}>{note.relPath}</div>
          {!/^\s*#\s/.test(markdown) && <h1 className="text-xl font-bold">{note.title}</h1>}
          <Markdown
            text={markdown}
            {...noteImages(note.domain, note.relPath)}
            t={t}
            onWikilink={follow}
            canCreateLink={false}
            isMissingLink={(target) => notesLoaded && !resolveWikilink(target, linkable)}
          />
        </article>
      </div>

      {note.isProposal && (
        <div className="niu-safe-bottom shrink-0 border-t" style={{ backgroundColor: t.bgChrome, borderColor: t.border }}>
          <div className="px-3 py-2 space-y-2">
            {hint && <div className="text-xs" style={{ color: t.textMuted }}>{hint}</div>}
            {rejecting ? (
              <>
                <label className="block text-xs" style={{ color: t.textSecondary }} htmlFor="mobile-proposal-feedback">
                  Why is it rejected? (optional) Sent to the session lead.
                </label>
                <textarea
                  id="mobile-proposal-feedback"
                  rows={3}
                  maxLength={2000}
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  className="w-full rounded-lg px-2 py-1.5 text-base outline-none resize-none"
                  style={{ backgroundColor: t.bgPty, color: t.textPrimary, border: `1px solid ${t.border}` }}
                />
                <div className="flex gap-2">
                  <button type="button" onClick={() => setRejecting(false)} className={action} style={{ border: `1px solid ${t.border}`, color: t.textSecondary }}>
                    Cancel
                  </button>
                  <button type="button" onClick={() => void decide('rejected')} disabled={blocked} className={action} style={{ backgroundColor: `${t.red}28`, color: t.red }}>
                    Reject v{revisionKey(note)}
                  </button>
                </div>
              </>
            ) : (
              <>
                {showSessionSelector && (
                  <select
                    aria-label="Session to continue after approval"
                    value={selectedSessionId}
                    onChange={(e) => setTargetOverride(e.target.value)}
                    disabled={blocked}
                    className="w-full min-h-[40px] rounded-lg px-2 text-base"
                    style={{ backgroundColor: t.bgElevated, color: t.textPrimary, border: `1px solid ${t.border}` }}
                  >
                    {eligible.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id === boundSessionId ? 'Bound: ' : ''}{s.title || s.id}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setRejecting(true)}
                    disabled={blocked || note.status === 'rejected'}
                    className={action}
                    style={{ backgroundColor: `${t.red}20`, color: t.red }}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => void decide('approved')}
                    disabled={blocked || note.status === 'approved' || !hasTarget}
                    className={action}
                    style={{ backgroundColor: t.green, color: '#1e2227' }}
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    Approve v{revisionKey(note)}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  ));
}
