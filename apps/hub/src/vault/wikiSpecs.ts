import { redactSecrets } from '../guard.js';
import { isWikiSpec, type WikiSpecPath } from './wikiLayout.js';
import { wikiSections, type WikiPageLink } from './wikiPage.js';

export const wikiSpecLimit = 30;
export const wikiNewSpecLimit = (action: string) => action === 'update' ? 5 : 1;
export const wikiSpecSections = ['Summary', 'Requirements', 'API contracts', 'Data schemas'];
export type WikiSpec = WikiPageLink & { page: WikiSpecPath };

export const wikiSpecs = (links: readonly WikiPageLink[]): WikiSpec[] =>
  links.filter((link): link is WikiSpec => isWikiSpec(link.page));

const words = (name: string) => name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];

// Treat a single insertion, deletion, substitution or adjacent transposition as a typo.
function oneEdit(a: string, b: string): boolean {
  if (a.length > b.length) [a, b] = [b, a];
  if (a.length < 3 || b.length - a.length > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  if (a.length < b.length) return a.slice(start) === b.slice(start + 1);
  return a.slice(start + 1) === b.slice(start + 1) ||
    (a[start] === b[start + 1] && a[start + 1] === b[start] && a.slice(start + 2) === b.slice(start + 2));
}

export function wikiSpecMatches(projectName: string, page: WikiSpecPath, title: string, inventory: readonly WikiSpec[]) {
  const ignored = new Set(['feature', 'features', 'spec', 'specs', 'specification', 'specifications', ...words(projectName)]);
  const names = (labels: string[]) => labels.map(label => {
    const tokens = words(label.replace(/^(?:.*\/)?specs\//i, '')).filter(word => !ignored.has(word));
    return { key: [...new Set(tokens)].sort().join(' '), spaced: tokens.join(' '), compact: tokens.join('') };
  }).filter(name => name.key);
  const proposed = names([page, title]);
  const duplicates: WikiSpec[] = [];
  const contained: WikiSpec[] = [];
  for (const spec of inventory) {
    const existing = names([spec.page, spec.title, ...(spec.aliases ?? [])]);
    if (proposed.some(a => existing.some(b => a.key === b.key || a.compact === b.compact || oneEdit(a.compact, b.compact)))) {
      duplicates.push(spec);
    } else if (proposed.some(a => existing.some(b =>
      (' ' + a.spaced + ' ').includes(' ' + b.spaced + ' ') || (' ' + b.spaced + ' ').includes(' ' + a.spaced + ' ') ||
      Math.min(a.compact.length, b.compact.length) >= 3 &&
      (a.compact.includes(b.compact) || b.compact.includes(a.compact))))) {
      contained.push(spec);
    }
  }
  return { duplicates, contained };
}

export function wikiSpecTitle(projectName: string, subject: string): string {
  return `${redactSecrets(projectName).replace(/\s+/g, ' ').trim()} · ${subject}`;
}

export function wikiSpecSummary(markdown: string): string {
  const sections = wikiSections(markdown);
  const first = sections.find(part => part.heading === 'Summary' && part.body.trim()) ??
    sections.find(part => part.heading && part.heading !== 'Manual notes' && part.body.trim());
  const overview = first?.body ?? sections[0].body.replace(/^\s*#[ \t][^\r\n]*(?:\r?\n|$)/, '');
  return redactSecrets(overview.trim()).split(/(?<=[.!?])\s|[\r\n]/, 1)[0];
}
