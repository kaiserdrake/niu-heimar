import path from 'node:path';
import type { HubDatabase } from '../db.js';
import { MAX_NOTE_BYTES, sha256 } from '../vaultfs.js';
import { VaultError, WIKI_EDIT_GRACE, type VaultService, type WikiProject } from './service.js';
import { WIKI_FOLDER, wikiAdrPath, wikiIdentity, wikiMigrationMarker, wikiMigrationMove, type WikiPath } from './wikiLayout.js';
import { adrStatus, appendWikiLog, hasWikiMarker, supersedeWikiAdr, wikiAdr, wikiEventMarker, wikiPagesSection, wikiProposalsSection, wikiSections,
  type WikiApprovalEvent, type WikiPageLink } from './wikiPage.js';
import { parseNote } from './frontmatter.js';

export function recordedWikiApprovals(db: HubDatabase, project: WikiProject): WikiApprovalEvent[] {
  const rows = db.db.prepare(`SELECT note_id, version, title, decided_at FROM vault_decisions
    WHERE decision = 'approved' AND domain = ? AND project_id = ? ORDER BY decided_at, seq`)
    .all(project.domain, project.id) as Array<{ note_id: string; version: number; title: string; decided_at: string }>;
  const recorded = new Map<string, WikiApprovalEvent>();
  for (const row of rows) {
    const event = { noteId: row.note_id, version: row.version, title: row.title, decidedAt: row.decided_at };
    const marker = wikiEventMarker(event);
    if (!recorded.has(marker)) recorded.set(marker, event);
  }
  return [...recorded.values()];
}

