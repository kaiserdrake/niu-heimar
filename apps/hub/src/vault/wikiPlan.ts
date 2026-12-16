import { redactSecrets } from '../guard.js';
import { MAX_NOTE_BYTES, sha256 } from '../vaultfs.js';
import { normalizeBody } from './frontmatter.js';
import type { NoteDetail } from './service.js';
import { isWikiSpec, validWikiSpecPath, wikiAdrNumber, type WikiSpecPath } from './wikiLayout.js';
import { checkLinks, curatorMarkdown, linkedIds, mergeWikiSections, wikiCuratedEdits, wikiSections, withoutWikiPages,
  type WikiPageLink } from './wikiPage.js';
import { CuratorError, curatorJson } from './wikiResponse.js';
import { wikiSpecLimit, wikiSpecMatches, wikiSpecSections, wikiSpecSummary, wikiSpecTitle, wikiSpecs, type WikiSpec } from './wikiSpecs.js';

export const wikiCuratedPages = ['architecture', 'runbook', 'index'] as const;
export type WikiCuratedPage = typeof wikiCuratedPages[number] | WikiSpecPath;
const sections = {
  index: ['Overview', 'Current status', 'Tech stack', 'Open questions'],
  architecture: ['System design', 'Components', 'Data flow'],
  runbook: ['Local setup', 'Deployment', 'Troubleshooting'],
};
const targets = { index: 6000, architecture: 16_000, runbook: 12_000 };
const pageContract = (page: WikiCuratedPage) => isWikiSpec(page)
  ? { sections: wikiSpecSections, targetCharacters: 10_000 }
  : { sections: sections[page], targetCharacters: targets[page] };
const adrSections = ['Context', 'Decision', 'Consequences'] as const;
export const wikiPageBudget = 40_000;
export const wikiSmallProject = 24_000;
export const wikiQuoteLength = 300;

export interface WikiPageBase {
  note: Pick<NoteDetail, 'id' | 'version' | 'textHash' | 'markdown' | 'title'> | null;
  previous: string;
  lastEditAt: number;
  previousVersion?: number;
  unstable?: boolean;
}

export interface WikiDraft {
  base: Pick<NoteDetail, 'id' | 'version' | 'textHash'> | null;
  markdown: string;
  title?: string;
  confirmedSpecMatches?: string[];
  indexContentHash?: string;
  writeHash?: string;
  writeBaseVersion?: number;
  done?: boolean;
}

export interface WikiPlan {
  format: 1;
  eventKey: string;
  projectId: string;
  domain: string;
  source: { text: string; quotes?: string[] };
  pages: Partial<Record<WikiCuratedPage, WikiDraft>>;
  logEntry?: string;
  logDone?: boolean;
  logLarge?: boolean;
  adr?: Partial<Record<typeof adrSections[number], string>>;
  dropped: WikiCuratedPage[];
  specNotices?: string[];
}

interface WikiSpecOptions {
  inventory: readonly WikiSpec[];
  newLimit: number;
  newPaths?: ReadonlySet<WikiSpecPath>;
  confirmations?: ReadonlyMap<WikiSpecPath, ReadonlySet<string>>;
}

interface WikiSpecIssue {
  page?: WikiSpecPath;
  reason: string;
  matches?: WikiSpec[];
  confirm?: boolean;
}

export const wikiBodyHash = (markdown: string) => sha256(normalizeBody(markdown));
export const matchesWikiBase = (draft: WikiDraft, note: WikiPageBase['note']) =>
  draft.base?.id === note?.id && draft.base?.version === note?.version && draft.base?.textHash === note?.textHash;

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CuratorError('Expected a curator object');
  if (Object.keys(value).some(key => !keys.includes(key))) throw new CuratorError('Unexpected curator field, page or section');
  return value as Record<string, unknown>;
}

export function parseWikiChoice(raw: string, available: readonly WikiCuratedPage[], newSpecLimit = 0): WikiCuratedPage[] {
  const { pages } = object(curatorJson(raw), ['pages']);
  if (!Array.isArray(pages) || new Set(pages).size !== pages.length) throw new CuratorError('Invalid wiki page choice');
  const existing = pages.filter(page => available.includes(page));
  const newSpecs = pages.filter(page => !available.includes(page));
  if (existing.length > 4 || newSpecs.length > newSpecLimit ||
      !newSpecs.every(page => typeof page === 'string' && validWikiSpecPath(page))) {
    throw new CuratorError('Invalid wiki page choice');
  }
  return pages;
}

