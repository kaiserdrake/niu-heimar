import { createHash } from 'node:crypto';
import type { HubDatabase } from '../db.js';
import { isArchivedPath } from '../vaultfs.js';

export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

export interface ParsedSection {
  ordinal: number;
  level: 2 | 3;
  heading: string;
  parent_heading: string | null;
  heading_path: string;
  byte_start: number;
  byte_end: number;
  token_est: number;
}

export function parseMarkdownSections(markdown: string): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let h2: ParsedSection | undefined;
  let h3: ParsedSection | undefined;
  let fence: string | undefined;
  let offset = 0;

  function finish(section: ParsedSection | undefined, end: number): void {
    if (!section) return;
    section.byte_end = end;
    section.token_est = Math.ceil((end - section.byte_start) / 4);
  }

  // Count the original line terminators, including both bytes of CRLF.
  for (const match of markdown.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const start = offset;
    offset += Buffer.byteLength(match[0], 'utf8');
    const line = match[1];
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    const header = /^(#{2,3})[ \t]+(.+)$/.exec(line);
    if (!header) continue;
    const heading = header[2].trim();
    if (!heading) continue;
    const level = header[1] === '##' ? 2 : 3;
    finish(h3, start);
    h3 = undefined;
    if (level === 2) finish(h2, start);
    const parent = level === 3 ? h2?.heading ?? null : null;
    const section: ParsedSection = {
      ordinal: sections.length, level, heading, parent_heading: parent,
      heading_path: parent ? `${parent} > ${heading}` : heading,
      byte_start: start, byte_end: 0, token_est: 0,
    };
    sections.push(section);
    if (level === 2) h2 = section;
    else h3 = section;
  }
  finish(h3, offset);
  finish(h2, offset);
  return sections;
}

export function computeHeaderHash(title: string, summary: string, headings: string[]): string {
  return createHash('sha256').update(title + '\n' + summary + '\n' + headings.join('\n')).digest('hex');
}

export function shouldExcludeFromFts(relPath: string, deletedAt?: string | null): boolean {
  return deletedAt != null || isArchivedPath(relPath) ||
    /^(?:[^/]+\/)?Wiki\/Projects\/[^/]+\/(?:log|_index)\.md$/i.test(relPath);
}

// Savepoints also work inside VaultService's write transaction.
function atomically(db: HubDatabase, action: () => void): void {
  db.db.exec('SAVEPOINT memory_index');
  try {
    action();
    db.db.exec('RELEASE memory_index');
  } catch (error) {
    db.db.exec('ROLLBACK TO memory_index; RELEASE memory_index');
    throw error;
  }
}

export function syncNoteMemoryIndex(
  db: HubDatabase,
  note: { id: string; rel_path: string; title: string; summary?: string; markdown: string; deleted_at?: string | null },
  options?: { bodyChanged?: boolean },
): { headerHash: string; sections: ParsedSection[] } {
  const cached = options?.bodyChanged === false ? db.listNoteSections(note.id) : [];
  const sections = cached.length ? cached : parseMarkdownSections(note.markdown);
  const headings = sections.map((section) => section.heading);
  const summary = note.summary ?? '';
  const headerHash = computeHeaderHash(note.title, summary, headings);
  atomically(db, () => {
    if (!cached.length) db.replaceNoteSections(note.id, sections);
    if (shouldExcludeFromFts(note.rel_path, note.deleted_at)) db.deleteNoteFts(note.id);
    else db.upsertNoteFts(note.id, { title: note.title, summary, headings: headings.join('\n'), body: note.markdown });
  });
  return { headerHash, sections };
}

export function removeNoteMemoryIndex(db: HubDatabase, noteId: string): void {
  atomically(db, () => {
    db.deleteNoteFts(noteId);
    db.replaceNoteSections(noteId, []);
  });
}

export function backfillMemoryIndex(db: HubDatabase): void {
  atomically(db, () => {
    const update = db.db.prepare('UPDATE vault_notes SET header_hash = ? WHERE id = ?');
    for (const note of db.listVaultNotes()) {
      const { headerHash } = syncNoteMemoryIndex(db, { ...note, rel_path: note.rel_path ?? '' });
      update.run(headerHash, note.id);
    }
  });
}
