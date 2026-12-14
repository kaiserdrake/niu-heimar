import { useSyncExternalStore } from 'react';

import type { DomainName } from '../types';

/** One bookmarked note or proposal per domain (Ctrl+Space, ?), remembered in this browser. */
const storageKey = (domain: DomainName) => `niu:bookmarkedNote:${domain}`;
const listeners = new Set<() => void>();

export function getBookmarkedNote(domain: DomainName): string | null {
  return localStorage.getItem(storageKey(domain));
}

export function setBookmarkedNote(domain: DomainName, id: string | null): void {
  if (id) localStorage.setItem(storageKey(domain), id);
  else localStorage.removeItem(storageKey(domain));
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

export function useBookmarkedNote(domain: DomainName): string | null {
  return useSyncExternalStore(subscribe, () => getBookmarkedNote(domain));
}