const spaced = (text: string) => text.replace(/\s+/g, ' ').trim();
export function matchingWikiQuotes(quotes: unknown, sources: readonly string[]): string[] {
  if (!Array.isArray(quotes) || quotes.length > 3) return [];
  const corpus = sources.map(spaced);
  return [...new Set(quotes.flatMap(quote => {
    if (typeof quote !== 'string') return [];
    const normalized = spaced(quote);
    return normalized.length > 0 && normalized.length <= wikiQuoteLength &&
      redactSecrets(normalized) === normalized && corpus.some(source => source.includes(normalized)) ? [normalized] : [];
  }))];
}

export function wikiCatalogue(pages: readonly WikiPageLink[], available: readonly WikiCuratedPage[]) {
  const entries = [
    ...available.filter(page => page !== 'index' && !isWikiSpec(page)).map(page => pages.find(item => item.page === page) ?? { page }),
    ...pages.filter(item => item.page === 'log'),
    ...pages.filter(item => wikiAdrNumber(item.page) > 0).sort((a, b) => wikiAdrNumber(b.page) - wikiAdrNumber(a.page)),
  ];
  const catalogue: object[] = [];
  const specs = wikiSpecs(pages);
  const specAllowance = Math.floor(7600 / Math.max(1, specs.length));
  let size = 2;
  for (const spec of specs) {
    const entry = {
      path: redactSecrets(spec.page),
      title: redactSecrets(spec.title).replace(/\s+/g, ' ').slice(0, 90),
      firstSentence: wikiSpecSummary(spec.markdown).slice(0, 140),
      sections: [...new Set(wikiSections(spec.markdown).map(part => part.heading)
        .filter(heading => wikiSpecSections.includes(heading)))],
      ...(spec.readOnly ? { readOnly: true } : {}),
    };
    while (JSON.stringify(entry).length > specAllowance && entry.sections.length) entry.sections.pop();
    while (JSON.stringify(entry).length > specAllowance && entry.firstSentence.length > 24) {
      entry.firstSentence = entry.firstSentence.slice(0, Math.max(24, Math.floor(entry.firstSentence.length * 0.75)));
    }
    while (JSON.stringify(entry).length > specAllowance && entry.title.length > 24) {
      entry.title = entry.title.slice(0, Math.max(24, Math.floor(entry.title.length * 0.75)));
    }
    const length = JSON.stringify(entry).length + Number(catalogue.length > 0);
    if (size + length > 8000) continue;
    size += length;
    catalogue.push(entry);
  }
  for (const item of entries) {
    const metadataOnly = wikiAdrNumber(item.page) > 0 || item.page === 'log';
    const content = 'markdown' in item && !metadataOnly ? wikiSections(item.markdown)
      .filter(part => part.heading && part.heading !== 'Manual notes') : [];
    const entry = {
      path: item.page,
      ...('title' in item ? { title: redactSecrets(item.title).slice(0, 250) } : { missing: true }),
      ...(!metadataOnly ? {
        firstSentence: redactSecrets(content.find(part => part.body.trim())?.body.trim() ?? '').split(/(?<=[.!?])\s|\n/, 1)[0].slice(0, 350),
        sections: content.slice(0, 20).map(part => redactSecrets(part.heading).slice(0, 100)),
        characters: 'markdown' in item ? item.markdown.length : 0,
      } : {}),
    };
    const length = JSON.stringify(entry).length + Number(catalogue.length > 0);
    if (size + length > 8000) continue;
    size += length;
    catalogue.push(entry);
  }
  return catalogue;
}

