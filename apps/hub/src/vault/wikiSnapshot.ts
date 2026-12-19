import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { HubDatabase } from '../db.js';
import { redactSecrets } from '../guard.js';
import type { ResolvedTranscript } from '../transcriptResolver.js';
import { wikiTranscriptBlocks } from '../transcriptTailer.js';
import type { DomainName, ProjectConfig, SessionRecord } from '../types.js';
import { domainOfPath, isDomain, sha256 } from '../vaultfs.js';
import type { WikiApprovalEvent, WikiProjectEvent, WikiSessionEvent } from './wikiPage.js';

export interface ApprovalDecision {
  seq: number;
  note_id: string;
  domain: string;
  project_id: string | null;
  version: number;
  title: string;
  body_hash: string;
  decided_at: string;
}

export interface ApprovalSnapshot {
  domain: DomainName;
  projectId: string;
  event: WikiApprovalEvent;
  approvedText: string;
}

export function approvalSnapshot(db: HubDatabase, decision: ApprovalDecision): ApprovalSnapshot | null {
  if (!decision.project_id || !isDomain(decision.domain)) return null;
  const revisions = db.db.prepare(
    `SELECT markdown FROM vault_note_revisions WHERE note_id = ? AND version = ?
       AND substr(rel_path, 1, length(?) + 1) = ? || '/' ORDER BY id DESC`
  ).all(decision.note_id, decision.version, decision.domain, decision.domain) as Array<{ markdown: string }>;
  const revision = revisions.find(row => sha256(row.markdown) === decision.body_hash);
  if (!revision) return null;
  return {
    domain: decision.domain,
    projectId: decision.project_id,
    event: { noteId: decision.note_id, title: redactSecrets(decision.title), version: decision.version, decidedAt: decision.decided_at },
    approvedText: redactSecrets(revision.markdown),
  };
}

export interface WikiEvidence {
  source: string;
  text: string;
  at?: number;
  /** Branch/status/diffstat help interpret an event but do not establish activity. */
  contextOnly?: boolean;
}

export interface GitDelta {
  headCommit: string;
  touchedPaths: string[];
  diffStat: string;
  diffExcerpts: string;
}

export interface WorkSnapshot {
  domain: DomainName;
  projectId: string;
  event: WikiSessionEvent | WikiProjectEvent;
  description?: string;
  evidence: WikiEvidence[];
  partial: string[];
  gitDelta?: GitDelta;
}

export const SNAPSHOT_LIMIT = 2 * 1024 * 1024;
const TRANSCRIPT_LIMIT = 8 * 1024 * 1024;

export function cleanWikiEvidence(items: WikiEvidence[]): WikiEvidence[] {
  return items.map(item => ({
    ...item, source: redactSecrets(item.source), text: redactSecrets(item.text).trim(),
  })).filter(item => item.text);
}

export function wikiActivity(items: WikiEvidence[]): string[] {
  return [...new Set(items.filter(item => !item.contextOnly)
    .map(item => sha256(JSON.stringify([item.source, item.text]))))];
}

export function wikiNoteEvidence(db: HubDatabase, scope: { domain: DomainName; projectId: string; sessionId?: string }): WikiEvidence[] {
  const membership = scope.sessionId === undefined ? 'n.project_id = ?' :
    'EXISTS (SELECT 1 FROM vault_note_links l WHERE l.note_id = n.id AND l.session_id = ?)';
  const rows = db.db.prepare(`
    SELECT n.id, n.title, n.status, n.is_proposal, n.markdown, n.rel_path FROM vault_notes n
    WHERE n.domain = ? AND n.deleted_at IS NULL AND n.delete_pending IS NULL
      AND (n.author != 'wiki-curator' OR n.is_proposal = 1) AND ${membership}
    ORDER BY n.id
  `).all(scope.domain, scope.sessionId ?? scope.projectId) as Array<{
    id: string; title: string; status: string; is_proposal: number; markdown: string; rel_path: string | null;
  }>;
  return rows.filter(note => note.rel_path && domainOfPath(note.rel_path) === scope.domain).map(note => ({
    source: `${note.is_proposal ? 'Proposal' : 'Note'} ${note.id}`,
    text: `${note.title} (${note.status})\n${note.markdown}`,
  }));
}

