import { createContext, useCallback, useContext, useEffect, useReducer, useRef, useState } from 'react';
import { errorMessage } from '../api';
import type { DomainName } from '../types';
import { fetchWikiJobs, subscribeWikiJobs, type WikiJobNotice } from './vaultApi';

const emptyJobs: WikiJobNotice[] = [];

interface WikiJobsSnapshot {
  scope: string;
  jobs: WikiJobNotice[];
  loadError: string;
}

interface WikiJobsSource extends WikiJobsSnapshot {
  refresh: () => Promise<void> | undefined;
}

export const WikiJobsContext = createContext<WikiJobsSource | null>(null);

export function useWikiJobs(domain: DomainName, projectId?: string, sessionId?: string): WikiJobsSource {
  const source = useContext(WikiJobsContext);
  const scope = JSON.stringify([domain, projectId, sessionId]);
  const shared = source?.scope === scope ? source : null;
  const usesSharedSource = shared !== null;
  const [snapshot, setSnapshot] = useState<WikiJobsSnapshot>();
  const refreshRef = useRef<{ scope: string; load: () => Promise<void> }>();
  const refresh = useCallback(() => {
    const current = refreshRef.current;
    if (current?.scope === scope) return current.load();
  }, [scope]);

  useEffect(() => {
    if (!projectId || usesSharedSource) return;
    let request: AbortController | undefined;
    let latest: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      clearTimeout(timer);
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const result: Promise<void> = fetchWikiJobs(domain, projectId, sessionId, controller.signal).then(jobs => {
        if (!controller.signal.aborted) setSnapshot({ scope, jobs, loadError: '' });
      }).catch(err => {
        if (!controller.signal.aborted) {
          setSnapshot(prev => ({
            scope,
            jobs: prev?.scope === scope ? prev.jobs : emptyJobs,
            loadError: errorMessage(err),
          }));
        }
      }).then(() => {
        // An event can replace the refresh the header is waiting for after queueing.
        if (controller.signal.aborted && latest !== result) return latest;
      });
      latest = result;
      return result;
    };
    refreshRef.current = { scope, load };
    const unsubscribe = subscribeWikiJobs(() => {
      clearTimeout(timer);
      timer = setTimeout(load, 150);
    });
    void load();
    return () => {
      refreshRef.current = undefined;
      latest = undefined;
      unsubscribe();
      clearTimeout(timer);
      request?.abort();
    };
  }, [domain, projectId, scope, sessionId, usesSharedSource]);

  if (shared) return shared;
  return { ...(snapshot?.scope === scope ? snapshot : { scope, jobs: emptyJobs, loadError: '' }), refresh };
}

export function useWikiUpdateActive(jobs: readonly WikiJobNotice[]): boolean {
  const [, checkDeadline] = useReducer((revision: number) => revision + 1, 0);
  const nextDue = jobs.reduce((due, job) => job.state === 'queued' && !job.blocked ? Math.min(due, job.availableAt) : due, Infinity);
  const active = jobs.some(job => job.state === 'running') || nextDue <= Date.now();

  useEffect(() => {
    if (active || nextDue === Infinity) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitUntilDue = () => {
      const remaining = nextDue - Date.now();
      if (remaining <= 0) checkDeadline();
      else timer = setTimeout(waitUntilDue, remaining);
    };
    waitUntilDue();
    return () => clearTimeout(timer);
  }, [active, nextDue]);

  return active;
}
