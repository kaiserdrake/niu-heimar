import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileCode2,
  FileDiff,
  FileText,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { errorMessage, HubHttpError } from '../api';
import {
  approveProjectInstructions,
  DEFAULT_INSTRUCTION_LIMITS,
  fetchProjectInstructions,
  inspectInstructionsClient,
  saveProjectInstructions,
  type InstructionsSource,
  type InstructionsStatus,
  type ProjectInstructionsSnapshot,
} from '../lib/projectInstructions';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';
import { Modal } from './Modal';
import { DiffPanel } from './notes/NoteCompare';
import type { ToastItem } from './Toast';

export interface ProjectInstructionsTarget {
  projectId: string;
  projectName: string;
  domain: DomainName;
  /** Session belonging to this exact project (used for GET worktree lookup and PUT/POST). */
  sessionId?: string;
  /** Same-domain session fallback for GET authorization when no session exists for this project. */
  readSessionId?: string;
}

type EditorTab = 'editor' | 'diff';
type DiffViewMode = 'vault' | 'draft';

function sourceLabel(
  source: InstructionsSource,
  status: InstructionsStatus,
  location?: 'session' | 'main'
): string {
  switch (source) {
    case 'devnotes':
      return location === 'main' ? 'DEVNOTES.md (main project folder)' : 'DEVNOTES.md (session worktree)';
    case 'vault':
      return 'Vault instructions (approved)';
    case 'none':
      return 'None';
    case 'unknown':
      switch (status) {
        case 'ssh_unreachable':
          return 'Unknown (SSH unreachable)';
        case 'ssh_read_error':
          return 'Unknown (SSH read error)';
        case 'local_read_error':
          return 'Unknown (local read error)';
        case 'export_error':
          return 'Unknown (export error)';
        default:
          return 'Unknown';
      }
  }
}

function sourceDetail(source: InstructionsSource, status: InstructionsStatus): string {
  switch (source) {
    case 'devnotes':
      return 'Project content, not approved in hub. AGENTS.md / CLAUDE.md win on conflict.';
    case 'vault':
      return 'User-approved copy. Wins over AGENTS.md / CLAUDE.md on conflict.';
    case 'none':
      return 'No project instructions block is sent to agents.';
    case 'unknown':
      switch (status) {
        case 'ssh_unreachable':
          return 'DEVNOTES.md could not be checked over SSH because the host is unreachable.';
        case 'ssh_read_error':
          return 'Remote DEVNOTES.md could not be read (or exceeded the 8 MiB limit).';
        case 'local_read_error':
          return 'Local DEVNOTES.md could not be read (or exceeded the 8 MiB limit).';
        case 'export_error':
          return 'Project instructions could not be prepared within the Tier 0 budget or exported.';
        default:
          return 'Project instructions could not be resolved.';
      }
  }
}

function tokenMeterColor(count: number, limit: number, t: ThemeTokens): string {
  if (count > limit) return t.red;
  if (count >= Math.floor(limit * 0.85)) return t.yellow;
  return t.textSecondary;
}

function formatHttpFailure(err: unknown, domain: DomainName, action: 'read' | 'write'): {
  message: string;
  status?: number;
} {
  if (err instanceof HubHttpError) {
    if (err.status === 401) {
      return {
        status: 401,
        message:
          action === 'read'
            ? `Authentication required (401): pair this browser or open a session in the ${domain} domain to view project instructions.`
            : 'Authentication required (401): pair this browser to save or approve project instructions.',
      };
    }
    if (err.status === 404) {
      return {
        status: 404,
        message: `Not found (404): ${errorMessage(err)}. The session may have closed or belong to another domain.`,
      };
    }
    return { status: err.status, message: errorMessage(err) };
  }
  return { message: errorMessage(err) };
}

