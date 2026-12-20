import type { ParsedDiffFile, ParsedDiffLine } from './diffParser';

export type DiffCommentSide = 'new' | 'old' | 'file';
export type DiffCommentStatus = 'draft' | 'sent';
export type DiffAnchorState = 'attached' | 'shifted' | 'outdated' | 'resolved';

export interface DiffLineAnchor {
  filePath: string;
  side: DiffCommentSide;
  /** Inclusive 1-based line numbers on the anchored side (omitted when side === 'file'). */
  startLine?: number;
  endLine?: number;
  /** For mixed ranges spanning deleted + added lines, capture both ranges for display/formatting. */
  oldStartLine?: number;
  oldEndLine?: number;
  newStartLine?: number;
  newEndLine?: number;
  /** Hunk header line, e.g. "@@ -38,10 +38,14 @@ ..." */
  hunkHeader?: string;
  /** Exact raw diff lines captured at comment creation (including +/-/space prefix). */
  snippetLines: string[];
  /** 1-2 lines immediately before/after for re-anchoring disambiguation. */
  contextBefore?: string[];
  contextAfter?: string[];
  /** FNV-1a / short hash of normalized snippetLines for fast equality checks. */
  snippetHash: string;
}

export interface DiffComment {
  id: string;
  sessionId: string;
  anchor: DiffLineAnchor;
  body: string;
  status: DiffCommentStatus;
  createdAt: number;
  updatedAt: number;
  sentAt?: number;
  sentBatchId?: string;
}

/** Computed ephemerally on each diffText update; never persisted directly. */
export interface ResolvedDiffComment {
  comment: DiffComment;
  anchorState: DiffAnchorState;
  /** Index into ParsedDiffFile.lines beneath which this comment should render (-1 for file-level/outdated). */
  renderLineIndex: number;
  /** Current location for a successfully matched line range. */
  resolvedAnchor?: DiffLineAnchor;
}

export interface DiffCommentStore {
  loadSessionDiffComments(sessionId: string): DiffComment[];
  saveSessionDiffComments(sessionId: string, comments: DiffComment[]): void;
  pruneOrphanDiffComments(validSessionIds: Set<string> | string[]): void;
  countSessionDraftDiffComments(sessionId: string): number;
}

const prefix = 'niu:diff-comments:v1:';
const fallback = new Map<string, string>();
const limit = 200;
const listeners = new Map<string, Set<(comments: DiffComment[]) => void>>();

export function subscribeToSessionDiffComments(
  sessionId: string,
  listener: (comments: DiffComment[]) => void,
): () => void {
  const subscribers = listeners.get(sessionId) ?? new Set();
  subscribers.add(listener);
  listeners.set(sessionId, subscribers);
  listener(loadSessionDiffComments(sessionId));
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) listeners.delete(sessionId);
  };
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(line => typeof line === 'string');
}

export function loadSessionDiffComments(sessionId: string): DiffComment[] {
  if (!sessionId) return [];
  const key = prefix + sessionId;
  try {
    const raw = fallback.get(key) ?? localStorage.getItem(key);
    const data = raw && JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter((c: DiffComment) =>
      c?.sessionId === sessionId && typeof c.id === 'string' && typeof c.body === 'string' &&
      (c.status === 'draft' || c.status === 'sent') && typeof c.anchor?.filePath === 'string' &&
      ['old', 'new', 'file'].includes(c.anchor.side) && stringArray(c.anchor.snippetLines) &&
      typeof c.anchor.snippetHash === 'string' &&
      (c.anchor.contextBefore === undefined || stringArray(c.anchor.contextBefore)) &&
      (c.anchor.contextAfter === undefined || stringArray(c.anchor.contextAfter))
    ).slice(-limit);
  } catch {
    return [];
  }
}

export function saveSessionDiffComments(sessionId: string, comments: DiffComment[]): void {
  if (!sessionId) return;
  const key = prefix + sessionId;
  const scoped = comments.filter(c => c.sessionId === sessionId).slice(-limit);
  const raw = JSON.stringify(scoped);
  try {
    localStorage.setItem(key, raw);
    fallback.delete(key);
  } catch {
    // Shadow stale persisted data until the next successful save.
    fallback.set(key, raw);
  }
  listeners.get(sessionId)?.forEach(listener => listener(scoped));
}

export function pruneOrphanDiffComments(validSessionIds: Set<string> | string[]): void {
  const valid = new Set(validSessionIds);
  const orphan = (key: string) => key.startsWith(prefix) && !valid.has(key.slice(prefix.length));
  for (const key of fallback.keys()) if (orphan(key)) fallback.delete(key);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && orphan(key)) localStorage.removeItem(key);
    }
  } catch {
    // Storage may be disabled.
  }
}

