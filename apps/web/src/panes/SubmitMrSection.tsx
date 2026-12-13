import { useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, GitPullRequest, Loader2 } from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import type { ThemeTokens } from '../theme';

interface MergeRequestStatus {
  branch: string;
  base: string;
  ahead: number;
  behind: number;
  conflicts: boolean | null;
  uncommitted: number;
  existing: { url: string } | null;
  blocker: string | null;
  title: string;
  body: string;
}

/** Offers a PR/MR when the session's worktree branch has work to merge into main/master. */
export function SubmitMrSection({
  sessionId,
  isGitLab,
  refreshKey,
  disabled,
  onSubmitted,
  onNotify,
  t,
}: {
  sessionId: string;
  isGitLab: boolean;
  /** Changes whenever the repository state was reloaded. */
  refreshKey: unknown;
  disabled: boolean;
  onSubmitted: (logLine: string) => void;
  onNotify: (msg: string) => void;
  t: ThemeTokens;
}) {
  const [status, setStatus] = useState<MergeRequestStatus | null>(null);
  // null means "not edited": keep following the commits.
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `/api/sessions/${encodeURIComponent(sessionId)}/vcs/merge-request`;
  const kind = isGitLab ? 'MR' : 'PR';

  useEffect(() => {
    let stale = false;
    setConfirming(false);
    hubFetch<{ status: MergeRequestStatus | null }>(url)
      .then((res) => !stale && setStatus(res.status))
      .catch(() => !stale && setStatus(null));
    return () => {
      stale = true;
    };
  }, [url, refreshKey]);

  if (!status) return null;

  const submit = async () => {
    setBusy(true);
    try {
      const res = await hubFetch<{ url: string | null; output: string }>(url, {
        method: 'POST',
        body: JSON.stringify({ title: title ?? status.title, body: body ?? status.body }),
      });
      onSubmitted(`$ submit ${kind} ${status.branch} → ${status.base}\n${res.url || res.output}`);
      onNotify(`${kind} submitted`);
      if (res.url) setStatus({ ...status, existing: { url: res.url } });
    } catch (err) {
      const msg = errorMessage(err);
      onSubmitted(`Error: ${msg}`);
      onNotify(msg);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const inputStyle = { backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary };
  const buttonStyle = { backgroundColor: `${t.purple}24`, color: t.purple, border: `1px solid ${t.purple}55` };
  const warnings = [
    status.conflicts && `Conflicts with '${status.base}'. The ${kind} can be opened, but not merged until resolved.`,
    status.uncommitted > 0 && `${status.uncommitted} uncommitted change(s) will not be included.`,
  ].filter(Boolean);

  return (
    <div className="rounded-xl p-4 space-y-3" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <span className="font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
          Submit {kind}
        </span>
        <span style={{ color: t.textSecondary }}>
          {status.branch} → {status.base} · {status.ahead} ahead
          {status.behind > 0 ? ` · ${status.behind} behind` : ''}
          {status.conflicts === false && <span style={{ color: t.green }}> · no conflicts</span>}
        </span>
      </div>

      {warnings.map((w) => (
        <div key={String(w)} className="flex items-center gap-1.5 text-[11px]" style={{ color: t.yellow }}>
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{w}</span>
        </div>
      ))}

      {status.existing ? (
        <a
          href={status.existing.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-[11.5px] underline break-all"
          style={{ color: t.blue }}
        >
          <ExternalLink className="w-3.5 h-3.5 shrink-0" /> Open {kind}: {status.existing.url}
        </a>
      ) : status.blocker ? (
        <div className="text-[11px]" style={{ color: t.textSecondary }}>
          {status.blocker}
        </div>
      ) : (
        <>
          <input
            aria-label={`${kind} title`}
            value={title ?? status.title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg px-3 py-2 text-xs outline-none"
            style={inputStyle}
          />
          <textarea
            aria-label={`${kind} description`}
            rows={4}
            value={body ?? status.body}
            onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-lg px-3 py-2 text-xs outline-none resize-y leading-relaxed"
            style={inputStyle}
          />
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={disabled || busy || !(title ?? status.title).trim()}
              onClick={() => (confirming ? void submit() : setConfirming(true))}
              className="px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50"
              style={buttonStyle}
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitPullRequest className="w-3.5 h-3.5" />}
              {busy ? 'Submitting…' : confirming ? `Confirm: push branch & open ${kind}` : `Submit ${kind}`}
            </button>
            {confirming && !busy && (
              <button type="button" onClick={() => setConfirming(false)} style={{ color: t.textSecondary }}>
                Cancel
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
