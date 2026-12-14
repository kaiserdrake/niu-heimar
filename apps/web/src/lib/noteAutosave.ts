import type { NoteSummary } from './vaultApi';

// Match the hub's vault/frontmatter.normalizeBody without changing the controlled textarea.
const normalizeBody = (text: string) => text.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
export const sameBody = (a: string, b: string) => a === b || normalizeBody(a) === normalizeBody(b);

type Version = { version: number; autosaveStamp?: string | null };

export const revisionKey = (note: Version) =>
  note.autosaveStamp ? `${note.version}.${note.autosaveStamp}` : String(note.version);

export const canCompare = (note: Version) => note.version > 1 || Boolean(note.autosaveStamp);

export function autosaveBlocked(
  doc: { note: Pick<NoteSummary, 'isProposal' | 'status' | 'archived' | 'conflict'>; incoming: unknown; deleted: boolean; replacement?: string },
  uploading: boolean
): string | null {
  if (doc.deleted) return 'Note deleted';
  if (doc.note.archived) return 'Note archived';
  if (doc.incoming || doc.note.conflict) return 'Resolve changes first';
  if (doc.note.isProposal && doc.note.status === 'approved') return 'Approved proposal';
  if (uploading) return 'Uploading images';
  if (doc.replacement === 'held') return 'Paused until you edit or save';
  return null;
}

/** React runs the returned cleanup on a new keystroke, a blocked state, or unmount. */
export function scheduleAutosave(save: () => void) {
  const timer = setTimeout(save, 1000);
  return () => clearTimeout(timer);
}