export function countSessionDraftDiffComments(sessionId: string): number {
  return loadSessionDiffComments(sessionId).filter(c => c.status === 'draft').length;
}

export function computeSnippetHash(lines: string[]): string {
  const text = lines.join('\n').replace(/\r\n?/g, '\n');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildFileAnchor(file: ParsedDiffFile): DiffLineAnchor {
  return { filePath: file.filePath, side: 'file', snippetLines: [], snippetHash: computeSnippetHash([]) };
}

function marked(line: ParsedDiffLine): string {
  return (line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ') + line.text;
}

function context(file: ParsedDiffFile, index: number, step: 1 | -1): string[] {
  const result: string[] = [];
  for (let i = index + step; result.length < 2 && file.lines[i] && file.lines[i].kind !== 'hunk'; i += step) {
    result.push(marked(file.lines[i]));
  }
  return step === -1 ? result.reverse() : result;
}

export function buildAnchorFromSelection(file: ParsedDiffFile, startIdx: number, endIdx: number): DiffLineAnchor {
  if (file.isBinary || !Number.isInteger(startIdx) || !Number.isInteger(endIdx)) return buildFileAnchor(file);
  let start = Math.max(0, Math.min(startIdx, endIdx));
  let end = Math.min(file.lines.length - 1, Math.max(startIdx, endIdx));
  while (start <= end && file.lines[start].kind === 'hunk') start++;
  while (end >= start && file.lines[end].kind === 'hunk') end--;
  if (start > end) return buildFileAnchor(file);

  const rows = file.lines.slice(start, end + 1).filter(row => row.kind !== 'hunk');
  const added = rows.some(row => row.kind === 'add');
  const deleted = rows.some(row => row.kind === 'del');
  const side = deleted && !added ? 'old' : 'new';
  const old = rows.flatMap(row => row.oldLine ?? []);
  const next = rows.flatMap(row => row.newLine ?? []);
  const span = side === 'old' ? old : next;
  const snippetLines = rows.map(marked);
  return {
    filePath: file.filePath, side, startLine: span[0], endLine: span.at(-1),
    ...(added && deleted && {
      oldStartLine: old[0], oldEndLine: old.at(-1),
      newStartLine: next[0], newEndLine: next.at(-1),
    }),
    hunkHeader: rows[0].hunkHeader,
    snippetLines, snippetHash: computeSnippetHash(snippetLines),
    contextBefore: context(file, start, -1), contextAfter: context(file, end, 1),
  };
}

function overlap(saved: string[] = [], current: string[] = []): number {
  return saved.filter((line, i) => line === current[i]).length;
}

export function reanchorComments(comments: DiffComment[], files: ParsedDiffFile[]): ResolvedDiffComment[] {
  const byPath = new Map(files.map(file => [file.filePath, file]));
  // Skip hunk headers during matching, retaining original indices for rendering.
  const indices = new Map<ParsedDiffFile, number[]>();
  return comments.map((comment): ResolvedDiffComment => {
    const a = comment.anchor;
    const file = byPath.get(a.filePath);
    const missing: ResolvedDiffComment = {
      comment, renderLineIndex: -1,
      anchorState: !file && comment.status === 'sent' ? 'resolved' : 'outdated',
    };
    if (!file) return missing;
    if (a.side === 'file' || a.startLine == null) return { ...missing, anchorState: 'attached' };
    if (!a.snippetLines.length || computeSnippetHash(a.snippetLines) !== a.snippetHash) return missing;

    let rows = indices.get(file);
    if (!rows) {
      rows = file.lines.flatMap((line, i) => line.kind === 'hunk' ? [] : [i]);
      indices.set(file, rows);
    }
    let best = missing;
    let score = -1;
    let distance = Infinity;
    let ambiguous = false;
    for (let i = 0; i <= rows.length - a.snippetLines.length; i++) {
      const start = rows[i];
      const end = rows[i + a.snippetLines.length - 1];
      if (!a.snippetLines.every((line, j) => line === marked(file.lines[rows[i + j]]))) continue;
      const candidate = buildAnchorFromSelection(file, start, end);
      if (candidate.side !== a.side) continue;
      const proximity = Math.abs(candidate.startLine! - a.startLine!);
      const matches = overlap(a.contextBefore?.slice().reverse(), candidate.contextBefore?.reverse())
        + overlap(a.contextAfter, candidate.contextAfter);
      if (matches > score || (matches === score && proximity < distance)) {
        score = matches;
        distance = proximity;
        ambiguous = false;
        const sameSpan = candidate.startLine === a.startLine && candidate.endLine === a.endLine
          && candidate.oldStartLine === a.oldStartLine && candidate.oldEndLine === a.oldEndLine;
        best = {
          comment, anchorState: sameSpan ? 'attached' : 'shifted',
          renderLineIndex: end, resolvedAnchor: candidate,
        };
      } else if (matches === score && proximity === distance) {
        ambiguous = true;
      }
    }
    return ambiguous ? missing : best;
  });
}

function clean(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

function fence(text: string, minimum: number): string {
  let size = minimum;
  for (const match of text.matchAll(/`+/g)) size = Math.max(size, match[0].length + 1);
  return '`'.repeat(size);
}

function inline(text: string): string {
  text = text.replaceAll('\n', '\\n').replaceAll('\t', '\\t');
  const ticks = fence(text, 1);
  const pad = text.startsWith('`') || text.endsWith('`') || /^ .* $/.test(text) ? ' ' : '';
  return ticks + pad + text + pad + ticks;
}

function range(start: number, end?: number): string {
  return end == null || end === start ? `L${start}` : `L${start}-L${end}`;
}

function location(a: DiffLineAnchor): string {
  const path = clean(a.filePath);
  if (a.side === 'file' || a.startLine == null) return inline(path) + ' (file-level)';
  if (a.oldStartLine != null && a.newStartLine != null) {
    return `${inline(path)} (old ${range(a.oldStartLine, a.oldEndLine)} / new ${range(a.newStartLine, a.newEndLine)})`;
  }
  return inline(path + ':' + range(a.startLine, a.endLine)) + (a.side === 'old' ? ' (deleted)' : ' (new)');
}

export function formatDiffFeedbackMessage(
  comments: DiffComment[],
  files: ParsedDiffFile[],
  opts: { summary?: string; worktreeBranch?: string | null; resolvedMap?: Map<string, ResolvedDiffComment> } = {},
): { message: string; truncated: boolean; tooLongWarning: boolean } {
  const order = new Map(files.map((file, i) => [file.filePath, i]));
  const resolved = opts.resolvedMap ?? new Map(reanchorComments(comments, files).map(r => [r.comment.id, r]));
  const entries = comments.map(comment => {
    const index = order.get(comment.anchor.filePath) ?? files.length;
    const result = resolved.get(comment.id);
    const outdated = index === files.length || result?.anchorState === 'outdated' || result?.anchorState === 'resolved';
    const anchor = result?.resolvedAnchor ?? comment.anchor;
    return { comment, index, outdated, anchor };
  }).sort((a, b) => Number(a.outdated) - Number(b.outdated) || a.index - b.index ||
    (a.anchor.startLine ?? 0) - (b.anchor.startLine ?? 0));

  const count = new Set(comments.map(c => c.anchor.filePath)).size;
  const branch = opts.worktreeBranch ? ` (branch: ${clean(opts.worktreeBranch)})` : '';
  const header = `[Diff Review Feedback] ${comments.length} comment${comments.length === 1 ? '' : 's'} across ${count} file${count === 1 ? '' : 's'}${branch}`;
  let truncated = false;

  function render(cap: number): string {
    const blocks = [header];
    if (opts.summary?.trim()) blocks.push('Overall note: ' + clean(opts.summary));
    entries.forEach(({ comment, outdated, anchor }, i) => {
      const marker = `${i + 1}. `;
      const indent = ' '.repeat(marker.length);
      const lines = [marker + location(anchor)];
      if (outdated) lines.push('[Note: anchor line changed since comment was drafted]');
      if (anchor.hunkHeader) lines.push('Hunk: ' + inline(clean(anchor.hunkHeader)));
      let snippet = anchor.snippetLines;
      if (snippet.length > cap) {
        truncated = true;
        const head = cap === 16 ? 10 : 3;
        const tail = cap === 16 ? 4 : 2;
        snippet = [
          ...snippet.slice(0, head),
          `... (+${snippet.length - head - tail} lines omitted) ...`,
          ...snippet.slice(-tail),
        ];
      }
      if (snippet.length) {
        const code = clean(snippet.join('\n'));
        const ticks = fence(code, 3);
        lines.push(ticks + 'diff', code, ticks);
      }
      lines.push('Comment: ' + clean(comment.body));
      blocks.push(lines.join('\n').replaceAll('\n', '\n' + indent));
    });
    blocks.push('Please review and address the feedback above.');
    return blocks.join('\n\n');
  }

  let message = render(16);
  if (message.length > 16_000) message = render(6);
  return { message, truncated, tooLongWarning: message.length > 24_000 };
}
