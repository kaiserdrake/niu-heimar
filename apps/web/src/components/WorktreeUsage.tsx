import { useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { compareWorktrees } from '../lib/worktreeOrder';
import { hubFetch, HubHttpError } from '../api';
import type { WorkspaceMachine } from '../types';
import type { ThemeTokens } from '../theme';
import { LiveText } from '../lib/liveText';

interface Report {
  totalBytes: number;
  projects: {
    id: string;
    name: string;
    domain: string;
    error: string | null;
    worktrees: {
      sessionId: string | null;
      directorySession?: boolean;
      title: string | null;
      status: string;
      archivedAt: string | null;
      createdAt: string | null;
      branch: string | null;
      path: string;
      exists: boolean;
      sizeBytes: number | null;
    }[];
  }[];
}

type Worktree = Report['projects'][number]['worktrees'][number];

function archiveDate(timestamp: string) {
  const date = new Date(timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T') + 'Z');
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  const age = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago`
    : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
  return `${date.toLocaleDateString()} (${age})`;
}

function formatSize(bytes: number | null) {
  if (bytes === null) return 'Unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[index]}`;
}

export function WorktreeUsage({ t, machines = [] }: { t: ThemeTokens; machines?: WorkspaceMachine[] }) {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [pending, setPending] = useState<Worktree>();
  const [skipSummary, setSkipSummary] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [warning, setWarning] = useState('');

  async function check(target?: Worktree) {
    if (busy) return;
    setWarning('');
    setBusy(true);
    setError('');
    setSummaryError('');
    try {
      if (target?.sessionId) {
        const result = await hubFetch<{ worktreeError?: string }>(
          `/api/sessions/${encodeURIComponent(target.sessionId)}?removeWorktree=true`,
          { method: 'DELETE', body: JSON.stringify({ skipWikiSummary: skipSummary }) },
        );
        if (result.worktreeError) {
          setWarning(`Session deleted, but the folder ${target.path} may remain. ${result.worktreeError}`);
        }
      }
      setPending(undefined);
      setReport(undefined);
      setReport(await hubFetch<Report>('/api/worktrees/usage'));
    } catch (err) {
      if (err instanceof HubHttpError && err.code === 'WIKI_SNAPSHOT_FAILED') setSummaryError(err.message);
      else {
        setPending(undefined);
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  const errors = report?.projects.filter(p => p.error) ?? [];
  const owners = new Map(machines.flatMap(machine => machine.domains.flatMap(domain =>
    domain.projects.map(project => [project.id, machine] as const))));
  const rows = report?.projects.flatMap(project => project.worktrees.map(row => {
    const machine = owners.get(project.id);
    return { ...row, project, machine, reference: JSON.stringify([machine?.id, row.path]) };
  }))
    .sort(compareWorktrees) ?? [];
  const references = new Map<string, number>();
  for (const row of rows) {
    if (row.sessionId) references.set(row.reference, (references.get(row.reference) ?? 0) + 1);
  }

  return (
    <section className="space-y-4 text-sm" aria-busy={busy}>
      <h2 className="text-[15px] font-semibold">Worktrees</h2>
      <p style={{ color: t.textSecondary }}>
        Archived sessions keep their folders. Check all projects for session worktrees and orphaned folders.
      </p>
      <button type="button" disabled={busy} onClick={() => check()}
        className="rounded-lg px-3 py-2 font-medium disabled:opacity-60"
        style={{ backgroundColor: t.blue, color: t.bgMain }}>
        {busy ? 'Checking disk usage…' : 'Check disk usage'}
      </button>
      {pending && (
        <ConfirmDialog t={t} title="Delete session and worktree?" onClose={() => { if (!busy) setPending(undefined); }}
          actions={[
            { label: 'Cancel', onClick: () => { if (!busy) setPending(undefined); } },
            { label: busy ? 'Deleting…' : 'Delete both', color: t.red, onClick: () => void check(pending) },
          ]}>
          <p className="break-all">{pending.title || pending.sessionId}</p>
          <p className="break-all">{pending.path}</p>
          <p>Uncommitted files will be lost. The wt/ branch will be force-deleted even if unmerged.</p>
          {pending.status === 'active' && <p>Running agents for this session will be stopped.</p>}
          <p>Any new activity will be summarized in the project wiki.</p>
          {summaryError && <p role="alert" style={{ color: t.red }}>{summaryError}</p>}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={skipSummary} disabled={busy}
              onChange={event => setSkipSummary(event.target.checked)} />
            Delete without a wiki summary
          </label>
        </ConfirmDialog>
      )}
      {warning && <p role="alert" className="break-all" style={{ color: t.yellow }}>{warning}</p>}
      {error && <p role="alert" style={{ color: t.red }}>{error}</p>}
      {report && (
        <div aria-live="polite" className="space-y-3">
          <div className="flex justify-between font-semibold">
            <span>{errors.length ? 'Partial total' : 'Total disk usage'}</span>
            <span>{formatSize(report.totalBytes)}</span>
          </div>
          {errors.map(p => (
            <p key={p.id} className="break-words text-xs" style={{ color: t.yellow }}>
              {p.domain} / {p.name} — {p.error}
            </p>
          ))}
          {!rows.length && !errors.length && <p>No worktrees found.</p>}
          {rows.map(row => (
            <div key={JSON.stringify([row.project.id, row.path, row.sessionId])}
              className="flex gap-3 border-t pt-3" style={{ borderColor: t.borderSubtle }}>
              <div className="min-w-0 flex-1 break-words">
                <div className="font-medium">{row.title || row.sessionId || row.path.split('/').pop()}</div>
                <div className="text-xs mt-1" style={{ color: t.textSecondary }}>
                  {[row.machine?.name, row.project.domain, row.directorySession ? 'No workspace' : row.project.name, row.sessionId, row.branch].filter(Boolean).join(' · ')}
                </div>
                {row.archivedAt && (
                  <div className="text-xs mt-1" style={{ color: t.textSecondary }}>
                    Archived <LiveText read={() => archiveDate(row.archivedAt!)} />
                  </div>
                )}
                <div className="text-xs font-mono break-all mt-1" style={{ color: t.textMuted }}>{row.path}</div>
              </div>
              <div className="text-right tabular-nums">
                {formatSize(row.sizeBytes)}
                <div className="text-xs mt-1" style={{ color: row.exists ? t.textSecondary : t.yellow }}>
                  {row.status}{!row.exists && ' · folder missing'}
                </div>
                {row.sessionId && !row.directorySession && references.get(row.reference) === 1 && (
                  <button type="button" disabled={busy} onClick={() => {
                    setSkipSummary(false);
                    setSummaryError('');
                    setPending(row);
                  }}
                    aria-label={`Delete session and worktree for ${row.title || row.sessionId}`}
                    className="mt-2 rounded-lg px-2 py-1 text-xs disabled:opacity-60"
                    style={{ color: t.red, backgroundColor: t.bgElevated }}>
                    Delete…
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