export function wikiMigrationPlan(markdown: string, approvals: readonly WikiApprovalEvent[], id: string) {
  const [intro, ...parts] = wikiSections(markdown);
  const title = /^\s*(#[ \t]+[^\r\n]+)(?:\r?\n|$)/.exec(intro.body);
  const index: string[] = [];
  const moved: string[] = [];
  const entries: Array<{ marker: string; text: string }> = [];
  const history = new Map<WikiApprovalEvent, string>();
  const decisions = new Map<WikiApprovalEvent, string[]>();
  const preservedHeadings = new Map([['Overview', 'Overview'], ['Current state', 'Current status'],
    ['Current status', 'Current status'], ['Open questions', 'Open questions'], ['Tech stack', 'Tech stack']]);
  const seen = new Set<string>();
  const append = (heading: string, text: string) => `## ${heading}\n${text.endsWith('\n') ? text : text + '\n'}\n`;
  const preamble = title ? intro.body.slice(title[0].length) : intro.body;
  if (preamble.trim()) moved.push('### From the original page introduction\n\n' + preamble);
  let manual = '';
  for (const part of parts) {
    const { heading, body } = part;
    const mapped = preservedHeadings.get(heading);
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      if (body.trim()) index.push(append(mapped, body));
    } else if (heading === 'Manual notes') {
      manual = body;
    } else if (heading === 'History') {
      for (const line of body.split(/\r?\n/).filter(line => line.trim())) {
        const event = approvals.find(approval => line.trimEnd().endsWith(wikiEventMarker(approval)));
        if (event && !history.has(event)) history.set(event, line);
        const marker = `<!-- wiki-migrated-line: ${sha256(JSON.stringify([id, entries.length, line]))} -->`;
        const date = /^(?:\s*[-*]\s+)?(\d{4}-\d{2}-\d{2})/.exec(line)?.[1] ?? 'Earlier history';
        entries.push({ marker, text: `### ${date}\n${line}\n${marker}` });
      }
    } else if (heading === 'Decisions') {
      const earlier: string[] = [];
      // Match complete Markdown blocks and leave ambiguous approval versions in the index.
      for (const block of body.split(/(?<=\n)(?=\n|\r\n|[-*+] )/)) {
        const candidates = approvals.filter(event => {
          const links = [...block.matchAll(/\[\[([^\]|#\r\n]+)(?:\|[^\]\r\n]*)?\]\](?:[ \t]+v(\d+))?/g)];
          return links.some(link => link[1] === event.noteId && (!link[2] || Number(link[2]) === event.version));
        });
        if (candidates.length !== 1 || !block.trim()) earlier.push(block);
        else {
          const event = candidates[0];
          decisions.set(event, [...(decisions.get(event) ?? []), block]);
        }
      }
      if (earlier.join('').trim()) index.push(append('Earlier decisions', earlier.join('')));
    } else {
      moved.push(`### From the original ${heading} section\n\n${part.line}\n${body}`);
    }
  }
  const head = title?.[1] ?? '';
  const manualBody = moved.length ? '\n' + moved.join('\n\n') + '\n' + manual : manual;
  const adrs = approvals.filter(event => decisions.has(event) || history.has(event)).map(event => ({
    event, decision: decisions.get(event)?.join(''), history: decisions.has(event) ? undefined : history.get(event),
  }));
  // Recognised section headings are routed by the mapping above. Check every original content line,
  // including headings inside fences and user notes, before any part of the migration is saved.
  const outputs = [head, ...index, manualBody, ...entries.map(entry => entry.text),
    ...adrs.flatMap(adr => [adr.decision ?? '', adr.history ?? ''])];
  const kept = new Set(outputs.flatMap(item => item.split(/\r?\n/)));
  const original = [intro.body, ...parts.map(part => part.body)].flatMap(item => item.split(/\r?\n/));
  if (original.some(line => line.trim() && !kept.has(line))) throw new VaultError(422, 'Wiki migration would lose text');
  return { head, index: index.join(''), manual: manualBody, entries, adrs };
}

export function existingWikiAdr(vault: VaultService, project: WikiProject, event: WikiApprovalEvent): WikiPageLink | undefined {
  const marker = wikiEventMarker(event);
  const note = vault.wikiPages(project).find(note => {
    const identity = wikiIdentity(note.id, project.id, project.domain)!;
    return identity.page.startsWith('decisions/') && hasWikiMarker(note.markdown, marker);
  });
  if (!note) return;
  return { id: note.id, title: note.title, markdown: note.markdown,
    page: wikiIdentity(note.id, project.id, project.domain)!.page };
}

export function supersedeWikiAdrs(vault: VaultService, project: WikiProject, event: WikiApprovalEvent,
  successor: WikiPageLink): void {
  const marker = wikiEventMarker(event);
  const prefix = marker.slice(0, marker.lastIndexOf(':') + 1);
  for (const row of vault.wikiPages(project)) {
    if (row.deleted_at || row.replaced) continue;
    const { page } = wikiIdentity(row.id, project.id, project.domain)!;
    if (!page.startsWith('decisions/') || page === successor.page || adrStatus(row.markdown) !== 'Accepted') continue;
    const version = wikiSections(row.markdown)[0].body.split('\n')
      .map(line => line.startsWith(prefix) ? /:(\d+) -->$/.exec(line)?.[1] : undefined).find(Boolean);
    if (!version || Number(version) >= event.version) continue;
    const base = vault.wikiBase(project, page).note;
    if (!base || adrStatus(base.markdown) !== 'Accepted') continue;
    const raw = parseNote(vault.store.read(base.relPath)!.raw).tail.replace(/^\r?\n/, '');
    const changed = supersedeWikiAdr(raw, successor);
    if (changed !== raw) {
      vault.saveWiki(project, base, changed, { page, title: base.title, hubOnly: true, rawBody: changed });
    }
  }
}

export function migrateWiki(db: HubDatabase, vault: VaultService, project: WikiProject, now: number):
  { waitUntil?: number; migrated: boolean } {
  const base = vault.wikiBase(project);
  if (!base.note) return { migrated: false };
  const from = base.note.relPath;
  const rawFile = vault.store.read(from);
  if (!rawFile) throw new VaultError(409, 'Wiki page changed during migration');
  const raw = parseNote(rawFile.raw).tail;
  const pending = wikiMigrationMove(raw);
  const flat = path.posix.dirname(from) === `${project.domain}/${WIKI_FOLDER}`;
  const legacy = !pending && (flat || wikiSections(raw).some(part => part.heading === 'History' || part.heading === 'Current state'));
  if (!(pending?.from === from || legacy)) return { migrated: false };
  if (base.lastEditAt && base.lastEditAt + WIKI_EDIT_GRACE > now) {
    return { waitUntil: base.lastEditAt + WIKI_EDIT_GRACE, migrated: false };
  }
  if (pending) {
    vault.finishWikiMove(project, base.note, pending.folder);
    return { migrated: true };
  }

  const plan = wikiMigrationPlan(raw, recordedWikiApprovals(db, project), base.note.id);
  const folder = vault.wikiFolder(project, from);
  const log = vault.wikiBase(project, 'log').note;
  const logText = log?.markdown ?? '';
  const savedLines = new Set(logText.split('\n'));
  const entries = plan.entries.filter(entry => !savedLines.has(entry.marker));
  const nextLog = appendWikiLog(logText, `${project.name} log`, entries.map(entry => entry.text));
  const adrs: Array<{ page: WikiPath; title: string; markdown: string; event: WikiApprovalEvent; prior?: WikiPageLink }> = [];
  let number = vault.nextWikiAdr(project);
  for (const { event, decision, history } of plan.adrs) {
    const prior = existingWikiAdr(vault, project, event);
    if (prior) adrs.push({ ...prior, event, prior });
    else {
      const page = wikiAdrPath(number, event.title);
      adrs.push({ page, ...wikiAdr(project.name, number++, event, decision, history), event });
    }
  }
  const indexHead = `${plan.head || '# ' + project.name}\n\n${wikiMigrationMarker(from, folder)}\n\n${plan.index}`;
  const proposals = wikiProposalsSection(vault.wikiProposalLinks(project, folder));
  const buildIndex = (links: WikiPageLink[]) => indexHead + wikiPagesSection(links) + proposals + '## Manual notes\n' + plan.manual;
  const pages = vault.wikiPageLinks(project, folder);
  const preview = buildIndex([...pages, ...adrs.filter(adr => !adr.prior).map(adr => ({ ...adr, id: base.note!.id + '/' + adr.page })),
    ...(entries.length && !log ? [{ id: base.note.id + '/log', title: project.name + ' log', page: 'log' as const, markdown: nextLog }] : [])]);
  if ([nextLog, preview, ...adrs.map(adr => adr.markdown)].some(body => Buffer.byteLength(body) > MAX_NOTE_BYTES)) {
    throw new VaultError(422, 'Wiki migration would exceed the note size limit');
  }

  vault.assertWikiBase(project, base.note);
  if (entries.length) vault.saveWiki(project, log, nextLog, { page: 'log', folder, hubOnly: true });
  for (const adr of adrs) {
    const saved = adr.prior ?? vault.saveWiki(project, null, adr.markdown, { page: adr.page, folder, title: adr.title });
    supersedeWikiAdrs(vault, project, adr.event, { ...saved, page: adr.page });
  }
  const markdown = buildIndex(vault.wikiPageLinks(project, folder));
  const oldPath = from.slice(0, -3);
  const aliases = [oldPath, oldPath.slice(project.domain.length + 1), path.posix.basename(oldPath)];
  const saved = vault.saveWiki(project, base.note, markdown, { aliases, rawBody: markdown });
  vault.finishWikiMove(project, saved, folder);
  return { migrated: true };
}
