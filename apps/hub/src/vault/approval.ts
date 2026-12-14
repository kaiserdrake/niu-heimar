import path from 'node:path';
import type { NoteDetail } from './service.js';

/** Tells the session waiting on a proposal that the user approved it. */

export interface ApprovalDeps {
  /** Active sessions that wrote the note, its owner first. */
  sessions: (noteId: string) => Array<{ id: string; title: string }>;
  /** The session's lead terminal, only when it is running and really belongs to that session. */
  lead: (sessionId: string) => Promise<{ address: string; blocked: boolean } | null>;
  send: (address: string, message: string) => Promise<boolean>;
  vaultDir: string;
}

export function approvalMessage(note: NoteDetail, file: string): string {
  // The title is note content; keep it on one line so it cannot add its own lines to the message.
  const title = note.title.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 120);
  return (
    `[niu] The user approved the proposal "${title}" (v${note.version}). ` +
    `File: ${file}. Continue with the work that was waiting for this approval.`
  );
}

/**
 * Returns what to tell the user. Only the owning session is messaged: handing the work to another one
 * because the owner is busy could have the wrong session, or two sessions, implement the proposal.
 */
export async function notifyApproval(note: NoteDetail, deps: ApprovalDeps): Promise<string> {
  const owner = deps.sessions(note.id)[0];
  if (!owner) return 'Approved. No active session to tell.';
  const file = path.join(deps.vaultDir, note.relPath);
  // A file name with control characters would be typed into the terminal as extra input.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(file)) {
    return `Approved, but the file name has control characters, so "${owner.title}" was not told. Rename it.`;
  }
  const lead = await deps.lead(owner.id);
  if (!lead) return `Approved. "${owner.title}" has no running lead; tell it to continue once it is open.`;
  // Typing into a permission prompt could answer it.
  if (lead.blocked) {
    return `Approved. The lead of "${owner.title}" is waiting on a prompt, so answer it, then tell it to continue.`;
  }
  if (await deps.send(lead.address, approvalMessage(note, file))) return `Told the lead of "${owner.title}" to continue.`;
  return `Approved, but the message to "${owner.title}" may not have arrived. Check its terminal.`;
}
