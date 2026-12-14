import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitCommit,
  GitMerge,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
  X,
  ShieldCheck,
} from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { ProjectConfig } from '../types';
import { StageFilesModal, type UnstagedFile } from './StageFilesModal';
import { SubmitMrSection } from './SubmitMrSection';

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

interface VcsOverview {
  remoteUrl: string | null;
  currentBranch: string;
  defaultBranch: string;
  defaultBranchHasCommits: boolean;
  defaultBranchPublished: boolean;
  currentBranchPublished: boolean;
  stagedFiles: Array<{ status: string; path: string }>;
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
  sessionId,
  project,
  branch,
  onNotify,
  onVcsChanged,
  onGitStage,
  t,
}: {
  sessionId: string;
  project?: ProjectConfig;
  branch: string;
  onNotify: (msg: string) => void;
  onVcsChanged?: () => void;
  onGitStage: () => void;
  t: ThemeTokens;
}) {
  const draft = useSyncExternalStore(subscribeDrafts, () => drafts.get(sessionId) || EMPTY_DRAFT);
  const { commitMsg, generatedBy, generating } = draft;
  const setCommitMsg = (value: string) => updateDraft(sessionId, () => ({ commitMsg: value }));
  const setGeneratedBy = (value: string | null) => updateDraft(sessionId, () => ({ generatedBy: value }));
  const [busy, setBusy] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [staging, setStaging] = useState(false);
  const closeStaging = useCallback(() => setStaging(false), []);
  const [overview, setOverview] = useState<VcsOverview | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    action: 'push' | 'merge';
    targetBranch?: string;
    effectiveBranch: string;
  } | null>(null);
  const readyLine = `Ready · ${project?.vcs === 'gitlab' ? 'GitLab (glab)' : 'GitHub (gh)'} · branch ${branch}`;
  const log = draft.log || [readyLine];
  const setLog = (update: (prev: string[]) => string[]) =>
    updateDraft(sessionId, (prev) => ({ log: update(prev.log || [readyLine]) }));

  const isGitLab = project?.vcs === 'gitlab';
  const nothingStaged = overview !== null && overview.stagedFiles.length === 0;

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await hubFetch<VcsOverview>(
        `/api/sessions/${encodeURIComponent(sessionId)}/vcs/status`
      );
      setOverview(res);
    } catch {
      // keep previous overview
    } finally {
      setStatusLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const generateCommitMessage = async () => {
    updateDraft(sessionId, () => ({ generating: true }));
    try {
      const res = await hubFetch<{
        message: string;
        provider: string;
        model: string;
        route: string;
        usedFallback?: boolean;
        fallbackReason?: string;
      }>(`/api/sessions/${encodeURIComponent(sessionId)}/vcs/generate-commit-message`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setCommitMsg(res.message);
      const agentLabel = `${res.provider}/${res.model}${res.usedFallback ? ' (fallback)' : ''}`;
      setGeneratedBy(agentLabel);
      setLog((prev) => [
        ...prev,
        `$ git-ops agent (${agentLabel}) generated Conventional Commit message`,
      ]);
      onNotify(`Commit message generated by ${agentLabel}`);
    } catch (err) {
      const msg = (err as Error).message || 'Failed to generate commit message';
      setLog((prev) => [...prev, `Error: ${msg}`]);
      onNotify(msg);
    } finally {
      updateDraft(sessionId, () => ({ generating: false }));
    }
  };

  const stageFiles = async (paths: string[]) => {
    setBusy(true);
    try {
      await hubFetch(`/api/sessions/${encodeURIComponent(sessionId)}/vcs/stage`, {
        method: 'POST',
        body: JSON.stringify({ paths }),
      });
      setLog((prev) => [...prev, `$ git add (${paths.length} file${paths.length === 1 ? '' : 's'})`, paths.join('\n')]);
      setStaging(false);
      await loadStatus();
      onVcsChanged?.();
    } catch (err) {
      const msg = (err as Error).message;
      setLog((prev) => [...prev, `Error: ${msg}`]);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        setPendingConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, busy]);

  const executeAction = async (action: 'commit' | 'push' | 'merge', targetBranch?: string) => {
    setBusy(true);
    try {
      const res = await hubFetch<{ stdout: string; stderr: string; exitCode: number }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/vcs`,
        {
          method: 'POST',
          body: JSON.stringify({
            action,
            message: commitMsg.trim(),
            branch: targetBranch,
          }),
        }
      );
      setLog((prev) => [
        ...prev,
        `$ vcs ${action}${targetBranch ? ` ${targetBranch}` : ''} [exit ${res.exitCode}]`,
        ...(res.stdout ? [res.stdout.trim()] : []),
        ...(res.stderr ? [res.stderr.trim()] : []),
      ]);
      if (action === 'commit' && res.exitCode === 0) {
        setCommitMsg('');
        setGeneratedBy(null);
      }
      onNotify(`VCS ${action}${targetBranch ? ` (${targetBranch})` : ''}: exit ${res.exitCode}`);
      await loadStatus();
      onVcsChanged?.();
    } catch (err) {
      setLog((prev) => [...prev, `Error: ${(err as Error).message}`]);
    } finally {
      setBusy(false);
    }
  };

  const trigger = async (action: 'commit' | 'push' | 'merge', targetBranch?: string) => {
    const effectiveBranch = targetBranch || overview?.currentBranch || branch;
    if (action === 'commit') {
      if (!commitMsg.trim()) {
        onNotify('Enter or generate a commit message first');
        return;
      }
      await executeAction('commit', targetBranch);
      return;
    }
    setPendingConfirm({ action, targetBranch, effectiveBranch });
  };

  const activeBranch = overview?.currentBranch || branch;

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4 font-mono text-xs" style={{ backgroundColor: t.bgMain }}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4" style={{ color: isGitLab ? t.yellow : t.blue }} />
          <span className="font-semibold text-sm" style={{ color: t.textPrimary }}>
            {isGitLab ? 'GitLab Plugin (glab · WORK)' : 'GitHub Plugin (gh · PERSONAL)'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="px-2 py-0.5 rounded text-[11px]"
            style={{ backgroundColor: t.bgChrome, color: t.cyan, border: `1px solid ${t.border}` }}
          >
            branch: {activeBranch}
          </span>
          <button
            type="button"
            disabled={statusLoading}
            onClick={() => void loadStatus()}
            className="p-1.5 rounded-md niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
            title="Refresh git status & push proposals"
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
                      onClick={() => setStaging(true)}
                      className="underline disabled:opacity-50"
                      style={{ color: t.yellow }}
                      title="Choose files to stage"
                    >
                      {overview.unstagedCount} unstaged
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
                <div className="max-h-28 overflow-y-auto space-y-0.5 text-[10.5px]">
                  {overview.stagedFiles.map((f) => (
                    <div key={`${f.status}:${f.path}`} className="flex items-center gap-1.5 truncate">
                      <span style={{ color: t.green }}>{f.status}</span>
                      <span className="truncate" style={{ color: t.textPrimary }}>
                        {f.path}
                      </span>
                    </div>
                  ))}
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
          <div className="flex items-center gap-2 text-[11px]" style={{ color: t.textMuted }}>
            <span>Commit Message · Conventional Commits</span>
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
          placeholder={CONVENTIONAL_PLACEHOLDER}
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
          setLog((prev) => [...prev, line]);
          void loadStatus();
        }}
        onNotify={onNotify}
        t={t}
      />

      <div className="rounded-xl p-3.5 space-y-1.5" style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}` }}>
        <div className="text-[10px] uppercase" style={{ color: t.textMuted }}>VCS Output</div>
        {log.map((l, idx) => (
          <pre key={idx} className="whitespace-pre-wrap" style={{ color: l.startsWith('$') ? t.green : t.textSecondary }}>
            {l}
          </pre>
        ))}
      </div>

      {staging && overview && (
        <StageFilesModal
          files={overview.unstagedFiles || []}
          busy={busy}
          onStage={(paths) => void stageFiles(paths)}
          onClose={closeStaging}
          t={t}
        />
      )}

      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)', backdropFilter: 'blur(2px)' }}
          onClick={() => !busy && setPendingConfirm(null)}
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
                onClick={() => setPendingConfirm(null)}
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
                onClick={() => setPendingConfirm(null)}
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
                  setPendingConfirm(null);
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
