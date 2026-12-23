import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitCommit,
  GitMerge,
  Loader2,
  Minus,
  Pencil,
  RefreshCw,
  Sparkles,
  Upload,
  X,
  ShieldCheck,
} from 'lucide-react';
import { hubFetch } from '../api';
import { TerminalContextMenu } from '../components/TerminalContextMenu';
import { readScoped, SessionRequestGuard, type ScopedState } from '../lib/vcsSessionGuard';
import type { ThemeTokens } from '../theme';
import { CommitFormatEditors } from '../views/SettingsView';
import type { DomainName, ProjectConfig } from '../types';
import { StageFilesModal, type UnstagedFile } from './StageFilesModal';
import { SubmitMrSection } from './SubmitMrSection';

type ResolvedCommitFormat = {
  source: 'gitmessage' | 'domain' | 'default';
  domain: DomainName;
  label: string;
  template: string;
  hasGitmessage: boolean;
  warning?: string;
};

// ============================================================================
// Center View: GitHub / GitLab Plugin (Live Hub /api/sessions/:id/vcs)
// ============================================================================

const CONVENTIONAL_PLACEHOLDER = [
  'feat(scope): short imperative summary',
  '',
  '[optional body: explain what changed and why]',
  '',
  '[optional footers: e.g. BREAKING CHANGE: ... or Refs: #...]',
].join('\n');

type GitInProgressOp = 'merge' | 'cherry-pick' | 'revert' | 'rebase';

interface StagedFile {
  status: string;
  path: string;
  origPath?: string;
  conflict?: boolean;
}

const stagedFileKey = (f: StagedFile) => `${f.conflict ? 'U!' : f.status}:${f.origPath ?? ''}:${f.path}`;
const stagedFileLabel = (f: StagedFile) => (f.origPath ? `${f.origPath} → ${f.path}` : f.path);
const stagedFilePaths = (f: StagedFile) => (f.status === 'R' && f.origPath ? [f.origPath, f.path] : [f.path]);

interface VcsOverview {
  remoteUrl: string | null;
  currentBranch: string;
  defaultBranch: string;
  defaultBranchHasCommits: boolean;
  defaultBranchPublished: boolean;
  currentBranchPublished: boolean;
  /** Absent from an older hub; null when git has no identity configured. */
  commitIdentity?: { name: string; email: string; scope: string } | null;
  inProgressOp?: GitInProgressOp | null;
  stagedFiles: StagedFile[];
  unstagedCount: number;
  unstagedFiles?: UnstagedFile[];
  unpushedCommits: Array<{ hash: string; subject: string }>;
  pushProposals: Array<{
    id: string;
    title: string;
    detail: string;
    targetBranch: string;
    priority: 'high' | 'normal';
  }>;
}

interface CommitDraft {
  commitMsg: string;
  generatedBy: string | null;
  generating: boolean;
  log: string[] | null;
}

const EMPTY_DRAFT: CommitDraft = { commitMsg: '', generatedBy: null, generating: false, log: null };

// Kept outside the component so a draft, its log and a running generation survive view switches.
const drafts = new Map<string, CommitDraft>();
const draftListeners = new Set<() => void>();

function updateDraft(sessionId: string, update: (prev: CommitDraft) => Partial<CommitDraft>) {
  const prev = drafts.get(sessionId) || EMPTY_DRAFT;
  drafts.set(sessionId, { ...prev, ...update(prev) });
  draftListeners.forEach((notify) => notify());
}

