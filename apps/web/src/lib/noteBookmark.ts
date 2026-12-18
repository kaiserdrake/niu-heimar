import { useSyncExternalStore } from 'react';

import type { DomainName } from '../types';

const KEY = 'niu:bookmarkedNotes';
const PRIMARY_KEY = 'niu:primaryBookmarkedNote';
const LEGACY_KEY = 'niu:bookmarkedNote';
const LEGACY_DOMAINS: DomainName[] = ['PERSONAL', 'WORK', 'EXTRAS'];
const listeners = new Set<() => void>();

// React requires the same snapshot reference until the serialized list changes.
let cachedRaw = '[]';
let cachedIds: string[] = [];

function snapshot(raw: string): string[] {
  if (raw !== cachedRaw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      cachedIds = Array.isArray(parsed)
        ? [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))]
        : [];
    } catch {
      cachedIds = [];
    }
    cachedRaw = raw;
  }
  return cachedIds;
}

export function getBookmarkedNotes(preferred?: DomainName): string[] {
  const ids = snapshot(localStorage.getItem(KEY) ?? '[]');
  const domains = preferred ? [preferred, ...LEGACY_DOMAINS.filter(d => d !== preferred)] : LEGACY_DOMAINS;
  const keys = [LEGACY_KEY, ...domains.map(d => `${LEGACY_KEY}:${d}`)];
  const legacy = keys.map(key => localStorage.getItem(key)).filter((id): id is string => !!id);
  if (!legacy.length) return ids;

  const raw = JSON.stringify([...new Set([...ids, ...legacy])]);
  localStorage.setItem(KEY, raw);
  for (const key of keys) localStorage.removeItem(key);
  return snapshot(raw);
}

export function getPrimaryBookmarkedNote(preferred?: DomainName): string | null {
  const ids = getBookmarkedNotes(preferred);
  const primary = localStorage.getItem(PRIMARY_KEY);
  return primary && ids.includes(primary) ? primary : ids[0] ?? null;
}

export function setPrimaryBookmarkedNote(id: string): void {
  const ids = getBookmarkedNotes();
  saveBookmarks(ids.includes(id) ? ids : [id, ...ids], id);
}

export function getBookmarkedNote(preferred?: DomainName): string | null {
  return getPrimaryBookmarkedNote(preferred);
}

export function isNoteBookmarked(id: string): boolean {
  return getBookmarkedNotes().includes(id);
}

function saveBookmarks(ids: string[], primary = getPrimaryBookmarkedNote()): void {
  const next = primary && ids.includes(primary) ? primary : ids[0];
  if (next) localStorage.setItem(PRIMARY_KEY, next);
  else localStorage.removeItem(PRIMARY_KEY);
  localStorage.setItem(KEY, JSON.stringify(ids));
  listeners.forEach(listener => listener());
}

export function toggleBookmarkedNote(id: string): boolean {
  const ids = getBookmarkedNotes();
  const add = !ids.includes(id);
  saveBookmarks(add ? [id, ...ids] : ids.filter(item => item !== id));
  return add;
}

export function removeBookmarkedNote(id: string): void {
  const ids = getBookmarkedNotes();
  if (ids.includes(id)) saveBookmarks(ids.filter(item => item !== id));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useBookmarkedNotes(preferred?: DomainName): string[] {
  return useSyncExternalStore(subscribe, () => getBookmarkedNotes(preferred));
}

export function usePrimaryBookmarkedNote(preferred?: DomainName): string | null {
  return useSyncExternalStore(subscribe, () => getPrimaryBookmarkedNote(preferred));
}

export function useBookmarkedNote(preferred?: DomainName): string | null {
  return usePrimaryBookmarkedNote(preferred);
}
