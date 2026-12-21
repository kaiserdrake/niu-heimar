import { CuratorError, curatorJson } from './wikiResponse.js';
import { redactSecrets } from '../guard.js';

import { wikiAdrNumber, type WikiPath } from './wikiLayout.js';

export { WIKI_FOLDER, isWikiFolder, wikiPageGeneration, wikiPageId } from './wikiLayout.js';

const curated = ['Overview', 'Current state', 'Decisions', 'Open questions'] as const;
const headings = [...curated, 'History', 'Manual notes'] as const;
type Heading = typeof headings[number];
type Curated = typeof curated[number];
type Sections = Partial<Record<Heading, string>>;
type CuratorUpdate = Partial<Record<Curated, string>> & { History: string };

export interface WikiApprovalEvent {
  noteId: string;
  version: number;
  title: string;
  decidedAt: string;
}

export interface WikiSessionEvent {
  action: 'archive' | 'delete';
  sessionId: string;
  title: string;
  capturedAt: string;
}

export interface WikiProjectEvent {
  action: 'update';
  capturedAt: string;
}

export type WikiEvent = WikiApprovalEvent | WikiSessionEvent | WikiProjectEvent;

export function parseWikiPage(markdown: string): Sections {
  const sections: Sections = {};
  let active: Heading | undefined;
  let start = 0;
  let fence: string | undefined;
  for (const match of markdown.matchAll(/^.*(?:\n|$)/gm)) {
    const line = match[0].trimEnd();
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2]) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = headings.find(section => line === `## ${section}`);
    if (!heading) continue;
    if (active) sections[active] = markdown.slice(start, match.index);
    if (sections[heading] !== undefined) throw new CuratorError(`Duplicate wiki section: ${heading}`);
    active = heading;
    start = match.index! + match[0].length;
    if (heading === 'Manual notes') break;
  }
  if (active) sections[active] = markdown.slice(start);
  return sections;
}

export function wikiSectionEdits(current: string, previous: string): Partial<Record<Curated, { before: string; after: string }>> {
  const before = parseWikiPage(previous);
  const after = parseWikiPage(current);
  const edits: Partial<Record<Curated, { before: string; after: string }>> = {};
  for (const heading of curated) {
    const oldText = before[heading]?.trim() ?? '';
    const newText = after[heading]?.trim() ?? '';
    if (oldText !== newText) edits[heading] = { before: redactSecrets(oldText), after: redactSecrets(newText) };
  }
  return edits;
}

const wikiLink = /!?\[\[([^\]\n]+)\]\]/g;
const linkParts = (value: string) => {
  const [target, ...label] = value.split(/\\?\|/);
  return { id: target.split('#')[0].trim(), label: label.join('|').trim() };
};
export function linkedIds(text: string): string[] {
  const prose = text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/(?<!`)(`+)(?!`)[^\n]+?(?<!`)\1(?!`)/g, '');
  return [...prose.matchAll(wikiLink)].map(match => linkParts(match[1]).id).filter(Boolean);
}
const plain = (text: string) => text.replace(/[\\`*_\[\]<>]/g, '\\$&')
  .replace(/^(\s*)(?=#{1,2}(?:\s|$)|~{3,})/, '$1\\');

export function checkLinks(text: string, allowedIds: ReadonlySet<string>): string {
  return text.replace(wikiLink, (_, value: string) => {
    const { id, label } = linkParts(value);
    return allowedIds.has(id) ? `[[${id}${label ? `|${label}` : ''}]]` : plain(label || id || value);
  }).replace(/!?\[([^\]\n]+)\]\([^\n)]+\)/g, (_, label: string) => plain(label));
}

const hubMarker = /<!--\s*wiki-(?:(?:index-)?event|migration|migrated-line)\b/i;
const htmlTags = new Set(`
  a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup
  data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6
  head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript
  object ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select slot small
  source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u ul
  var video wbr
`.trim().split(/\s+/));

