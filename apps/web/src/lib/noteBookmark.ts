import { useSyncExternalStore } from 'react';

import type { DomainName } from '../types';

/**
 * One bookmarked note or proposal (Ctrl+Space, ?), remembered in this browser. It is shared by every
 * domain, since every session can see notes of every domain.
 */
const KEY = 'niu:bookmarkedNote';
/** Before the bookmark was shared there was one per domain; the first one found carries over. */
const LEGACY_DOMAINS: DomainName[] = ['PERSONAL', 'WORK', 'EXTRAS'];
const listeners = new Set<() => void>();

export function getBookmarkedNote(preferred?: DomainName): string | null {
  const shared = localStorage.getItem(KEY);
  if (shared) return shared;
  const order = preferred ? [preferred, ...LEGACY_DOMAINS.filter((d) => d !== preferred)] : LEGACY_DOMAINS;
  for (const domain of order) {
    const legacy = localStorage.getItem(`${KEY}:${domain}`);
    if (legacy) return legacy;
  }
  return null;
}

export function setBookmarkedNote(id: string | null): void {
  for (const domain of LEGACY_DOMAINS) localStorage.removeItem(`${KEY}:${domain}`);
  if (id) localStorage.setItem(KEY, id);
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useBookmarkedNote(preferred?: DomainName): string | null {
  return useSyncExternalStore(subscribe, () => getBookmarkedNote(preferred));
}
