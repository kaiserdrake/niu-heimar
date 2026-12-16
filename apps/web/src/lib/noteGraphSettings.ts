import { useState } from 'react';
import type { DomainName } from '../types';

export const graphToggles = [
  ['showTags', 'Show tags'],
  ['showOrphans', 'Show orphans'],
  ['showMissing', 'Show missing notes'],
  ['showArchived', 'Show archived'],
  ['arrows', 'Arrows'],
] as const;

type GraphToggle = typeof graphToggles[number][0];

export const wikiPageOptions = [
  ['all', 'All'],
  ['project', 'Project only'],
  ['hidden', 'Hidden'],
] as const;

export type GraphSettings = Record<GraphToggle, boolean> & {
  wikiPages: typeof wikiPageOptions[number][0];
  tags: string[];
  find: string;
};

export const defaultGraphSettings: GraphSettings = {
  showTags: false,
  wikiPages: 'all',
  showOrphans: true,
  showMissing: false,
  showArchived: false,
  arrows: false,
  tags: [],
  find: '',
};

const keyFor = (domain: DomainName) => `niu:notes:graph:v1:${domain}`;
// WORK tag names and typed title queries stay in memory.
const storedTags = (tags: unknown, domain: DomainName): string[] =>
  domain !== 'WORK' && Array.isArray(tags)
    ? [...new Set(tags.filter((tag): tag is string => typeof tag === 'string' && tag.startsWith('tag:OTHER:')))]
    : [];

function loadSettings(domain: DomainName): GraphSettings {
  const settings = { ...defaultGraphSettings };
  try {
    const raw = JSON.parse(localStorage.getItem(keyFor(domain)) ?? '{}');
    for (const [key] of graphToggles) {
      if (typeof raw?.[key] === 'boolean') settings[key] = raw[key];
    }
    const wikiPages = wikiPageOptions.find(([value]) => value === raw?.wikiPages)?.[0];
    settings.wikiPages = wikiPages ?? (raw?.showProjectPages === false ? 'hidden' : 'all');
    settings.tags = storedTags(raw?.tags, domain);
  } catch { /* Storage may be denied or malformed. */ }
  return settings;
}

export function useGraphSettings(domain: DomainName) {
  const [state, setState] = useState(() => ({ domain, settings: loadSettings(domain) }));
  const current = state.domain === domain ? state : { domain, settings: loadSettings(domain) };
  if (current !== state) setState(current);

  const changeSettings = (settings: GraphSettings) => {
    setState({ domain, settings });
    if (settings.find !== current.settings.find) return;
    try {
      const toggles = Object.fromEntries(graphToggles.map(([key]) => [key, settings[key]]));
      localStorage.setItem(keyFor(domain), JSON.stringify({
        ...toggles, wikiPages: settings.wikiPages, tags: storedTags(settings.tags, domain),
      }));
    } catch { /* Storage may be denied. */ }
  };
  return [current.settings, changeSettings] as const;
}