function subscribeDrafts(listener: () => void) {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

export function GitVcsPluginPane({
  directory,
  sessionId,
  project,
  repoRoot,
  branch,
  onNotify,
  onVcsChanged,
  onGitStage,
  t,
}: {
  directory?: boolean;
  sessionId: string;
  project?: ProjectConfig;
  repoRoot?: string;
  branch: string;
  onNotify: (msg: string) => void;
  onVcsChanged?: () => void;
  onGitStage: () => void;
  t: ThemeTokens;
}) {
  const draft = useSyncExternalStore(subscribeDrafts, () => drafts.get(sessionId) || EMPTY_DRAFT);
  const { commitMsg, generatedBy, generating } = draft;
  const setCommitMsg = (value: string) => updateDraft(sessionId, () => ({ commitMsg: value }));
  const guardRef = useRef<SessionRequestGuard | null>(null);
  if (!guardRef.current) guardRef.current = new SessionRequestGuard(sessionId);
  guardRef.current.syncSession(sessionId);

  const [busyState, setBusyState] = useState<ScopedState<boolean> | null>(null);
  const [unstagingState, setUnstagingState] = useState<ScopedState<string> | null>(null);
  const [statusLoadingState, setStatusLoadingState] = useState<ScopedState<boolean> | null>(null);
  const [stagingState, setStagingState] = useState<ScopedState<boolean> | null>(null);
  const [unstagePickerState, setUnstagePickerState] = useState<ScopedState<boolean> | null>(null);
  const [stagedMenuState, setStagedMenuState] = useState<
    ScopedState<{ x: number; y: number; file: StagedFile }> | null
  >(null);
  const [overviewState, setOverviewState] = useState<ScopedState<VcsOverview> | null>(null);
  const [pendingConfirmState, setPendingConfirmState] = useState<
    ScopedState<{ action: 'push' | 'merge'; targetBranch?: string; effectiveBranch: string }> | null
  >(null);
  const stagedRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const busy = readScoped(busyState, sessionId) ?? false;
  const unstagingKey = readScoped(unstagingState, sessionId);
  const statusLoading = readScoped(statusLoadingState, sessionId) ?? false;
  const staging = readScoped(stagingState, sessionId) ?? false;
  const unstagePicking = readScoped(unstagePickerState, sessionId) ?? false;
  const stagedMenu = readScoped(stagedMenuState, sessionId);
  const overview = readScoped(overviewState, sessionId);
  const [formatState, setFormatState] = useState<ScopedState<ResolvedCommitFormat> | null>(null);
  const [editingFormat, setEditingFormat] = useState(false);
  const [formatRevision, setFormatRevision] = useState(0);
  const [formatError, setFormatError] = useState(false);
  const refreshFormat = () => setFormatRevision(n => n + 1);
  const commitFormat = readScoped(formatState, sessionId);
  const repoOverride = commitFormat?.source === 'gitmessage';
  const formatSource = repoOverride ? 'Repository .gitmessage'
    : commitFormat?.source === 'domain' ? `${commitFormat.domain} domain format`
    : 'Default Conventional Commits 1.0.0';
  const formatTooltip = [formatSource, commitFormat?.template].filter(Boolean).join('\n\n');

  useEffect(() => { setEditingFormat(false); }, [sessionId]);

  useEffect(() => {
    let active = true;
    setFormatError(false);
    hubFetch<ResolvedCommitFormat>(`/api/sessions/${encodeURIComponent(sessionId)}/vcs/commit-format`).then(
      value => { if (active) setFormatState({ sessionId, value }); },
      () => { if (active) setFormatError(true); },
    );
    return () => { active = false; };
  }, [sessionId, formatRevision]);

  const pendingConfirm = readScoped(pendingConfirmState, sessionId);

  const closeStaging = useCallback(() => setStagingState(null), []);
  const closeUnstagePicker = useCallback(() => setUnstagePickerState(null), []);
  const readyLine = `Ready · ${project?.vcs === 'other' ? 'Git' : project?.vcs === 'gitlab' ? 'GitLab (glab)' : 'GitHub (gh)'} · branch ${directory ? overview?.currentBranch || 'unknown' : branch}`;
  const log = draft.log || [readyLine];
  const appendLog = (targetSessionId: string, baseReadyLine: string, lines: string[]) =>
    updateDraft(targetSessionId, (prev) => ({ log: [...(prev.log || [baseReadyLine]), ...lines] }));

  const isGitLab = project?.vcs === 'gitlab';
  const nothingStaged = overview !== null && overview.stagedFiles.length === 0;
  const hasConflicts = overview !== null && overview.stagedFiles.some((f) => f.conflict);
  const hasUnstageableFiles = overview !== null && overview.stagedFiles.some((f) => !f.conflict);
  const inProgressOp = overview?.inProgressOp ?? null;
  const unstageBlockedReason = inProgressOp
    ? `Cannot unstage while a ${inProgressOp} is in progress`
    : null;

  const loadStatus = useCallback(async (targetSessionId = sessionId): Promise<boolean> => {
    const guard = guardRef.current!;
    const token = guard.beginStatus(targetSessionId);
    setStatusLoadingState({ sessionId: targetSessionId, value: true });
    try {
      const res = await hubFetch<VcsOverview>(
        `/api/sessions/${encodeURIComponent(targetSessionId)}/vcs/status`
      );
      if (!guard.isStatusCurrent(token)) return false;
      setOverviewState({ sessionId: targetSessionId, value: res });
      return true;
    } catch {
      // keep previous overview for the same session
      return false;
    } finally {
      if (guard.isStatusCurrent(token)) {
        setStatusLoadingState({ sessionId: targetSessionId, value: false });
      }
    }
  }, [sessionId]);

  useEffect(() => {
    guardRef.current?.syncSession(sessionId);
    stagedRowRefs.current.clear();
    setOverviewState(null);
    setBusyState(null);
    setUnstagingState(null);
    setStagingState(null);
    setUnstagePickerState(null);
    setStagedMenuState(null);
    setPendingConfirmState(null);
    setStatusLoadingState(null);
    void loadStatus(sessionId);
  }, [sessionId, loadStatus]);

  const generateCommitMessage = async () => {
    const reqSession = sessionId;
    const reqReady = readyLine;
    const guard = guardRef.current!;
    updateDraft(reqSession, () => ({ generating: true }));
    try {
      const res = await hubFetch<{
        message: string;
        provider: string;
        model: string;
        route: string;
        usedFallback?: boolean;
        fallbackReason?: string;
        warnings?: string[];
      }>(`/api/sessions/${encodeURIComponent(reqSession)}/vcs/generate-commit-message`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const agentLabel = `${res.provider}/${res.model}${res.usedFallback ? ' (fallback)' : ''}`;
      updateDraft(reqSession, (prev) => ({
        commitMsg: res.message,
        generatedBy: agentLabel,
        log: [...(prev.log || [reqReady]), `$ git-ops agent (${agentLabel}) generated commit message`, ...(res.warnings ?? [])],
      }));
      if (guard.isSessionActive(reqSession)) {
        onNotify(`Commit message generated by ${agentLabel}`);
      }
    } catch (err) {
      const msg = (err as Error).message || 'Failed to generate commit message';
      appendLog(reqSession, reqReady, [`Error: ${msg}`]);
      if (guard.isSessionActive(reqSession)) onNotify(msg);
    } finally {
      updateDraft(reqSession, () => ({ generating: false }));
    }
  };

  const stageFiles = async (paths: string[]) => {
    const reqSession = sessionId;
    const reqReady = readyLine;
    const guard = guardRef.current!;
    const token = guard.beginOp(reqSession);
    setBusyState({ sessionId: reqSession, value: true });
    try {
      await hubFetch(`/api/sessions/${encodeURIComponent(reqSession)}/vcs/stage`, {
        method: 'POST',
        body: JSON.stringify({ paths }),
      });
      appendLog(reqSession, reqReady, [`$ git add (${paths.length} file${paths.length === 1 ? '' : 's'})`, paths.join('\n')]);
      onVcsChanged?.();
      if (!guard.isSessionActive(reqSession)) return;
      setStagingState(null);
      await loadStatus(reqSession);
    } catch (err) {
      const msg = (err as Error).message;
      appendLog(reqSession, reqReady, [`Error: ${msg}`]);
      if (guard.isSessionActive(reqSession)) onNotify(msg);
    } finally {
      if (guard.isOpCurrent(token)) {
        setBusyState(null);
      }
    }
  };

  const unstageFile = async (file: StagedFile) => {
    if (busy || generating || file.conflict || inProgressOp) return;
    const reqSession = sessionId;
    const reqReady = readyLine;
    const guard = guardRef.current!;
    const token = guard.beginOp(reqSession);
    const key = stagedFileKey(file);
    const paths = stagedFilePaths(file);
    const label = stagedFileLabel(file);
    setStagedMenuState(null);
    setBusyState({ sessionId: reqSession, value: true });
    setUnstagingState({ sessionId: reqSession, value: key });
    try {
      await hubFetch(`/api/sessions/${encodeURIComponent(reqSession)}/vcs/unstage`, {
        method: 'POST',
        body: JSON.stringify({ paths }),
      });
      appendLog(reqSession, reqReady, [`$ git reset -- ${label}`]);
      onVcsChanged?.();
      if (!guard.isSessionActive(reqSession)) return;
      const refreshed = await loadStatus(reqSession);
      if (!refreshed && guard.isSessionActive(reqSession)) {
        setOverviewState((prev) =>
          prev && prev.sessionId === reqSession
            ? {
                sessionId: reqSession,
                value: {
                  ...prev.value,
                  stagedFiles: prev.value.stagedFiles.filter((item) => stagedFileKey(item) !== key),
                },
              }
            : prev
        );
      }
    } catch (err) {
      const msg = (err as Error).message;
      appendLog(reqSession, reqReady, [`Error: ${msg}`]);
      if (guard.isSessionActive(reqSession)) onNotify(msg);
    } finally {
      if (guard.isOpCurrent(token)) {
        setBusyState(null);
        setUnstagingState(null);
      }
    }
  };

  /** Unstages the files ticked in the picker, identified by their staged-row key. */
  const unstagePicked = async (keys: string[]) => {
    if (busy || generating || !overview || inProgressOp) return;
    const files = overview.stagedFiles.filter((f) => !f.conflict && keys.includes(stagedFileKey(f)));
    if (files.length === 0) return;
    const reqSession = sessionId;
    const reqReady = readyLine;
    const guard = guardRef.current!;
    const token = guard.beginOp(reqSession);
    setBusyState({ sessionId: reqSession, value: true });
    try {
      await hubFetch(`/api/sessions/${encodeURIComponent(reqSession)}/vcs/unstage`, {
        method: 'POST',
        body: JSON.stringify({ paths: files.flatMap(stagedFilePaths) }),
      });
      appendLog(reqSession, reqReady, [
        `$ git reset (${files.length} file${files.length === 1 ? '' : 's'})`,
        files.map(stagedFileLabel).join('\n'),
      ]);
      onVcsChanged?.();
      if (!guard.isSessionActive(reqSession)) return;
      setUnstagePickerState(null);
      await loadStatus(reqSession);
    } catch (err) {
      const msg = (err as Error).message;
      appendLog(reqSession, reqReady, [`Error: ${msg}`]);
      if (guard.isSessionActive(reqSession)) onNotify(msg);
    } finally {
      if (guard.isOpCurrent(token)) {
        setBusyState(null);
      }
    }
  };

  const focusStagedRow = (key: string) => stagedRowRefs.current.get(key)?.focus();
  const openStagedMenuAt = (el: Element, file: StagedFile) => {
    if (file.conflict) return;
    const rect = el.getBoundingClientRect();
    setStagedMenuState({ sessionId, value: { x: rect.left + 24, y: rect.bottom, file } });
  };
  const onStagedRowKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, file: StagedFile, idx: number) => {
    if (e.target !== e.currentTarget || !overview) return;
    const files = overview.stagedFiles;
    if (e.key === 'ArrowDown' && files.length > 0) {
      focusStagedRow(stagedFileKey(files[Math.min(files.length - 1, idx + 1)]));
    } else if (e.key === 'ArrowUp' && files.length > 0) {
      focusStagedRow(stagedFileKey(files[Math.max(0, idx - 1)]));
    } else if (e.key === 'Home' && files.length > 0) {
      focusStagedRow(stagedFileKey(files[0]));
    } else if (e.key === 'End' && files.length > 0) {
      focusStagedRow(stagedFileKey(files[files.length - 1]));
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      if (!busy && !generating && !file.conflict && !inProgressOp) void unstageFile(file);
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      if (file.conflict) return;
      openStagedMenuAt(e.currentTarget, file);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        setPendingConfirmState(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, busy]);

  const executeAction = async (action: 'commit' | 'push' | 'merge', targetBranch?: string) => {
    const reqSession = sessionId;
    const reqReady = readyLine;
    const guard = guardRef.current!;
    const token = guard.beginOp(reqSession);
    setBusyState({ sessionId: reqSession, value: true });
    try {
      const res = await hubFetch<{ stdout: string; stderr: string; exitCode: number }>(
        `/api/sessions/${encodeURIComponent(reqSession)}/vcs`,
        {
          method: 'POST',
          body: JSON.stringify({
            action,
            message: commitMsg.trim(),
            branch: targetBranch,
          }),
        }
      );
      appendLog(reqSession, reqReady, [
        `$ vcs ${action}${targetBranch ? ` ${targetBranch}` : ''} [exit ${res.exitCode}]`,
        ...(res.stdout ? [res.stdout.trim()] : []),
        ...(res.stderr ? [res.stderr.trim()] : []),
      ]);
      if (action === 'commit' && res.exitCode === 0) {
        updateDraft(reqSession, () => ({ commitMsg: '', generatedBy: null }));
      }
      onVcsChanged?.();
      if (!guard.isSessionActive(reqSession)) return;
      onNotify(`VCS ${action}${targetBranch ? ` (${targetBranch})` : ''}: exit ${res.exitCode}`);
      await loadStatus(reqSession);
    } catch (err) {
      appendLog(reqSession, reqReady, [`Error: ${(err as Error).message}`]);
    } finally {
      if (guard.isOpCurrent(token)) {
        setBusyState(null);
      }
    }
  };

  const trigger = async (action: 'commit' | 'push' | 'merge', targetBranch?: string) => {
    if (directory && action === 'push') {
      if (!overview?.currentBranch || (targetBranch && targetBranch !== overview.currentBranch)) {
        onNotify('Refresh Git status and confirm the current branch.');
        return;
      }
      targetBranch = overview.currentBranch;
    }
    const effectiveBranch = targetBranch || overview?.currentBranch || branch;
    if (action === 'commit') {
      if (!commitMsg.trim()) {
        onNotify('Enter or generate a commit message first');
        return;
      }
      await executeAction('commit', targetBranch);
      return;
    }
    setPendingConfirmState({ sessionId, value: { action, targetBranch, effectiveBranch } });
  };

  const activeBranch = overview?.currentBranch || (directory ? 'unknown' : branch);

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4 font-mono text-xs" style={{ backgroundColor: t.bgMain }}>
      {repoRoot && <div className="break-all" style={{ color: t.textSecondary }}>Repository root · {repoRoot}</div>}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4" style={{ color: isGitLab ? t.yellow : t.blue }} />
          <span className="font-semibold text-sm" style={{ color: t.textPrimary }}>
            {project?.vcs === 'other' ? 'Git · EXTRAS' : isGitLab ? 'GitLab Plugin (glab · WORK)' : 'GitHub Plugin (gh · PERSONAL)'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="px-2 py-0.5 rounded text-[11px]"
            style={{ backgroundColor: t.bgChrome, color: t.cyan, border: `1px solid ${t.border}` }}
          >
            branch: {activeBranch}
          </span>
          {overview?.commitIdentity !== undefined && (
            <span
              className="px-2 py-0.5 rounded text-[11px]"
              style={{
                backgroundColor: t.bgChrome,
                color: overview.commitIdentity ? t.textPrimary : t.red,
                border: `1px solid ${overview.commitIdentity ? t.border : t.red}`,
              }}
              title="Author of the next commit in this checkout"
            >
              {overview.commitIdentity
                ? `commit as: ${overview.commitIdentity.name} <${overview.commitIdentity.email}> · ${
                    { local: 'repo config', worktree: 'worktree config', global: 'global config', system: 'system config' }[
                      overview.commitIdentity.scope
                    ] ?? overview.commitIdentity.scope
                  }`
                : 'commit as: no git user.name / user.email set'}
            </span>
          )}
          <button
            type="button"
            disabled={statusLoading}
            onClick={() => { void loadStatus(); refreshFormat(); }}
            className="p-1.5 rounded-md niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
            title="Refresh git status, commit format & push proposals"
            aria-label="Refresh git status"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Push Proposals & Remote Tracking Status */}
      {overview && (
        <div
          className="rounded-xl p-4 space-y-3"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
              Remote &amp; Push Proposals
            </span>
            <span className="text-[10.5px] truncate max-w-[360px]" style={{ color: t.textSecondary }}>
              {overview.remoteUrl ? `origin: ${overview.remoteUrl}` : 'No origin remote configured'}
            </span>
          </div>

          {overview.pushProposals.length > 0 ? (
            <div className="space-y-2">
              {overview.pushProposals.map((prop) => {
                const isHigh = prop.priority === 'high';
                return (
                  <div
                    key={prop.id}
                    className="rounded-lg px-3 py-2.5 flex items-center justify-between gap-3 flex-wrap"
                    style={{
                      backgroundColor: isHigh ? `${t.yellow}16` : `${t.blue}14`,
                      border: `1px solid ${isHigh ? `${t.yellow}55` : `${t.blue}44`}`,
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div
                        className="flex items-center gap-1.5 font-semibold text-[11.5px]"
                        style={{ color: isHigh ? t.yellow : t.textPrimary }}
                      >
                        {isHigh ? (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <Upload className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                        )}
                        <span>{prop.title}</span>
                      </div>
                      <div className="text-[10.5px]" style={{ color: t.textSecondary }}>
                        {prop.detail}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy || generating}
                      onClick={() => void trigger('push', prop.targetBranch)}
                      className="px-3 py-1.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                      style={{
                        backgroundColor: isHigh ? `${t.yellow}26` : `${t.blue}26`,
                        color: isHigh ? t.yellow : t.blue,
                      }}
                    >
                      <Upload className="w-3 h-3" />
                      Push {prop.targetBranch}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-[11px]" style={{ color: t.green }}>
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Branch &apos;{activeBranch}&apos; is in sync with origin.</span>
            </div>
          )}

          {/* Staged Files & Unpushed Commits Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div
              className="rounded-lg p-2.5 space-y-1.5"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
            >
              <div className="flex items-center justify-between text-[10.5px]" style={{ color: t.textMuted }}>
                <span>Staged Files ({overview.stagedFiles.length})</span>
                <span className="flex items-center gap-2">
                  {overview.unstagedCount > 0 && (
                    <button
                      type="button"
                      disabled={busy || generating}
                      onClick={() => setStagingState({ sessionId, value: true })}
                      className="underline disabled:opacity-50"
                      style={{ color: t.yellow }}
                      title="Choose files to stage"
                    >
                      Stage ({overview.unstagedCount} unstaged)
                    </button>
                  )}
                  {hasUnstageableFiles && (
                    <button
                      type="button"
                      disabled={busy || generating || Boolean(inProgressOp)}
                      onClick={() => setUnstagePickerState({ sessionId, value: true })}
                      className="underline disabled:opacity-50"
                      style={{ color: t.textSecondary }}
                      title={unstageBlockedReason || 'Choose files to unstage'}
                    >
                      Unstage
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || generating}
                    onClick={onGitStage}
                    className="p-1 rounded-md disabled:opacity-50 niu-hover-surface"
                    style={{ backgroundColor: `${t.purple}1f`, color: t.purple, border: `1px solid ${t.purple}44` }}
                    title="Git Stage: run /git-stage in ADE (security audit, then stage safe files)"
                    aria-label="Git Stage"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                  </button>
                </span>
              </div>
              {overview.stagedFiles.length === 0 ? (
                <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                  No staged files yet.
                </div>
              ) : (
                <div
                  role="list"
                  aria-label="Staged files"
                  className="max-h-28 overflow-y-auto space-y-0.5 text-[10.5px]"
                >
                  {overview.stagedFiles.map((f, idx) => {
                    const key = stagedFileKey(f);
                    const label = stagedFileLabel(f);
                    const isConflict = Boolean(f.conflict);
                    const isUnstaging = unstagingKey === key;
                    return (
                      <div
                        key={key}
                        role="listitem"
                        tabIndex={0}
                        ref={(el) => {
                          if (el) stagedRowRefs.current.set(key, el);
                          else stagedRowRefs.current.delete(key);
                        }}
                        onKeyDown={(e) => onStagedRowKeyDown(e, f, idx)}
                        onContextMenu={(e) => {
                          if (isConflict) return;
                          e.preventDefault();
                          setStagedMenuState({ sessionId, value: { x: e.clientX, y: e.clientY, file: f } });
                        }}
                        className="niu-file-row niu-hover-surface rounded px-1 py-0.5 flex items-center gap-1.5"
                        title={isConflict ? `${label} (merge conflict)` : label}
                      >
                        <span
                          className={`shrink-0 ${isConflict ? 'font-semibold' : ''}`}
                          style={{ color: isConflict ? t.red : t.green }}
                        >
                          {isConflict ? 'U' : f.status}
                        </span>
                        <span className="truncate flex-1 min-w-0" style={{ color: t.textPrimary }}>
                          {label}
                          {isConflict && <span style={{ color: t.red }}> · conflict</span>}
                        </span>
                        {!isConflict && (
                          <button
                            type="button"
                            disabled={busy || generating || Boolean(inProgressOp)}
                            onClick={(e) => {
                              e.stopPropagation();
                              void unstageFile(f);
                            }}
                            className={`p-0.5 rounded shrink-0 niu-hover-surface disabled:opacity-40 ${isUnstaging ? '' : 'niu-file-more'}`}
                            style={{ color: t.textSecondary }}
                            title={unstageBlockedReason || `Unstage ${label}`}
                            aria-label={`Unstage ${label}`}
                          >
                            {isUnstaging ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Minus className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div
              className="rounded-lg p-2.5 space-y-1.5"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
            >
              <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                Unpushed Commits ({overview.unpushedCommits.length})
              </div>
              {overview.unpushedCommits.length === 0 ? (
                <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                  No unpushed commits.
                </div>
              ) : (
                <div className="max-h-28 overflow-y-auto space-y-0.5 text-[10.5px]">
                  {overview.unpushedCommits.map((c) => (
                    <div key={c.hash} className="flex items-center gap-1.5 truncate">
                      <span style={{ color: t.cyan }}>{c.hash}</span>
                      <span className="truncate" style={{ color: t.textPrimary }}>
                        {c.subject}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Commit Composer */}
      <div className="rounded-xl p-4 space-y-3" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: t.textMuted }}>
            <span className="break-all" title={formatTooltip}>
              Commit Message · {commitFormat?.label || 'Conventional Commits'}
            </span>
            {commitFormat && commitFormat.source !== 'default' && (
              <span className="rounded-full px-2 py-0.5 text-[10px]" title={formatTooltip}
                style={{ color: repoOverride ? t.cyan : t.textSecondary, backgroundColor: repoOverride ? `${t.cyan}18` : t.bgMain }}>
                {repoOverride ? '.gitmessage' : commitFormat.domain}
              </span>
            )}
            {commitFormat && (
              <button type="button" className="rounded p-1 niu-hover-surface"
                title={`Edit ${commitFormat.domain} commit format`} aria-expanded={editingFormat}
                aria-label={`Edit ${commitFormat.domain} commit format`} onClick={() => setEditingFormat(open => !open)}>
                <Pencil className="w-3 h-3" />
              </button>
            )}
            {commitFormat?.warning && <span style={{ color: t.yellow }}>{commitFormat.warning}</span>}
            {formatError && (
              <button type="button" style={{ color: t.yellow }} onClick={refreshFormat}>Format unavailable · Retry</button>
            )}
            {generatedBy && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px]"
                style={{ backgroundColor: t.bgMain, color: t.cyan, border: `1px solid ${t.borderSubtle}` }}
              >
                via {generatedBy}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={busy || generating || !overview || nothingStaged}
            onClick={() => void generateCommitMessage()}
            className="px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50 niu-hover-surface"
            style={{ backgroundColor: `${t.cyan}1f`, color: t.cyan, border: `1px solid ${t.cyan}44` }}
            title={nothingStaged ? 'Stage changes first' : 'Generate via git-ops agent'}
          >
            {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {generating ? 'Generating…' : 'Generate with Git Agent'}
          </button>
        </div>

        {editingFormat && commitFormat && (
          <div className="space-y-2">
            {repoOverride && (
              <p className="text-xs" style={{ color: t.cyan }}>
                This repository’s <code>.gitmessage</code> overrides the {commitFormat.domain} domain format.
              </p>
            )}
            <CommitFormatEditors key={sessionId} t={t} domain={commitFormat.domain} onSaved={refreshFormat} />
          </div>
        )}

        {nothingStaged && (
          <div role="status" className="text-[11px] flex items-center gap-1.5" style={{ color: t.yellow }}>
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {overview.unstagedCount > 0
                ? 'Nothing to commit. Stage your changes first.'
                : 'Nothing to commit. The working tree has no changes.'}
            </span>
          </div>
        )}

        <textarea
          rows={6}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          placeholder={commitFormat?.source === 'default' || !commitFormat ? CONVENTIONAL_PLACEHOLDER : 'Enter commit message…'}
          className="w-full rounded-lg px-3 py-2 text-xs outline-none resize-y leading-relaxed"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
        />

        {commitMsg.trim() && (
          <button
            type="button"
            disabled={busy || generating || !overview || nothingStaged}
            onClick={() => void trigger('commit')}
            className="px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
          >
            <GitCommit className="w-3.5 h-3.5" /> Commit
          </button>
        )}
      </div>

      <SubmitMrSection
        key={sessionId}
        sessionId={sessionId}
        isGitLab={isGitLab}
        refreshKey={overview}
        disabled={busy || generating}
        onSubmitted={(line) => {
          appendLog(sessionId, readyLine, [line]);
          void loadStatus(sessionId);
        }}
        onNotify={onNotify}
        t={t}
      />

      <div className="rounded-xl p-3.5 flex flex-col gap-1.5 max-h-80 min-h-0" style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}` }}>
        <div className="text-[10px] uppercase shrink-0" style={{ color: t.textMuted }}>VCS Output</div>
        <div className="min-h-0 overflow-y-auto space-y-1.5">
          {log.map((l, idx) => (
            <pre key={idx} className="whitespace-pre-wrap break-words" style={{ color: l.startsWith('$') ? t.green : t.textSecondary }}>
              {l}
            </pre>
          ))}
        </div>
      </div>

      {staging && overview && (
        <StageFilesModal
          mode="stage"
          files={overview.unstagedFiles || []}
          busy={busy}
          onConfirm={(paths) => void stageFiles(paths)}
          onClose={closeStaging}
          t={t}
        />
      )}

      {unstagePicking && overview && (
        <StageFilesModal
          mode="unstage"
          files={overview.stagedFiles.map((f) => ({
            status: f.conflict ? 'U' : f.status,
            path: stagedFileKey(f),
            label: stagedFileLabel(f),
            ...(f.conflict ? { blocked: 'merge conflict' } : {}),
          }))}
          busy={busy}
          onConfirm={(keys) => void unstagePicked(keys)}
          onClose={closeUnstagePicker}
          t={t}
        />
      )}

      {stagedMenu && (
        <TerminalContextMenu
          x={stagedMenu.x}
          y={stagedMenu.y}
          ariaLabel="Staged file actions"
          onClose={() => setStagedMenuState(null)}
          bgElevated={t.bgElevated}
          border={t.border}
          borderSubtle={t.borderSubtle}
          textPrimary={t.textPrimary}
          textSecondary={t.textSecondary}
          textMuted={t.textMuted}
          accentBlue={t.blue}
          groups={[
            {
              id: 'unstage',
              items: [
                {
                  id: 'unstage-file',
                  label: 'Unstage file',
                  icon: <Minus className="w-3.5 h-3.5" />,
                  shortcut: 'Del',
                  disabled: busy || generating || Boolean(stagedMenu.file.conflict) || Boolean(inProgressOp),
                  onSelect: () => void unstageFile(stagedMenu.file),
                },
              ],
            },
          ]}
        />
      )}

      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)', backdropFilter: 'blur(2px)' }}
          onClick={() => !busy && setPendingConfirmState(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="vcs-confirm-title"
            className="w-full max-w-md rounded-xl p-5 shadow-2xl space-y-4 font-sans"
            style={{
              backgroundColor: t.bgChrome,
              border: `1px solid ${t.border}`,
              color: t.textPrimary,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: pendingConfirm.action === 'push' ? `${t.blue}22` : `${t.purple}22`,
                    color: pendingConfirm.action === 'push' ? t.blue : t.purple,
                    border: `1px solid ${pendingConfirm.action === 'push' ? `${t.blue}44` : `${t.purple}44`}`,
                  }}
                >
                  {pendingConfirm.action === 'push' ? (
                    <Upload className="w-4 h-4" />
                  ) : (
                    <GitMerge className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <h3 id="vcs-confirm-title" className="text-sm font-semibold">
                    {pendingConfirm.action === 'push'
                      ? `Push '${pendingConfirm.effectiveBranch}' to origin?`
                      : `Merge ${isGitLab ? 'MR' : 'PR'} for '${pendingConfirm.effectiveBranch}'?`}
                  </h3>
                  <div className="text-[11px] font-mono mt-0.5" style={{ color: t.textMuted }}>
                    {overview?.remoteUrl || (isGitLab ? 'GitLab remote' : 'GitHub remote')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingConfirmState(null)}
                className="p-1 rounded-md transition-colors hover:bg-black/15 disabled:opacity-40"
                style={{ color: t.textMuted }}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className="rounded-lg px-3 py-2.5 text-xs space-y-1.5"
              style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
            >
              {pendingConfirm.action === 'push' ? (
                <>
                  <p>
                    This will run{' '}
                    <code className="font-mono px-1 py-0.5 rounded" style={{ backgroundColor: t.bgMain, color: t.textPrimary }}>
                      git push -u origin {pendingConfirm.effectiveBranch}
                    </code>
                    .
                  </p>
                  {pendingConfirm.effectiveBranch === overview?.defaultBranch && !overview?.defaultBranchPublished && (
                    <p style={{ color: t.yellow }}>
                      This publishes the initial base branch to origin so worktree branches and PRs have a remote base.
                    </p>
                  )}
                </>
              ) : (
                <p>
                  This will squash-merge the {isGitLab ? 'merge request' : 'pull request'} for{' '}
                  <code className="font-mono px-1 py-0.5 rounded" style={{ backgroundColor: t.bgMain, color: t.textPrimary }}>
                    {pendingConfirm.effectiveBranch}
                  </code>
                  {isGitLab ? '' : ' and delete the remote branch'}. This cannot be undone from here.
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingConfirmState(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors hover:bg-black/10 disabled:opacity-50"
                style={{
                  backgroundColor: t.bgElevated,
                  color: t.textSecondary,
                  border: `1px solid ${t.borderSubtle}`,
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const next = pendingConfirm;
                  setPendingConfirmState(null);
                  void executeAction(next.action, next.targetBranch);
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                style={{
                  backgroundColor: pendingConfirm.action === 'push' ? `${t.blue}28` : `${t.purple}28`,
                  color: pendingConfirm.action === 'push' ? t.blue : t.purple,
                  border: `1px solid ${pendingConfirm.action === 'push' ? `${t.blue}66` : `${t.purple}66`}`,
                }}
              >
                {pendingConfirm.action === 'push' ? (
                  <>
                    <Upload className="w-3.5 h-3.5" /> Push {pendingConfirm.effectiveBranch}
                  </>
                ) : (
                  <>
                    <GitMerge className="w-3.5 h-3.5" /> Squash &amp; Merge
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