// Strip markup first since removing a tag can expose a heading. Unknown names may be type parameters.
function curatorProse(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|pre|textarea|object|svg|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?([a-z][\w-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi,
      (tag, name: string) => htmlTags.has(name.toLowerCase()) ? '' : tag)
    .trim();
}

/** `field` must be a hub-defined name, never model text: it is shown in job errors. */
export function curatorMarkdown(value: unknown, limit: number, field = 'section'): string {
  if (typeof value !== 'string') throw new CuratorError(`Expected ${field} text`);
  const text = redactSecrets(value).replace(/\r\n?|[\u2028\u2029]/g, '\n').trim();
  if (text.length > limit) throw new CuratorError('Curator text exceeds its size limit');
  const prose = curatorProse(text);
  if (hubMarker.test(text) || hubMarker.test(prose)) throw new CuratorError('Forbidden wiki marker in curator text');
  if (text && !prose) throw new CuratorError('Empty curator text after HTML removal');
  const lines: string[] = [];
  let fence = '';
  for (const line of prose.split('\n')) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter && !fence) {
      fence = delimiter[1];
      // Keep both wiki parsers in sync even with malformed language hints.
      lines.push(fence + (/^[\w.+-]+$/.test(delimiter[2].trim()) ? delimiter[2].trim() : ''));
      continue;
    }
    if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) {
      lines.push(fence);
      fence = '';
      continue;
    }
    // Neutralize structural lines even inside examples read by line-based consumers.
    const literal = fence ? line : line.replace(/(?<![\\`])`([^`\n]+)`(?!`)|</g,
      token => token === '<' ? '&lt;' : token);
    lines.push(literal.replace(/^( {0,3})#{1,2}(?=\s|$)/, '$1####')
      .replace(/^( {0,3})(?=[=-]+[ \t]*$|\[[^\]]+\]:)/, '$1\\'));
  }
  if (fence) throw new CuratorError('Unterminated code fence in curator text');
  const normalized = lines.join('\n');
  if (normalized.length > limit) throw new CuratorError('Curator text exceeds its size limit');
  return normalized;
}

export function parseCuratorUpdate(raw: string): CuratorUpdate {
  const update = curatorJson(raw);
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new CuratorError('Invalid curator response');
  const checked: Partial<CuratorUpdate> = {};
  for (const [key, value] of Object.entries(update)) {
    if (!curated.includes(key as Curated) && key !== 'History') {
      throw new CuratorError('Unexpected curator section');
    }
    const section = curatorMarkdown(value, key === 'History' ? 500 : 24_000);
    if (key === 'History' && (!section || /[\r\n]/.test(section))) throw new CuratorError('Expected a one-line history outcome');
    checked[key as keyof CuratorUpdate] = section;
  }
  if (!checked.History) throw new CuratorError('Missing history outcome');
  return { ...checked, History: checked.History };
}

export const wikiEventMarker = (event: WikiEvent) => {
  if ('noteId' in event) return `<!-- wiki-event: approval:${Buffer.from(event.noteId).toString('base64url')}:${event.version} -->`;
  const source = 'sessionId' in event ? Buffer.from(event.sessionId).toString('base64url') + ':' : '';
  return `<!-- wiki-event: ${event.action}:${source}${event.capturedAt} -->`;
};

export function includesWikiEvent(markdown: string, event: WikiEvent): boolean {
  return (parseWikiPage(markdown).History ?? '').split('\n').some(line => line.endsWith(wikiEventMarker(event)));
}

export function mergeWikiEvent(input: {
  current: string;
  projectName: string;
  event: WikiEvent;
  update: CuratorUpdate;
  allowedIds: ReadonlySet<string>;
}): string {
  const { current, projectName, event, update, allowedIds } = input;
  const sections = parseWikiPage(current);
  const priorDecisions = linkedIds(sections.Decisions ?? '');
  if (update.Decisions !== undefined) {
    const decisions = new Set(linkedIds(update.Decisions));
    if (priorDecisions.some(id => !decisions.has(id))) throw new CuratorError('Curator dropped a linked decision');
  }
  for (const heading of curated) {
    const replacement = update[heading];
    if (replacement !== undefined) sections[heading] = checkLinks(replacement, allowedIds);
  }

  const eventMarker = wikiEventMarker(event);
  const history = (sections.History ?? '').trim().split('\n').filter(Boolean);
  const title = 'title' in event ? redactSecrets(event.title).replace(/[\r\n]+/g, ' ').replace(/[\[\]|]/g, '').trim() : '';
  let subject = 'Project wiki update';
  let date: string;
  if ('noteId' in event) {
    const proposal = allowedIds.has(event.noteId) ? `[[${event.noteId}|${title || event.noteId}]]` : plain(title);
    subject = `Approved ${proposal} v${event.version}`;
    date = event.decidedAt;
  } else {
    if ('sessionId' in event) subject = `Session "${plain(title)}" (${plain(redactSecrets(event.sessionId))})`;
    date = event.capturedAt;
  }
  const line = `- ${date.slice(0, 10)} · ${subject}: ${checkLinks(update.History, allowedIds)} ${eventMarker}`;
  const index = history.findIndex(previous => previous.endsWith(eventMarker));
  if (index < 0) history.push(line);
  else history[index] = line;
  sections.History = history.join('\n');

  const titleLine = projectName.replace(/[\r\n]+/g, ' ').trim();
  const body = headings.slice(0, -1).map(heading => {
    const content = sections[heading]?.trim();
    return `## ${heading}\n${content ? `\n${content}\n` : ''}`;
  }).join('\n');
  return `# ${titleLine}\n\n${body}\n## Manual notes\n${sections['Manual notes'] ?? ''}`;
}

export const mergeWikiApproval = mergeWikiEvent;

export function wikiLinkTo(id: string, title: string): string {
  return `[[${id}|${title.replace(/[\[\]|\r\n]/g, ' ')}]]`;
}

export interface WikiPageLink {
  id: string;
  title: string;
  page: WikiPath;
  markdown: string;
  aliases?: string[];
  readOnly?: boolean;
}

export function wikiPagesSection(pages: readonly WikiPageLink[]): string {
  const order = (page: WikiPath) => ['architecture', 'runbook', 'log'].indexOf(page);
  const rank = (item: WikiPageLink) => {
    const core = order(item.page);
    if (core >= 0) return core;
    if (item.page.startsWith('specs/')) return 3;
    return adrStatus(item.markdown)?.startsWith('Superseded by') ? 5 : 4;
  };
  const links = pages.filter(item => item.page !== 'index').sort((a, b) =>
    rank(a) - rank(b) || wikiAdrNumber(b.page) - wikiAdrNumber(a.page) || a.page.localeCompare(b.page));
  return links.length ? section('Pages', links.map(item => '- ' + wikiLinkTo(item.id, item.title)).join('\n')) : '';
}

export const section = (title: string, body?: string) => body?.trim() ? `## ${title}\n\n${body.trim()}\n\n` : '';

/** Parse top-level sections, retaining unknown text and the raw Manual notes tail. */
export function wikiSections(markdown: string): Array<{ heading: string; line: string; body: string; offset: number }> {
  const result = [{ heading: '', line: '', body: '', offset: 0 }];
  let start = 0;
  let fence: string | undefined;
  for (const match of markdown.matchAll(/^([^\r\n]*)(?:\r?\n|$)/gm)) {
    const line = match[1];
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    const heading = !fence && /^##[ \t]+(.+?)\s*$/.exec(line)?.[1];
    if (!heading) continue;
    result.at(-1)!.body = markdown.slice(start, match.index);
    result.push({ heading, line, body: '', offset: match.index! });
    start = match.index! + match[0].length;
    if (heading === 'Manual notes') break;
  }
  result.at(-1)!.body = markdown.slice(start);
  return result;
}

export function wikiSectionEditsV3(current: string, previous: string) {
  const v2 = (body: string) => body.replace(/^## Current status\s*$/m, '## Current state');
  return wikiSectionEdits(v2(current), v2(previous));
}

export function wikiCuratedEdits(current: string, previous: string, headings: readonly string[]) {
  const collect = (body: string) => new Map(wikiSections(body).map(part => [part.heading, part.body.trim()]));
  const before = collect(previous);
  const after = collect(current);
  const edits: Record<string, { before: string; after: string }> = {};
  for (const heading of headings) {
    const oldText = before.get(heading) ?? '';
    const newText = after.get(heading) ?? '';
    if (oldText !== newText) edits[heading] = { before: redactSecrets(oldText), after: redactSecrets(newText) };
  }
  return edits;
}

export function mergeWikiSections(current: string, title: string, update: Record<string, string>,
  allowedIds: ReadonlySet<string>): string {
  const parts = wikiSections(current);
  const curated = parts.filter(part => !['Pages', 'Manual notes'].includes(part.heading));
  const priorLinks = new Set(curated.flatMap(part => linkedIds(part.body)));
  const existing = new Set<string>();
  const body = parts.slice(1).map((part, index) => {
    const replacement = Object.hasOwn(update, part.heading) ? update[part.heading] : undefined;
    if (part.heading === 'Manual notes') {
      const added = Object.entries(update).filter(([heading]) => !existing.has(heading));
      return added.map(([heading, text]) => section(heading, checkLinks(text, allowedIds))).join('')
        + current.slice(part.offset);
    }
    existing.add(part.heading);
    return replacement === undefined ? current.slice(part.offset, parts[index + 2]?.offset)
      : section(part.heading, checkLinks(replacement, new Set([...allowedIds, ...linkedIds(part.body)])));
  }).join('');
  const manual = parts.at(-1)?.heading === 'Manual notes';
  const intro = parts[0].body || `# ${title.replace(/[\r\n]+/g, ' ').trim()}\n\n`;
  const added = manual ? '' : Object.entries(update).filter(([heading]) => !existing.has(heading))
    .map(([heading, text]) => section(heading, checkLinks(text, allowedIds))).join('');
  const merged = [intro, body, added, manual ? '' : '## Manual notes\n'].filter(Boolean)
    .reduce((result, part) => result + (result && !result.endsWith('\n') ? '\n\n' : '') + part, '');
  const nextLinks = new Set(wikiSections(merged).filter(part => !['Pages', 'Manual notes'].includes(part.heading))
    .flatMap(part => linkedIds(part.body)));
  if ([...priorLinks].some(id => !nextLinks.has(id))) throw new CuratorError('Curator dropped an existing page link');
  return merged;
}

export function wikiProposalsSection(proposals: readonly Pick<WikiPageLink, 'id' | 'title'>[]): string {
  return section('Proposals', proposals.map(item => '- ' + wikiLinkTo(item.id, item.title)).join('\n'));
}

export function refreshWikiProposals(current: string, proposals: readonly Pick<WikiPageLink, 'id' | 'title'>[]): string {
  const parts = wikiSections(current);
  const index = parts.findIndex(part => part.heading === 'Proposals');
  const listing = wikiProposalsSection(proposals);
  if (index >= 0) {
    return current.slice(0, parts[index].offset) + listing +
      (parts[index + 1] ? current.slice(parts[index + 1].offset) : '');
  }
  if (!listing) return current;
  const end = parts.find(part => part.heading === 'Manual notes')?.offset ?? current.length;
  return current.slice(0, end).trimEnd() + '\n\n' + listing + current.slice(end);
}

export function refreshWikiPages(current: string, pages: readonly WikiPageLink[],
  proposals: readonly Pick<WikiPageLink, 'id' | 'title'>[] = []): string {
  const body = withoutWikiPages(current);
  const end = wikiSections(body).find(part => part.heading === 'Manual notes')?.offset ?? body.length;
  return body.slice(0, end).trimEnd() + '\n\n' + wikiPagesSection(pages) + wikiProposalsSection(proposals) + body.slice(end);
}

export function withoutWikiPages(current: string): string {
  const parts = wikiSections(current);
  return parts.map((part, index) => ['Pages', 'Proposals'].includes(part.heading) ? ''
    : current.slice(part.offset, parts[index + 1]?.offset)).join('');
}

export function mergeWikiIndex(input: {
  current: string; projectName: string; update: CuratorUpdate; allowedIds: ReadonlySet<string>;
  pages: readonly WikiPageLink[];
}): string {
  const { current, projectName, update, allowedIds, pages } = input;
  const [intro, ...parts] = wikiSections(current);
  const known = new Set(['Overview', 'Current status', 'Decisions', 'Open questions', 'Pages', 'Manual notes']);
  const existing = new Map(parts.filter(part => known.has(part.heading)).map(part => [part.heading, part.body]));
  if (update.Decisions !== undefined) {
    const decisions = new Set(linkedIds(update.Decisions));
    if (linkedIds(existing.get('Decisions') ?? '').some(id => !decisions.has(id))) {
      throw new CuratorError('Curator dropped a linked decision');
    }
  }
  const preserved = parts.filter(part => !known.has(part.heading))
    .map(part => part.line + '\n' + part.body).join('');
  const preamble = intro.body.replace(/^\s*#[ \t]+[^\r\n]+(?:\r?\n|$)/, '').trim();
  const curatedText = curated.map(key => {
    const heading = key === 'Current state' ? 'Current status' : key;
    const supplied = update[key];
    if (supplied !== undefined) return section(heading, checkLinks(supplied, allowedIds));
    const prior = existing.get(heading);
    return prior?.trim() ? `## ${heading}\n${prior}${prior.endsWith('\n') ? '' : '\n'}` : '';
  }).join('');
  return `# ${projectName.replace(/[\r\n]+/g, ' ').trim()}\n\n${preamble ? preamble + '\n\n' : ''}`
    + curatedText + preserved + wikiPagesSection(pages) + '## Manual notes\n' + (existing.get('Manual notes') ?? '');
}

export function hasWikiMarker(markdown: string, marker: string): boolean {
  const manual = wikiSections(markdown).find(part => part.heading === 'Manual notes');
  return markdown.slice(0, manual?.offset ?? markdown.length).split(/\r?\n/).some(line => line.trimEnd().endsWith(marker));
}

export function wikiLogEntry(event: WikiEvent, outcome: string, allowedIds: ReadonlySet<string>, adr?: WikiPageLink,
  details: readonly string[] = []): string {
  const title = 'title' in event ? redactSecrets(event.title).replace(/[\r\n]+/g, ' ').trim() : '';
  const date = ('noteId' in event ? event.decidedAt : event.capturedAt).slice(0, 10);
  const marker = wikiEventMarker(event);
  if ('noteId' in event && adr) {
    return `### ${date} · Approval\nApproved ${wikiLinkTo(adr.id, adr.title)} v${event.version}. ${marker}`;
  }
  if ('noteId' in event) return `### ${date} · Approval\nApproved ${plain(title)} v${event.version}. ${marker}`;
  const subject = 'sessionId' in event ? `Session "${plain(title)}" (${plain(redactSecrets(event.sessionId))})` : 'Project wiki update';
  return `### ${date} · ${subject}\n${checkLinks(outcome, allowedIds)} ${marker}`
    + details.map(detail => '\n- ' + checkLinks(detail, allowedIds)).join('');
}

export function appendWikiLog(current: string, title: string, entries: readonly string[]): string {
  const manual = wikiSections(current).find(part => part.heading === 'Manual notes');
  const content = current.slice(0, manual?.offset ?? current.length).trimEnd();
  const lead = content || `# ${title}`;
  return `${lead}${entries.length ? '\n\n' + entries.join('\n\n') : ''}\n\n## Manual notes\n${manual?.body ?? ''}`;
}

export function wikiAdr(projectName: string, number: number, event: WikiApprovalEvent, decision?: string, history?: string,
  context?: string, consequences?: string):
  { title: string; markdown: string } {
  const subject = redactSecrets(event.title).replace(/[\r\n]+/g, ' ').trim();
  const title = `ADR ${String(number).padStart(3, '0')}: ${subject}`;
  const link = wikiLinkTo(event.noteId, subject || event.noteId);
  const copiedDecision = decision?.trim() ? `## Decision\n\n${decision}${decision.endsWith('\n') ? '\n' : '\n\n'}` : '';
  return { title, markdown: `# ${title}\n\n- Status: Accepted\n- Date: ${event.decidedAt.slice(0, 10)}\n- Proposal: ${link} v${event.version}\n`
    + `${wikiEventMarker(event)}\n\n${section('Context', context)}${copiedDecision}`
    + `${section('Consequences', consequences)}${history ? history + '\n\n' : ''}## Manual notes\n` };
}

export function adrStatus(markdown: string): string | undefined {
  return /^#[^\n]*\r?\n(?:\r?\n)*- Status: ([^\r\n]+)/.exec(markdown)?.[1];
}

export function supersedeWikiAdr(markdown: string, successor: WikiPageLink): string {
  return markdown.replace(/^(#[^\n]*\r?\n(?:\r?\n)*- Status: )[^\r\n]+/,
    (_, prefix: string) => prefix + 'Superseded by ' + wikiLinkTo(successor.id, successor.title));
}