export function ProjectInstructionsModal({
  target,
  onClose,
  notify,
  t,
}: {
  target: ProjectInstructionsTarget;
  onClose: () => void;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  t: ThemeTokens;
}) {
  const { projectId, projectName, domain, sessionId, readSessionId } = target;
  const effectiveReadSessionId = sessionId ?? readSessionId;
  const contextKey = JSON.stringify([domain, projectId, sessionId ?? '', readSessionId ?? '']);

  const [stateContextKey, setStateContextKey] = useState(contextKey);
  const [data, setData] = useState<ProjectInstructionsSnapshot | null>(null);
  const [draft, setDraft] = useState('');
  const [tab, setTab] = useState<EditorTab>('editor');
  const [diffMode, setDiffMode] = useState<DiffViewMode>('vault');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [conflictReviewPending, setConflictReviewPending] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [omitSessionOnRetry, setOmitSessionOnRetry] = useState(false);
  const omitSessionRef = useRef(false);

  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const contextKeyRef = useRef(contextKey);
  contextKeyRef.current = contextKey;
  const lastLiveRef = useRef<string | null | undefined>(undefined);

  // Immediately clear any prior domain/project data if the target changes while mounted.
  if (stateContextKey !== contextKey) {
    setStateContextKey(contextKey);
    setData(null);
    setDraft('');
    setTab('editor');
    setDiffMode('vault');
    setLoading(true);
    setSaving(false);
    setApproving(false);
    setError(null);
    setConflict(null);
    setConflictReviewPending(false);
    setConfirmClose(false);
    setOmitSessionOnRetry(false);
    omitSessionRef.current = false;
    lastLiveRef.current = undefined;
  }

  const activeReadSessionId = omitSessionOnRetry ? undefined : effectiveReadSessionId;
  const activeWriteSessionId = omitSessionOnRetry ? undefined : sessionId;

  const load = useCallback(
    async (opts?: {
      keepDraft?: boolean;
      preferDiffIfChanged?: boolean;
      fromConflict?: boolean;
      overrideSessionId?: string | null;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++loadSeqRef.current;
      const reqKey = contextKey;
      const sid =
        opts?.overrideSessionId === null
          ? undefined
          : opts?.overrideSessionId !== undefined
            ? opts.overrideSessionId
            : omitSessionRef.current
              ? undefined
              : effectiveReadSessionId;

      setLoading(true);
      setError(null);
      try {
        const snap = await fetchProjectInstructions(projectId, sid, controller.signal);
        if (controller.signal.aborted || seq !== loadSeqRef.current || contextKeyRef.current !== reqKey) return;
        // Strict domain & project isolation guard.
        if (snap.domain !== domain || snap.projectId !== projectId) return;

        const prevLive = lastLiveRef.current;
        const externalLiveChanged = prevLive !== undefined && snap.live !== prevLive;
        lastLiveRef.current = snap.live;

        setData(snap);
        setConflict(null);
        if (!opts?.keepDraft) {
          setDraft(snap.live ?? snap.template);
          setConflictReviewPending(false);
          setConfirmClose(false);
          if (opts?.preferDiffIfChanged && snap.changed) {
            setDiffMode('vault');
            setTab('diff');
          }
        } else if (opts?.fromConflict || externalLiveChanged) {
          // Never allow Save to silently overwrite an external vault edit without showing its diff first.
          setConflictReviewPending(true);
          setDiffMode('draft');
          setTab('diff');
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== loadSeqRef.current || contextKeyRef.current !== reqKey) return;
        setError(formatHttpFailure(err, domain, 'read'));
      } finally {
        if (seq === loadSeqRef.current && contextKeyRef.current === reqKey) {
          setLoading(false);
        }
      }
    },
    [contextKey, domain, effectiveReadSessionId, projectId]
  );

  useEffect(() => {
    void load({ keepDraft: false, preferDiffIfChanged: true });
    return () => {
      abortRef.current?.abort();
    };
  }, [load]);

  const limits = data?.limits ?? DEFAULT_INSTRUCTION_LIMITS;
  const draftInspection = useMemo(() => inspectInstructionsClient(draft, limits), [draft, limits]);
  const hasDraftErrors = draftInspection.errors.length > 0 || draftInspection.overLimit.length > 0;

  const liveText = data?.live ?? null;
  const isDirty = data !== null && draft !== (liveText ?? data.template);
  const needsInitialSave = data !== null && liveText === null;
  const busy = loading || saving || approving;

  useEffect(() => {
    if (!isDirty && confirmClose) setConfirmClose(false);
  }, [isDirty, confirmClose]);

  const liveValidationErrors = useMemo(() => {
    if (!data?.validation) return [];
    return [...data.validation.errors, ...data.validation.overLimit];
  }, [data?.validation]);

  const canSaveDraft =
    Boolean(data) &&
    Boolean(data?.canApprove) &&
    !busy &&
    !hasDraftErrors &&
    !conflictReviewPending &&
    (isDirty || needsInitialSave || Boolean(data?.changed));

  const canApproveLive =
    Boolean(data) &&
    Boolean(data?.canApprove) &&
    !busy &&
    Boolean(data?.changed) &&
    liveText !== null &&
    liveValidationErrors.length === 0;

  const handleSave = async () => {
    if (!data || !canSaveDraft) return;
    const reqKey = contextKey;
    setSaving(true);
    setError(null);
    setConflict(null);
    try {
      const next = await saveProjectInstructions(projectId, data.revision, draft, activeWriteSessionId);
      if (contextKeyRef.current !== reqKey || next.domain !== domain || next.projectId !== projectId) return;
      lastLiveRef.current = next.live;
      setData(next);
      setDraft(next.live ?? draft);
      setConflictReviewPending(false);
      setConfirmClose(false);
      setTab('editor');
      notify('Project instructions saved and approved', 'success');
    } catch (err) {
      if (contextKeyRef.current !== reqKey) return;
      if (err instanceof HubHttpError && err.status === 409) {
        setConflict(errorMessage(err));
      } else {
        setError(formatHttpFailure(err, domain, 'write'));
      }
    } finally {
      if (contextKeyRef.current === reqKey) setSaving(false);
    }
  };

  const handleApproveLive = async () => {
    if (!data || !canApproveLive) return;
    const reqKey = contextKey;
    setApproving(true);
    setError(null);
    setConflict(null);
    try {
      const next = await approveProjectInstructions(projectId, data.revision, activeWriteSessionId);
      if (contextKeyRef.current !== reqKey || next.domain !== domain || next.projectId !== projectId) return;
      lastLiveRef.current = next.live;
      setData(next);
      setDraft(next.live ?? next.template);
      setConflictReviewPending(false);
      setConfirmClose(false);
      setTab('editor');
      notify('Vault instructions approved', 'success');
    } catch (err) {
      if (contextKeyRef.current !== reqKey) return;
      if (err instanceof HubHttpError && err.status === 409) {
        setConflict(errorMessage(err));
      } else {
        setError(formatHttpFailure(err, domain, 'write'));
      }
    } finally {
      if (contextKeyRef.current === reqKey) setApproving(false);
    }
  };

  const requestClose = (fromEscapeOrBackdrop = false) => {
    if (isDirty) {
      setConfirmClose((cur) => (fromEscapeOrBackdrop ? !cur : true));
      return;
    }
    onClose();
  };

  const domainColor = domain === 'WORK' ? t.yellow : domain === 'EXTRAS' ? t.purple : t.cyan;

  const sourceColor =
    data?.source === 'vault'
      ? t.green
      : data?.source === 'devnotes'
        ? t.blue
        : data?.source === 'unknown'
          ? t.red
          : t.textMuted;

  const effectiveDiffMode: DiffViewMode =
    conflictReviewPending
      ? diffMode
      : data?.changed && isDirty
        ? diffMode
        : data?.changed
          ? 'vault'
          : 'draft';

  return (
    <Modal onClose={() => requestClose(true)} labelledBy="project-instructions-title">
      <div
        className="w-full max-w-4xl h-[85vh] max-h-[820px] rounded-xl shadow-2xl flex flex-col overflow-hidden"
        style={{
          backgroundColor: t.bgMain,
          border: `1px solid ${t.border}`,
          color: t.textPrimary,
        }}
      >
        {/* Header */}
        <div
          className="px-4 py-3 flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <FileText className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
            <h2 id="project-instructions-title" className="text-sm font-semibold truncate">
              Project instructions
            </h2>
            <span
              className="text-[11px] font-mono px-1.5 py-0.5 rounded truncate max-w-[220px]"
              style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
              title={projectId}
            >
              {projectName}
            </span>
            <span
              className="text-[10px] font-mono px-1.5 py-0.5 rounded font-semibold"
              style={{ backgroundColor: `${domainColor}22`, color: domainColor }}
            >
              {domain}
            </span>
            {activeWriteSessionId && (
              <span
                className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                style={{ backgroundColor: t.bgElevated, color: t.textMuted }}
                title={`Checking DEVNOTES.md for session ${activeWriteSessionId}`}
              >
                session scope
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void load({ keepDraft: isDirty, preferDiffIfChanged: false })}
              className="p-1.5 rounded niu-hover-surface disabled:opacity-40"
              style={{ color: t.textSecondary }}
              title="Reload from hub"
              aria-label="Reload from hub"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => requestClose(false)}
              className="p-1.5 rounded niu-hover-surface"
              style={{ color: t.textSecondary }}
              title="Close (Esc)"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Status / Warnings / Banners */}
        <div
          className="px-4 py-2.5 space-y-2 shrink-0 text-xs"
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
        >
          {/* Active source bar */}
          {data ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="text-[11px] font-mono uppercase tracking-wider" style={{ color: t.textMuted }}>
                  Source in use:
                </span>
                <span
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-mono text-[11px] font-medium"
                  style={{ backgroundColor: `${sourceColor}1e`, color: sourceColor, border: `1px solid ${sourceColor}44` }}
                >
                  {data.source === 'vault' ? (
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  ) : data.source === 'devnotes' ? (
                    <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                  ) : data.source === 'unknown' ? (
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Info className="w-3.5 h-3.5 shrink-0" />
                  )}
                  {sourceLabel(data.source, data.status, data.location)}
                </span>
                <span className="text-[11px]" style={{ color: t.textSecondary }}>
                  {sourceDetail(data.source, data.status)}
                </span>
              </div>

              <div className="flex items-center gap-3 font-mono text-[11px] shrink-0">
                {data.approved?.approvedAt && (
                  <span style={{ color: t.textMuted }} title={data.approved.approvedAt}>
                    Approved {new Date(data.approved.approvedAt).toLocaleString()}
                  </span>
                )}
                {data.tier0Tokens > 0 && (
                  <span
                    style={{ color: tokenMeterColor(data.tier0Tokens, limits.tier0, t) }}
                    title="Startup Tier 0 reference block budget"
                  >
                    Tier 0: {data.tier0Tokens} / {limits.tier0} tok
                  </span>
                )}
              </div>
            </div>
          ) : loading ? (
            <div className="flex items-center gap-2 font-mono text-[11px]" style={{ color: t.textMuted }}>
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading project instructions…
            </div>
          ) : null}

          {/* Hub warnings (DEVNOTES override, skipped DEVNOTES missing markers, size warnings, read/export errors) */}
          {data && data.warnings.length > 0 && (
            <div className="space-y-1.5">
              {data.warnings.map((warning, idx) => {
                const isFailure = data.source === 'unknown' || data.status !== 'ok';
                const accent = isFailure ? t.red : t.yellow;
                return (
                  <div
                    key={idx}
                    role="alert"
                    className="flex items-start gap-2 rounded-md px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: `${accent}16`,
                      border: `1px solid ${accent}48`,
                      color: t.textPrimary,
                    }}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: accent }} />
                    <span className="flex-1 min-w-0">{warning}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* DEVNOTES.md token info when DEVNOTES is active */}
          {data?.source === 'devnotes' && data.devnotes && (
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]" style={{ color: t.textSecondary }}>
              <span>DEVNOTES.md tokens:</span>
              <span style={{ color: tokenMeterColor(data.devnotes.tokens.summary, limits.summary, t) }}>
                Summary {data.devnotes.tokens.summary.toLocaleString()} / {limits.summary.toLocaleString()}
              </span>
              <span style={{ color: tokenMeterColor(data.devnotes.tokens.instructions, limits.instructions, t) }}>
                Instructions {data.devnotes.tokens.instructions.toLocaleString()} / {limits.instructions.toLocaleString()}
              </span>
            </div>
          )}

          {/* Pairing / canApprove disabled notice */}
          {data && !data.canApprove && (
            <div
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: `${t.purple}16`,
                border: `1px solid ${t.purple}48`,
                color: t.textPrimary,
              }}
            >
              <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
              <span>
                Approval is disabled because this browser is not paired (or browser pairing is turned off on the hub).
                You can inspect instructions and preview edits, but saving and approving require a paired browser.
              </span>
            </div>
          )}

          {/* Unapproved outside edits banner */}
          {data?.changed && !conflictReviewPending && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: `${t.cyan}16`,
                border: `1px solid ${t.cyan}55`,
                color: t.textPrimary,
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <FileDiff className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
                <span>
                  {liveText === null
                    ? 'The vault instructions file was removed outside this editor. Agents still use the last approved copy until new instructions are saved.'
                    : 'Unapproved edits exist in the vault file. Agents keep using the last approved version until you approve.'}
                </span>
              </div>
              {(tab !== 'diff' || effectiveDiffMode !== 'vault') && (
                <button
                  type="button"
                  onClick={() => {
                    setDiffMode('vault');
                    setTab('diff');
                  }}
                  className="px-2 py-0.5 rounded font-mono text-[11px] font-medium shrink-0"
                  style={{ backgroundColor: `${t.cyan}26`, color: t.cyan, border: `1px solid ${t.cyan}55` }}
                >
                  Review diff
                </button>
              )}
            </div>
          )}

          {/* External edit review required before overwriting */}
          {conflictReviewPending && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-2 text-[11.5px]"
              style={{
                backgroundColor: `${t.yellow}18`,
                border: `1px solid ${t.yellow}55`,
                color: t.textPrimary,
              }}
            >
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: t.yellow }} />
                <span>
                  <strong>External edit detected:</strong> Review the diff between the latest vault file and your draft
                  before saving. Saving your draft will overwrite the external edit.
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {tab !== 'diff' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDiffMode('draft');
                      setTab('diff');
                    }}
                    className="px-2 py-1 rounded font-mono text-[11px]"
                    style={{ backgroundColor: `${t.yellow}28`, border: `1px solid ${t.yellow}55`, color: t.yellow }}
                  >
                    Show diff
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDraft(liveText ?? data?.template ?? '');
                    setConflictReviewPending(false);
                    setTab(data?.changed ? 'diff' : 'editor');
                    setDiffMode('vault');
                  }}
                  className="px-2 py-1 rounded font-mono text-[11px]"
                  style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
                >
                  Use latest vault file
                </button>
                <button
                  type="button"
                  onClick={() => setConflictReviewPending(false)}
                  className="px-2 py-1 rounded font-mono text-[11px] font-medium"
                  style={{ backgroundColor: `${t.blue}26`, border: `1px solid ${t.blue}55`, color: t.blue }}
                >
                  I&apos;ve reviewed — keep my draft
                </button>
              </div>
            </div>
          )}

          {/* Revision conflict banner */}
          {conflict && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-2 text-[11.5px]"
              style={{
                backgroundColor: `${t.red}18`,
                border: `1px solid ${t.red}55`,
                color: t.textPrimary,
              }}
            >
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: t.red }} />
                <span>
                  <strong>Revision conflict:</strong> {conflict}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void load({ keepDraft: true, fromConflict: true, preferDiffIfChanged: false })}
                  className="px-2 py-1 rounded font-mono text-[11px] disabled:opacity-40"
                  style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
                >
                  Reload &amp; diff against my draft
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void load({ keepDraft: false, preferDiffIfChanged: true })}
                  className="px-2 py-1 rounded font-mono text-[11px] disabled:opacity-40"
                  style={{ backgroundColor: `${t.red}28`, border: `1px solid ${t.red}55`, color: t.red }}
                >
                  Reload &amp; discard draft
                </button>
              </div>
            </div>
          )}

          {/* General / 401 / 404 error banner */}
          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: `${t.red}18`,
                border: `1px solid ${t.red}55`,
                color: t.red,
              }}
            >
              <span className="flex-1 min-w-0">{error.message}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {error.status === 404 && activeReadSessionId && (
                  <button
                    type="button"
                    onClick={() => {
                      omitSessionRef.current = true;
                      setOmitSessionOnRetry(true);
                      void load({ keepDraft: isDirty, preferDiffIfChanged: false, overrideSessionId: null });
                    }}
                    className="px-2 py-0.5 rounded font-mono text-[11px]"
                    style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
                  >
                    Retry without session
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void load({ keepDraft: isDirty, preferDiffIfChanged: false })}
                  className="px-2 py-0.5 rounded font-mono text-[11px]"
                  style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
                >
                  Retry
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Tab bar */}
        {data && (
          <div
            className="px-4 py-1.5 flex items-center justify-between gap-2 shrink-0 text-xs font-mono"
            style={{ backgroundColor: t.bgMain, borderBottom: `1px solid ${t.borderSubtle}` }}
          >
            <div className="flex items-center gap-1" role="tablist" aria-label="Instructions view">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'editor'}
                onClick={() => setTab('editor')}
                className="px-2.5 py-1 rounded flex items-center gap-1.5"
                style={{
                  backgroundColor: tab === 'editor' ? t.bgElevated : 'transparent',
                  color: tab === 'editor' ? t.textPrimary : t.textMuted,
                }}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Editor</span>
                {isDirty && (
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: t.yellow }} title="Unsaved edits" />
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'diff'}
                onClick={() => setTab('diff')}
                className="px-2.5 py-1 rounded flex items-center gap-1.5"
                style={{
                  backgroundColor: tab === 'diff' ? t.bgElevated : 'transparent',
                  color: tab === 'diff' ? t.textPrimary : t.textMuted,
                }}
              >
                <FileDiff className="w-3.5 h-3.5" />
                <span>Diff</span>
                {conflictReviewPending ? (
                  <span
                    className="text-[10px] px-1.5 py-0.2 rounded-full"
                    style={{ backgroundColor: `${t.yellow}26`, color: t.yellow }}
                  >
                    review
                  </span>
                ) : data.changed ? (
                  <span
                    className="text-[10px] px-1.5 py-0.2 rounded-full"
                    style={{ backgroundColor: `${t.cyan}26`, color: t.cyan }}
                  >
                    pending
                  </span>
                ) : null}
              </button>
            </div>

            {tab === 'editor' && (
              <div className="flex items-center gap-1.5">
                {draftInspection.hasCrlf && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => prev.replace(/\r\n?/g, '\n'))}
                    className="px-2 py-0.5 rounded text-[11px]"
                    style={{ backgroundColor: `${t.yellow}22`, color: t.yellow, border: `1px solid ${t.yellow}44` }}
                    title="Convert Windows CRLF line endings to LF so markers match"
                  >
                    Fix CRLF
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDraft(data.template)}
                  className="px-2 py-0.5 rounded text-[11px] niu-hover-surface disabled:opacity-40"
                  style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
                  title="Replace editor text with the required two-tier template"
                >
                  {draft.trim() ? 'Reset to template' : 'Insert template'}
                </button>
              </div>
            )}

            {tab === 'diff' && data.changed && isDirty && (
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setDiffMode('draft')}
                  className="px-2 py-0.5 rounded"
                  style={{
                    backgroundColor: effectiveDiffMode === 'draft' ? t.bgElevated : 'transparent',
                    color: effectiveDiffMode === 'draft' ? t.textPrimary : t.textMuted,
                  }}
                >
                  Latest vault vs Draft
                </button>
                <button
                  type="button"
                  onClick={() => setDiffMode('vault')}
                  className="px-2 py-0.5 rounded"
                  style={{
                    backgroundColor: effectiveDiffMode === 'vault' ? t.bgElevated : 'transparent',
                    color: effectiveDiffMode === 'vault' ? t.textPrimary : t.textMuted,
                  }}
                >
                  Approved vs Vault
                </button>
              </div>
            )}
          </div>
        )}

        {/* Main body */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {!data ? (
            <div className="flex-1 flex items-center justify-center font-mono text-xs" style={{ color: t.textMuted }}>
              {loading ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading…
                </span>
              ) : (
                <span>Unable to load project instructions.</span>
              )}
            </div>
          ) : tab === 'diff' ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {!data.changed && !isDirty ? (
                <div
                  className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center font-mono text-xs"
                  style={{ color: t.textMuted }}
                >
                  <CheckCircle2 className="w-5 h-5" style={{ color: t.green }} />
                  <div>
                    {liveText === null && !data.approved
                      ? 'No vault instructions exist yet. Use the Editor tab to create and approve them.'
                      : 'Vault file matches the approved instructions. No unapproved outside edits.'}
                  </div>
                </div>
              ) : effectiveDiffMode === 'draft' ? (
                <div className="flex-1 min-h-0 overflow-hidden">
                  <DiffPanel
                    oldText={liveText ?? ''}
                    newText={draft}
                    t={t}
                    header={
                      <div className="flex items-center gap-2 flex-wrap">
                        <span style={{ color: t.textPrimary }}>
                          {liveText === null ? 'No vault file yet' : 'Latest vault file'}
                        </span>
                        <span>→</span>
                        <span style={{ color: t.yellow }}>Your unsaved draft</span>
                      </div>
                    }
                    actions={
                      <button
                        type="button"
                        onClick={() => setTab('editor')}
                        className="px-2 py-1 rounded text-[11px] font-mono niu-hover-surface"
                        style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
                      >
                        Back to editor
                      </button>
                    }
                  />
                </div>
              ) : (
                <>
                  {liveValidationErrors.length > 0 && (
                    <div
                      className="px-4 py-2 text-[11.5px] flex items-start gap-2 shrink-0"
                      style={{
                        backgroundColor: `${t.red}16`,
                        borderBottom: `1px solid ${t.red}44`,
                        color: t.red,
                      }}
                    >
                      <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        Cannot approve vault file as-is: {liveValidationErrors.join('. ')}. Fix it in the Editor tab and
                        save.
                      </span>
                    </div>
                  )}
                  <div className="flex-1 min-h-0 overflow-hidden">
                    <DiffPanel
                      oldText={data.approved?.body ?? ''}
                      newText={liveText ?? ''}
                      t={t}
                      header={
                        <div className="flex items-center gap-2 flex-wrap">
                          <span style={{ color: t.textPrimary }}>
                            {data.approved ? 'Approved version' : 'No approved version yet'}
                          </span>
                          <span>→</span>
                          <span style={{ color: t.cyan }}>
                            {liveText === null ? 'Vault file (deleted)' : 'Vault file (live, unapproved)'}
                          </span>
                        </div>
                      }
                      actions={
                        <button
                          type="button"
                          disabled={!canApproveLive}
                          onClick={() => void handleApproveLive()}
                          className="px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 disabled:opacity-40"
                          style={{
                            backgroundColor: canApproveLive ? `${t.green}26` : t.bgElevated,
                            color: canApproveLive ? t.green : t.textMuted,
                            border: `1px solid ${canApproveLive ? `${t.green}66` : t.border}`,
                          }}
                          title={
                            !data.canApprove
                              ? 'Approval requires a paired browser'
                              : liveText === null
                                ? 'Cannot approve a missing vault file'
                                : liveValidationErrors.length > 0
                                  ? liveValidationErrors.join('. ')
                                  : 'Approve current vault file without editing'
                          }
                        >
                          {approving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>Approve vault edits</span>
                        </button>
                      }
                    />
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Marker check & Token counts bar */}
              <div
                className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 font-mono text-[11px]"
                style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {draftInspection.markers.map((m) => (
                    <span
                      key={m.marker}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: m.found ? `${t.green}18` : `${t.red}18`,
                        color: m.found ? t.green : t.red,
                        border: `1px solid ${m.found ? `${t.green}40` : `${t.red}44`}`,
                      }}
                      title={m.found ? `Found on line ${m.line}` : `Missing required whole-line marker: ${m.marker}`}
                    >
                      {m.found ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                      <span>{m.marker}</span>
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <span
                    style={{ color: tokenMeterColor(draftInspection.tokens.summary, limits.summary, t) }}
                    title="Tier 1 (# Summary) token estimate"
                  >
                    Summary: {draftInspection.tokens.summary.toLocaleString()} / {limits.summary.toLocaleString()} tok
                  </span>
                  <span
                    style={{ color: tokenMeterColor(draftInspection.tokens.instructions, limits.instructions, t) }}
                    title="Tier 2 (# Instructions) token estimate"
                  >
                    Instructions: {draftInspection.tokens.instructions.toLocaleString()} /{' '}
                    {limits.instructions.toLocaleString()} tok
                  </span>
                </div>
              </div>

              {/* Validation errors bar */}
              {(hasDraftErrors || draftInspection.hasCrlf) && (
                <div
                  className="px-4 py-1.5 text-[11px] font-mono flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0"
                  style={{
                    backgroundColor: `${t.red}14`,
                    borderBottom: `1px solid ${t.red}40`,
                    color: t.red,
                  }}
                >
                  {[...draftInspection.errors, ...draftInspection.overLimit].map((msg, i) => (
                    <span key={i} className="inline-flex items-center gap-1">
                      <XCircle className="w-3 h-3 shrink-0" />
                      {msg}
                    </span>
                  ))}
                  {draftInspection.hasCrlf && (
                    <span className="inline-flex items-center gap-1" style={{ color: t.yellow }}>
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      Windows line endings (CRLF) count as missing markers.
                    </span>
                  )}
                </div>
              )}

              {/* Textarea editor */}
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    if (canSaveDraft) void handleSave();
                  }
                }}
                spellCheck={false}
                aria-label="Project instructions markdown"
                placeholder={data.template}
                className="flex-1 min-h-0 w-full resize-none p-4 font-mono text-[12.5px] leading-relaxed outline-none"
                style={{
                  backgroundColor: t.bgMain,
                  color: t.textPrimary,
                }}
              />
            </div>
          )}
        </div>

        {/* Unsaved draft close confirmation bar */}
        {confirmClose && isDirty && (
          <div
            role="alert"
            className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs font-mono"
            style={{
              backgroundColor: `${t.yellow}1a`,
              borderTop: `1px solid ${t.yellow}55`,
              color: t.textPrimary,
            }}
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: t.yellow }} />
              Discard unsaved draft and close?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmClose(false)}
                className="px-2.5 py-1 rounded text-[11px] niu-hover-surface"
                style={{ backgroundColor: t.bgElevated, color: t.textPrimary, border: `1px solid ${t.border}` }}
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-2.5 py-1 rounded text-[11px] font-medium"
                style={{ backgroundColor: `${t.red}28`, color: t.red, border: `1px solid ${t.red}55` }}
              >
                Discard &amp; close
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs"
          style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.border}` }}
        >
          <div className="font-mono text-[11px] min-w-0 truncate" style={{ color: t.textMuted }}>
            {!data
              ? '—'
              : conflictReviewPending
                ? 'Review external vault diff before saving'
                : needsInitialSave
                  ? 'Not saved in vault yet (template loaded)'
                  : isDirty
                    ? 'Unsaved edits in editor'
                    : data.changed
                      ? 'Vault file has unapproved edits'
                      : 'Saved & approved'}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {data && isDirty && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(liveText ?? data.template);
                  setConflictReviewPending(false);
                  setConfirmClose(false);
                }}
                className="px-2.5 py-1.5 rounded text-xs font-mono flex items-center gap-1.5 niu-hover-surface disabled:opacity-40"
                style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Revert</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => requestClose(false)}
              className="px-3 py-1.5 rounded text-xs font-mono niu-hover-surface"
              style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
            >
              Close
            </button>
            <button
              type="button"
              disabled={!canSaveDraft}
              onClick={() => void handleSave()}
              className="px-3 py-1.5 rounded text-xs font-mono font-medium flex items-center gap-1.5 disabled:opacity-40"
              style={{
                backgroundColor: canSaveDraft ? `${t.blue}28` : t.bgElevated,
                color: canSaveDraft ? t.blue : t.textMuted,
                border: `1px solid ${canSaveDraft ? `${t.blue}66` : t.border}`,
              }}
              title={
                !data?.canApprove
                  ? 'Saving and approving require a paired browser'
                  : conflictReviewPending
                    ? 'Review the external vault diff before overwriting'
                    : hasDraftErrors
                      ? [...draftInspection.errors, ...draftInspection.overLimit].join('. ')
                      : 'Save to vault and approve (Ctrl/Cmd+S)'
              }
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save &amp; Approve</span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
