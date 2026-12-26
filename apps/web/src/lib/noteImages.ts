import type { NoteDomain, NoteSummary } from './vaultApi';

export const attachmentRef = /\.(?:png|jpe?g|gif|webp|heic|heif|pdf|mp4|mov|mp3|m4a|wav)$/i;

/** The vault path a relative link in the note at `relPath` names; undefined outside the vault. */
function linkedPath(relPath: string, target: string): string | undefined {
  const parts = relPath.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return;
    } else if (part.startsWith('.') && part !== '.') return;
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export function noteImages(domain: NoteDomain, relPath = '') {
  return {
    allowExternalImages: domain === 'PERSONAL' || domain === 'EXTRAS',
    resolveImage(src: string, wiki = false) {
      if (domain === 'UNASSIGNED' || /^(?:[a-z][\w+.-]*:|\/)|\\/i.test(src)) return null;
      if (!wiki) {
        try { src = decodeURIComponent(src); } catch { return null; }
        if (!/(?:^|\/)Assets\//.test(src)) return null;
      }
      const file = src.split('/').pop()!;
      if (!attachmentRef.test(file) || file.startsWith('.')) return null;
      const params = new URLSearchParams();
      if (relPath) params.set('folder', relPath.split('/').slice(1, -1).join('/'));
      // Keep the directory a relative link names: two Assets folders can hold the same file name.
      const source = !wiki && relPath ? linkedPath(relPath, src) : undefined;
      if (source?.startsWith(domain + '/')) params.set('source', source);
      if (wiki && src.includes('/')) {
        if (src.split('/').some(part => !part || part.startsWith('.'))) return null;
        if (/^(PERSONAL|WORK|EXTRAS)\//.test(src) && !src.startsWith(domain + '/')) return null;
        params.set('source', src);
      }
      return `/api/vault/assets/${domain}/${encodeURIComponent(file)}` + (params.size ? '?' + params : '');
    },
  };
}

export function noteStem(note: Pick<NoteSummary, 'relPath'>) {
  return note.relPath.split('/').pop()!.replace(/\.md$/i, '');
}

export const isWikiRoot = (folder: string) => /^wiki$/i.test(folder);
/** `Wiki/Projects/<project>/notes` holds ordinary notes, not wiki pages. Mirrors the hub. */
export const isProjectNotesFolder = (folder: string) => /^Wiki\/Projects\/[^/]+\/notes(?:\/|$)/i.test(folder);
export const isProtectedWikiFolder = (folder: string) =>
  /^wiki(?:\/projects(?:\/|$)|$)/i.test(folder) && !isProjectNotesFolder(folder);

export const isProjectProposalPath = (relPath: string) =>
  /^(?:PERSONAL|WORK|EXTRAS)\/(?:Archive\/)?Wiki\/Projects\/[^/]+\/proposals\//i.test(relPath);

type NoteLocation = Pick<NoteSummary, 'author' | 'relPath'> & Partial<Pick<NoteSummary, 'isProposal'>>;

export function isWikiNote(note: NoteLocation): boolean {
  const folder = /^(?:PERSONAL|WORK|EXTRAS)\/(?:Archive\/)?(.+)\/[^/]+$/.exec(note.relPath)?.[1];
  return !note.isProposal && !isProjectProposalPath(note.relPath) &&
    (note.author === 'wiki-curator' || (folder !== undefined && isProtectedWikiFolder(folder)));
}

export function noteLink(note: NoteLocation & Pick<NoteSummary, 'id' | 'title'>) {
  const target = note.isProposal || isProjectProposalPath(note.relPath) || isWikiNote(note) ? note.id : noteStem(note);
  return `[[${target}|${note.title.replace(/[\[\]|\r\n]/g, ' ')}]]`;
}

/** The note a `[[target]]` points at: by id, then title, then file name. */
export function resolveWikilink(target: string, notes: NoteSummary[]): NoteSummary | undefined {
  const lower = target.trim().replace(/\.md$/i, '').toLowerCase();
  if (!lower) return undefined;
  const bare = (n: NoteSummary) => n.relPath.replace(/\.md$/i, '').toLowerCase();
  // A link written before the note was archived still names its old path.
  const paths = (n: NoteSummary) => (n.archived ? [bare(n), bare(n).replace('/archive/', '/')] : [bare(n)]);
  return (
    notes.find((n) => n.id.toLowerCase() === lower) ||
    notes.find((n) => n.title.toLowerCase() === lower) ||
    notes.find((n) => paths(n).some((path) => path === lower || path.endsWith(`/${lower}`))) ||
    notes.find((n) => n.aliases?.some((alias) => alias.toLowerCase() === lower))
  );
}
