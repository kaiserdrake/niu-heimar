import path from 'node:path';
import type { NoteDetail } from './service.js';
import { isProjectProposalFolder } from './wikiLayout.js';

/** Tells the session waiting on a proposal that the user approved it. */

export interface ApprovalDeps {
  /** Active sessions that wrote the note, its owner first. */
  sessions: (noteId: string) => Array<{ id: string; title: string }>;
  /** The session's lead terminal, only when it is running and really belongs to that session. */
  lead: (sessionId: string) => Promise<{ address: string; blocked: boolean } | null>;
  send: (address: string, message: string) => Promise<boolean>;
  vaultDir: string;
  proposalEditPath?: (noteId: string) => string | undefined;
}

export function approvalMessage(note: NoteDetail, file: string): string {
  // The title is note content; keep it on one line so it cannot add its own lines to the message.
  const title = note.title.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 120);
  return (
    `[niu] The user approved the proposal "${title}" (v${note.version}). ` +
    `File: ${file}. Continue with the work that was waiting for this approval.`
  );
}

export type Verdict = 'rejected' | 'changes_requested';
export const FEEDBACK_MAX = 2000;

/** Feedback is user text typed into a terminal: one line, no control characters. */
export function cleanFeedback(text: unknown): string {
  return typeof text === 'string' ? text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, FEEDBACK_MAX) : '';
}

export function feedbackMessage(note: NoteDetail, file: string, verdict: Verdict, feedback: string, editPath?: string): string {
  const title = note.title.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 120);
  const what = verdict === 'rejected'
    ? `rejected the proposal "${title}" (v${note.version}). Do not implement it`
    : `requested changes to the proposal "${title}" (v${note.version})`;
  const revision = editPath ? `Revise at ${editPath} with the same note id, ${note.id}.`
    : isProjectProposalFolder(note.folder ?? '') ? `Revise proposal ${note.id} with the vault save tool.`
      : 'Revise the same file.';
  const next = verdict === 'rejected'
    ? 'If a replacement is wanted, pass this reason to the planner worker that wrote it (hc send, or delegate a new planner).'
    : `Pass this feedback to the planner worker that wrote the proposal (hc send, or delegate a new planner). ${revision} Do not implement until the user approves the new version.`;
  return `[niu] The user ${what}. File: ${file}. ` +
    (feedback ? `User feedback: ${feedback} ` : 'No details were given. ') + next;
}

async function reachLead(note: NoteDetail, deps: ApprovalDeps, done: string, build: (file: string) => string) {
  const owner = deps.sessions(note.id)[0];
  if (!owner) return `${done}. No active session to tell.`;
  const file = path.join(deps.vaultDir, note.relPath);
  // A file name with control characters would be typed into the terminal as extra input.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(file)) {
    return `${done}, but the file name has control characters, so "${owner.title}" was not told. Rename it.`;
  }
  const lead = await deps.lead(owner.id);
  if (!lead) return `${done}. "${owner.title}" has no running lead; tell it once it is open.`;
  // Typing into a permission prompt could answer it.
  if (lead.blocked) return `${done}. The lead of "${owner.title}" is waiting on a prompt, so answer it, then tell it.`;
  if (await deps.send(lead.address, build(file))) return `${done}. Told the lead of "${owner.title}".`;
  return `${done}, but the message to "${owner.title}" may not have arrived. Check its terminal.`;
}

/**
 * Returns what to tell the user. Only the owning session is messaged: handing the work to another one
 * because the owner is busy could have the wrong session, or two sessions, implement the proposal.
 */
export async function notifyApproval(note: NoteDetail, deps: ApprovalDeps): Promise<string> {
  const msg = await reachLead(note, deps, 'Approved', file => approvalMessage(note, file));
  return msg.replace(/^Approved\. Told the lead of (".*")\.$/, 'Told the lead of $1 to continue.');
}

export function notifyFeedback(note: NoteDetail, verdict: Verdict, feedback: string, deps: ApprovalDeps): Promise<string> {
  const editPath = deps.proposalEditPath?.(note.id);
  const safePath = editPath && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(editPath) ? path.join(deps.vaultDir, editPath) : undefined;
  return reachLead(note, deps, verdict === 'rejected' ? 'Rejected' : 'Changes requested',
    file => feedbackMessage(note, file, verdict, feedback, safePath));
}