export function wikiPromptPages(bases: Partial<Record<WikiCuratedPage, WikiPageBase>>, includeEdits = true) {
  const pages: Partial<Record<WikiCuratedPage, {
    markdown: string; userEdits?: ReturnType<typeof wikiCuratedEdits>; excerpt?: true;
  }>> = {};
  const names = Object.keys(bases) as WikiCuratedPage[];
  for (const page of names) {
    const base = bases[page]!;
    const current = base.note?.markdown ?? '';
    const markdown = redactSecrets(current.replace(/^<!-- wiki-(?:index-event|migration): [^\n]+ -->\n*/gm, ''));
    pages[page] = { markdown };
    if (includeEdits) pages[page].userEdits = wikiCuratedEdits(current, base.previous, pageContract(page).sections);
  }
  // Budget the serialized payload, including user edits and JSON escaping.
  if (JSON.stringify(pages).length > wikiPageBudget) {
    for (const page of names) {
      const entry = pages[page]!;
      if (!entry.userEdits) continue;
      entry.userEdits = Object.fromEntries(Object.entries(entry.userEdits).map(([heading, edit]) => [heading,
        { before: edit.before.slice(0, 120), after: edit.after.slice(0, 120) }]));
    }
    if (JSON.stringify(pages).length <= wikiPageBudget) return pages;
    // Keep shorter pages in full where possible, and share the remaining budget.
    const ordered = names.sort((a, b) => JSON.stringify(pages[a]).length - JSON.stringify(pages[b]).length);
    let remaining = wikiPageBudget - 2 - names.reduce((size, name) => size + JSON.stringify(name).length + 2, 0);
    for (const [index, page] of ordered.entries()) {
      const entry = pages[page]!;
      const allowance = Math.floor(remaining / (ordered.length - index));
      if (JSON.stringify(entry).length > allowance) {
        entry.excerpt = true;
        while (entry.userEdits && JSON.stringify({ ...entry, markdown: '' }).length > allowance) {
          const edits = Object.values(entry.userEdits);
          if (!edits.some(edit => edit.before.length || edit.after.length)) {
            delete entry.userEdits;
            break;
          }
          for (const edit of edits) {
            edit.before = edit.before.slice(0, Math.floor(edit.before.length / 2));
            edit.after = edit.after.slice(0, Math.floor(edit.after.length / 2));
          }
        }
        let end = Math.min(entry.markdown.length, allowance);
        while (JSON.stringify({ ...entry, markdown: entry.markdown.slice(0, end) }).length > allowance && end > 0) {
          end = Math.floor(end * 0.8);
        }
        entry.markdown = entry.markdown.slice(0, end).replace(/[\uD800-\uDBFF]$/, '');
      }
      remaining -= JSON.stringify(entry).length;
    }
  }
  return pages;
}

export function wikiSectionContract(pages: readonly WikiCuratedPage[]) {
  return Object.fromEntries(pages.map(page => [page, pageContract(page)]));
}

