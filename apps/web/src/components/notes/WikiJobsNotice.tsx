import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { errorMessage } from '../../api';
import { useWikiJobs } from '../../lib/useWikiJobs';
import { changeWikiJob, type WikiJobNotice } from '../../lib/vaultApi';
import type { ThemeTokens } from '../../theme';
import type { DomainName } from '../../types';

const labels: Record<WikiJobNotice['state'], string> = {
  queued: 'Wiki update waiting',
  running: 'Updating wiki',
  paused: 'Wiki update paused',
  succeeded: 'Wiki updated from partial context',
  failed: 'Wiki update failed',
  skipped: 'Wiki update skipped',
};

type NoticeVersion = Pick<WikiJobNotice, 'state' | 'reason'>;

const sameNotice = (closed: NoticeVersion | undefined, job: WikiJobNotice) =>
  closed !== undefined && closed.state === job.state && closed.reason === job.reason;

const cardClass = 'pointer-events-auto flex shrink-0 items-start gap-2.5 rounded-xl px-3.5 py-2.5 font-mono text-xs shadow-2xl motion-safe:animate-[niu-wiki-notice-in_180ms_ease-out]';

function WikiJobCard({ job, label, actions, onClose, t }: {
  job: WikiJobNotice;
  label: string;
  actions: ReactNode;
  onClose: (id: string, notice: NoticeVersion) => void;
  t: ThemeTokens;
}) {
  const { id, state, reason } = job;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const failed = state === 'failed';
  const paused = state === 'paused';

  useEffect(() => {
    if (state === 'failed' || state === 'paused' || hovered || focused) return;
    const timer = setTimeout(() => onClose(id, { state, reason }), 3000);
    return () => clearTimeout(timer);
  }, [id, state, reason, hovered, focused, onClose]);

  const warning = paused || state === 'skipped';
  const succeeded = state === 'succeeded';
  const accent = failed ? t.red : warning ? t.yellow : succeeded ? t.green : t.cyan;
  const Icon = failed || warning ? AlertCircle : succeeded ? CheckCircle2 : Info;
  return (
    <div className={cardClass}
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${accent}88`, color: t.textPrimary }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}>
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" style={{ color: accent }} />
      <div className="min-w-0 flex-1">
        <div role={failed ? 'alert' : 'status'} aria-live={failed ? 'assertive' : 'polite'} className="break-words leading-relaxed">
          <div className="font-semibold">{label}</div>
          {reason && <div style={{ color: t.textSecondary }}>{reason}</div>}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 empty:hidden">{actions}</div>
      </div>
      <button type="button" aria-label={`Close notice: ${label}`}
        className="niu-hover-surface shrink-0 rounded p-0.5"
        style={{ color: t.textMuted }}
        onClick={() => onClose(id, { state, reason })}>
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function WikiJobsNotice({ domain, projectId, sessionId, stacked = false, t }: {
  domain: DomainName;
  projectId: string;
  sessionId?: string;
  stacked?: boolean;
  t: ThemeTokens;
}) {
  const { jobs, loadError } = useWikiJobs(domain, projectId, sessionId);
  const [closedJobs, setClosedJobs] = useState(() => new Map<string, NoticeVersion>());
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState<string>();
  const close = useCallback((id: string, notice: NoticeVersion) => {
    setClosedJobs(closed => new Map(closed).set(id, notice));
  }, []);

  useEffect(() => {
    setClosedJobs(closed => closed.size
      ? new Map(jobs.filter(job => sameNotice(closed.get(job.id), job)).map(job => [job.id, job] as const))
      : closed);
  }, [jobs]);

  const change = async (job: WikiJobNotice, action: 'retry' | 'dismiss') => {
    setBusy(job.id);
    setActionError('');
    try {
      await changeWikiJob(domain, job.id, action, sessionId);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(undefined);
    }
  };

  const error = actionError || loadError;
  const lastSucceeded = jobs.find(job => job.state === 'succeeded');
  const notices = jobs.filter(job => job.state !== 'succeeded' || (job === lastSucceeded && (job.partial || job.reason)));
  const visibleJobs = stacked ? notices.filter(job => !sameNotice(closedJobs.get(job.id), job)) : notices;
  if (!visibleJobs.length && !error) return null;
  const shownJobs = stacked ? visibleJobs.slice(0, 3) : visibleJobs;
  const remaining = visibleJobs.length - shownJobs.length;

  return (
    <div
      role={stacked ? 'group' : undefined}
      aria-label={stacked ? 'Wiki updates' : undefined}
      className={stacked
        ? 'pointer-events-none absolute bottom-2 right-2 z-20 flex max-h-[calc(100%-3rem)] w-[min(24rem,calc(100%-1rem))] flex-col-reverse gap-2 overflow-y-auto p-2'
        : 'space-y-1 text-xs'}
      style={{ color: t.textSecondary }}
    >
      {!stacked && error && <p role="alert" style={{ color: t.red }}>{error}</p>}
      {shownJobs.map(job => {
        const failed = job.state === 'failed';
        const role = failed ? 'alert' : 'status';
        const live = failed ? 'assertive' : 'polite';
        const label = job.state === 'succeeded' && !job.partial ? 'Wiki updated' :
          labels[job.state] + (job.partial && job.state !== 'succeeded' ? ' (partial context)' : '');
        const actions = (
          <>
            {(failed || job.state === 'paused') && (
              <button type="button" className="underline disabled:opacity-50" disabled={Boolean(busy)}
                onClick={() => void change(job, 'retry')}>Retry</button>
            )}
            {job.state !== 'running' && job.state !== 'succeeded' && (
              <button type="button" className="underline disabled:opacity-50" disabled={Boolean(busy)}
                onClick={() => void change(job, 'dismiss')}>Dismiss</button>
            )}
          </>
        );

        if (!stacked) {
          return (
            <div key={job.id} role={role} aria-live={live}
              className="flex flex-wrap items-center gap-x-2 rounded px-2 py-1"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}>
              <span>{label}{job.reason && ` — ${job.reason}`}</span>
              {actions}
            </div>
          );
        }

        return <WikiJobCard key={job.id} job={job} label={label} actions={actions} onClose={close} t={t} />;
      })}
      {remaining > 0 && (
        <div role="status" aria-live="polite" className="shrink-0 pr-1 text-right font-mono text-xs">
          +{remaining} more
        </div>
      )}
      {stacked && error && (
        <div role="alert" className={cardClass}
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.red}88`, color: t.red }}>
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
    </div>
  );
}