export async function wikiTranscript(found: ResolvedTranscript, source: string): Promise<{ evidence: WikiEvidence[]; truncated: boolean }> {
  const file = await open(found.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let input: string;
  let truncated: boolean;
  try {
    const st = await file.stat();
    if (!st.isFile()) throw new Error('Expected a transcript file');
    truncated = st.size > TRANSCRIPT_LIMIT;
    const head = Buffer.alloc(Math.min(st.size, TRANSCRIPT_LIMIT));
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    input = head.subarray(0, bytesRead).toString('utf8');
    if (truncated) input = input.slice(0, input.lastIndexOf('\n') + 1);
  } finally {
    await file.close();
  }
  const evidence = wikiTranscriptBlocks(found.kind, input).flatMap(block =>
    block.kind === 'prompt'
      ? [{ source: `${source} · User prompt`, text: block.text ?? '', at: block.createdAt }]
      : (block.activities ?? []).filter(item => item.kind === 'text')
        .map(item => ({ source: `${source} · Agent reply`, text: item.detail ?? '', at: item.startedAt })));
  return { evidence, truncated };
}

export function limitWikiEvidence(evidence: WikiEvidence[], partial: string[]): WikiEvidence[] {
  const total = evidence.reduce((sum, item) => sum + item.text.length, 0);
  if (total <= SNAPSHOT_LIMIT) return evidence;
  partial.push('Context exceeded the snapshot size limit');
  // Keep the opening and the outcomes at the end, including the linked notes and Git context
  // that follow the conversation. The original ordering is preserved inside each selection.
  const head = SNAPSHOT_LIMIT / 2;
  const tail = total - head;
  let offset = 0;
  return evidence.flatMap(item => {
    const start = offset;
    offset += item.text.length;
    const prefix = start < head ? item.text.slice(0, head - start) : '';
    const suffix = offset > tail ? item.text.slice(Math.max(0, tail - start)) : '';
    return [prefix, suffix].filter(Boolean).map(text => ({ ...item, text }));
  });
}

export interface SessionCapture {
  snapshot: WorkSnapshot & { event: WikiSessionEvent };
  failed: boolean;
}

type CaptureSource = {
  label: string;
  read(publish: (evidence: WikiEvidence[], partial?: string, gitDelta?: GitDelta) => void, signal: AbortSignal): Promise<void>;
};

/** Each reader can publish completed work before a different source reaches the deadline. */
export async function captureWikiSession(
  session: SessionRecord, project: Pick<ProjectConfig, 'id' | 'domain'>, event: WikiSessionEvent,
  sources: CaptureSource[], timeout = 5_000,
): Promise<SessionCapture> {
  const evidence: WikiEvidence[] = [];
  const partial = new Set<string>();
  const pending = new Set(sources);
  let failed = false;
  let gitDelta: GitDelta | undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    await Promise.race([
      Promise.all(sources.map(async source => {
        try {
          await source.read((items, reason, delta) => {
            if (controller.signal.aborted) return;
            evidence.push(...items);
            if (reason) partial.add(reason);
            if (delta) gitDelta = delta;
          }, controller.signal);
        } catch {
          if (!controller.signal.aborted) {
            failed = true;
            partial.add(`Could not capture ${source.label}`);
          }
        } finally {
          if (!controller.signal.aborted) pending.delete(source);
        }
      })),
      new Promise<void>(resolve => controller.signal.addEventListener('abort', () => resolve(), { once: true })),
    ]);
  } finally {
    clearTimeout(timer);
  }
  for (const source of pending) partial.add(`Timed out capturing ${source.label}`);
  const reasons = [...partial];
  const ordered = evidence.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.source.localeCompare(b.source));
  return {
    failed: failed || pending.size > 0,
    snapshot: {
      domain: project.domain, projectId: project.id,
      event: { ...event, title: redactSecrets(session.title) },
      description: redactSecrets(session.description),
      evidence: limitWikiEvidence(cleanWikiEvidence(ordered), reasons), partial: [...new Set(reasons)],
      ...(gitDelta ? { gitDelta } : {}),
    },
  };
}