export function buildWikiDrafts(raw: string, input: {
  mode: 'approval' | 'work' | 'conflict';
  bases: Partial<Record<WikiCuratedPage, WikiPageBase>>;
  projectName: string;
  allowedIds: ReadonlySet<string>;
  evidence: readonly string[];
  presented?: ReturnType<typeof wikiPromptPages>;
  specs?: WikiSpecOptions;
}) {
  const { mode, bases, projectName, allowedIds, evidence, specs } = input;
  const output = object(curatorJson(raw), mode === 'conflict' ? ['pages'] : mode === 'work'
    ? ['pages', 'log'] : ['pages', 'log', 'adr']);
  const permitted = Object.keys(bases).filter(page => mode !== 'approval' || page === 'index' || isWikiSpec(page));
  if (specs && output.pages && typeof output.pages === 'object') {
    permitted.push(...Object.keys(output.pages).filter(isWikiSpec));
  }
  const updates = output.pages === undefined ? {} : object(output.pages, permitted);
  const pages: WikiPlan['pages'] = {};
  const dropped: WikiCuratedPage[] = [];
  const specIssues: WikiSpecIssue[] = [];
  const inventory = [...(specs?.inventory ?? [])];
  let created = 0;
  for (const page of Object.keys(updates) as WikiCuratedPage[]) {
    const spec = isWikiSpec(page);
    const change = object(updates[page], spec ? ['title', 'sections', 'evidence', 'confirmSeparate']
      : page === 'index' ? ['sections'] : ['sections', 'evidence']);
    const { sections: headings, targetCharacters: target } = pageContract(page);
    const replacements = Object.fromEntries(Object.entries(object(change.sections, headings))
      .map(([heading, value]) => [heading, curatorMarkdown(value, 2 * target)]));
    if (!Object.keys(replacements).length) continue;
    const base = bases[page]?.note ?? null;
    let specTitle: string | undefined;
    let confirmedSpecMatches: string[] | undefined;
    if (spec) {
      const known = inventory.filter(item => item.page === page);
      if (known.some(item => item.readOnly)) {
        specIssues.push({ page, reason: 'the spec is user-authored' });
        continue;
      }
      if (!Object.hasOwn(bases, page) && (known.length || specs?.newPaths && !specs.newPaths.has(page))) {
        throw new CuratorError('Unexpected curator field, page or section');
      }
      if (!base) {
        if (!validWikiSpecPath(page) || redactSecrets(page) !== page) {
          specIssues.push({ reason: 'use a lowercase kebab-case slug of 3 to 50 characters' });
          continue;
        }
        if (!Object.values(replacements).some(Boolean)) continue;
        if (inventory.length >= wikiSpecLimit || created >= (specs?.newLimit ?? 0)) {
          specIssues.push({ page, reason: inventory.length >= wikiSpecLimit ? 'project spec limit reached' : 'event spec limit reached' });
          continue;
        }
        if (!matchingWikiQuotes(change.evidence, evidence).length) {
          dropped.push(page);
          continue;
        }
        const subject = curatorMarkdown(change.title, target);
        if (!subject || /[\u0000-\u001f\u007f\u2028\u2029]|\[\[/.test(subject)) {
          throw new CuratorError('Expected a one-line spec title');
        }
        specTitle = wikiSpecTitle(projectName, subject);
        const { duplicates, contained } = wikiSpecMatches(projectName, page, specTitle, inventory);
        if (duplicates.length) {
          specIssues.push({ page, reason: 'matches an existing spec name', matches: duplicates });
          continue;
        }
        if (contained.length) {
          const confirmed = specs?.confirmations?.get(page);
          if (change.confirmSeparate !== true || contained.some(match => !confirmed?.has(match.id))) {
            specIssues.push({ page, reason: 'overlaps an existing spec name and needs confirmation', matches: contained, confirm: true });
            continue;
          }
          confirmedSpecMatches = contained.map(match => match.id);
        }
      }
    }
    if (page !== 'index' && !matchingWikiQuotes(change.evidence, evidence).length) {
      dropped.push(page);
      continue;
    }
    const priorHeadings = wikiSections(base?.markdown ?? '').map(part => part.heading).filter(heading => headings.includes(heading));
    if (new Set(priorHeadings).size !== priorHeadings.length) throw new CuratorError('Duplicate wiki section');
    const shown = input.presented?.[page];
    if (shown?.excerpt && base) {
      const full = wikiSections(redactSecrets(base.markdown));
      const excerpt = new Map(wikiSections(shown.markdown).map(part => [part.heading, part.body.trim()]));
      if (full.some(part => Object.hasOwn(replacements, part.heading) && excerpt.get(part.heading) !== part.body.trim())) {
        throw new CuratorError('Curator edited a section outside the page excerpt');
      }
    }
    const title = base?.title ?? specTitle ?? (page === 'index' ? projectName : projectName + ' ' + page);
    const markdown = mergeWikiSections(base?.markdown ?? '', title, replacements, allowedIds);
    const content = wikiSections(markdown).filter(part => headings.includes(part.heading))
      .reduce((length, part) => length + part.line.length + part.body.length, 0);
    if (content > 2 * target || Buffer.byteLength(markdown) > MAX_NOTE_BYTES) {
      throw new CuratorError('Curated wiki page exceeds its size limit');
    }
    pages[page] = {
      base: base && { id: base.id, version: base.version, textHash: base.textHash }, markdown,
      ...(specTitle ? { title: specTitle, confirmedSpecMatches } : {}),
      ...(page === 'index' && base ? { indexContentHash: wikiBodyHash(withoutWikiPages(base.markdown)) } : {}),
    };
    if (spec && specTitle) {
      created++;
      inventory.push({ page, title, markdown, id: page });
    }
  }
  const log = output.log === undefined && mode !== 'work' ? undefined : object(output.log, ['outcome', 'details']);
  const line = (value: unknown) => {
    const text = checkLinks(curatorMarkdown(value, 1500), allowedIds)
      .replace(/^#{1,6}[ \t]+(?=[^\s#~`])/, '')
      .replace(/^(?=[#>]|[-*+]\s|\d+[.)]\s)/, '\\');
    if (!text || /[\r\n]/.test(text)) throw new CuratorError('Expected one line of log text');
    return text;
  };
  const outcome = log && line(log.outcome);
  if (log?.details !== undefined && (!Array.isArray(log.details) || log.details.length > 5)) {
    throw new CuratorError('Expected at most five log details');
  }
  const details = ((log?.details as unknown[] | undefined) ?? []).map(line);
  if ((outcome?.length ?? 0) + details.reduce((size, detail) => size + detail.length + 3, 0) > 1500) {
    throw new CuratorError('Curated log entry exceeds its size limit');
  }
  const adr = mode === 'approval' ? Object.fromEntries(Object.entries(object(output.adr, adrSections))
    .map(([heading, value]) => [heading, checkLinks(curatorMarkdown(value, 6000), allowedIds)])) : undefined;
  if (adr && (!adr.Decision || Object.values(adr).join('\n').length > 6000)) {
    throw new CuratorError('Expected ADR Decision within the size limit');
  }
  return { pages, dropped, outcome, details, adr, specIssues };
}

export function wikiLinkedIds(bases: Partial<Record<WikiCuratedPage, WikiPageBase>>): Set<string> {
  return new Set(Object.values(bases).flatMap(base => linkedIds(base?.note?.markdown ?? '')));
}
