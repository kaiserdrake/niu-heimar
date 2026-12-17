import { useEffect, useState } from 'react';
import type { DomainName } from '../types';
import { subscribeNoteEvents } from './noteWindows';
import { fetchNoteGraph, type NoteGraphEntry } from './vaultApi';

export function useGraphEntries(active: boolean, domain: DomainName, sessionId: string, domainsKey: string) {
  const key = JSON.stringify([domain, sessionId, domainsKey]);
  const [result, setResult] = useState<{
    key: string;
    entries: Map<DomainName, NoteGraphEntry[]>;
    failed: DomainName[];
  }>();
  useEffect(() => {
    if (!active) return;
    const domains = domainsKey.split(',') as DomainName[];
    let request: AbortController | undefined;
    let timer: number | undefined;
    const reload = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void Promise.allSettled(domains.map(source =>
        fetchNoteGraph(source, source === domain || domain === 'WORK' ? sessionId || undefined : undefined, current.signal)
      )).then(results => {
        if (current.signal.aborted) return;
        const entries = new Map<DomainName, NoteGraphEntry[]>();
        const failed: DomainName[] = [];
        results.forEach((item, i) => {
          if (item.status === 'fulfilled') entries.set(domains[i], item.value);
          else failed.push(domains[i]);
        });
        setResult({ key, entries, failed });
      });
    };
    reload();
    const unsubscribe = subscribeNoteEvents(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 1000);
    });
    return () => {
      window.clearTimeout(timer);
      request?.abort();
      unsubscribe();
    };
  }, [active, domain, sessionId, domainsKey, key]);
  return result?.key === key ? result : undefined;
}
