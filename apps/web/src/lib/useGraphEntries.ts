import { useEffect, useRef, useState } from 'react';
import type { DomainName } from '../types';
import { subscribeNoteEvents } from './noteWindows';
import { fetchNoteGraph, type NoteGraphEntry } from './vaultApi';

export function useGraphEntries(enabled: boolean, domain: DomainName, sessionId: string, domainsKey: string) {
  const key = JSON.stringify([domain, sessionId, domainsKey]);
  const [result, setResult] = useState<{
    key: string;
    entries: Map<DomainName, NoteGraphEntry[]>;
    failed: DomainName[];
  }>();
  // Keep listening while hidden so edits invalidate the cache without starting requests.
  const freshKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    const domains = domainsKey.split(',') as DomainName[];
    let request: AbortController | undefined;
    let timer: number | undefined;
    const reload = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void Promise.allSettled(domains.map(source =>
        fetchNoteGraph(source, source === domain ? sessionId || undefined : undefined, current.signal)
      )).then(results => {
        if (current.signal.aborted) return;
        const entries = new Map<DomainName, NoteGraphEntry[]>();
        const failed: DomainName[] = [];
        results.forEach((item, i) => {
          if (item.status === 'fulfilled') entries.set(domains[i], item.value);
          else failed.push(domains[i]);
        });
        freshKey.current = failed.length ? undefined : key;
        setResult({ key, entries, failed });
      });
    };
    if (enabled && freshKey.current !== key) reload();
    const unsubscribe = subscribeNoteEvents(() => {
      freshKey.current = undefined;
      if (!enabled) return;
      request?.abort();
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 1000);
    });
    return () => {
      window.clearTimeout(timer);
      request?.abort();
      unsubscribe();
    };
  }, [enabled, domain, sessionId, domainsKey, key]);
  return result?.key === key ? result : undefined;
}
