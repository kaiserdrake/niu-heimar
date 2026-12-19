import { redactSecrets } from '../guard.js';
import type { MemoryStatus, MemoryType } from '../types.js';
import { estimateTokens } from './memoryIndexer.js';

export interface MemoryIndexInput {
  id: string;
  title: string;
  memory_type: MemoryType;
  memory_status?: MemoryStatus | null;
  paths_json?: string;
  summary?: string;
  updated_at?: string;
  hit_count?: number;
  last_accessed_at?: string | null;
  rel_path?: string | null;
}

export interface CompiledMemoryIndex {
  markdown: string;
  tokenEst: number;
  includedCount: number;
  omittedCount: number;
}

const MAX_INDEX_BYTES = 1600;

const GROUP_ORDER: Array<{ type: MemoryType; heading: string }> = [
  { type: 'invariant', heading: '## Invariants' },
  { type: 'gotcha', heading: '## Gotchas' },
  { type: 'module', heading: '## Modules' },
  { type: 'adr', heading: '## Active ADRs' },
  { type: 'spec', heading: '## Specs' },
];

const VALID_MEMORY_TYPES = new Set<MemoryType>(['invariant', 'gotcha', 'module', 'adr', 'spec']);

function isExcludedNote(note: MemoryIndexInput): boolean {
  const rel = note.rel_path?.replace(/\\/g, '/') ?? '';
  if (rel && /(?:^|\/)(?:_index|log|index)\.md$/i.test(rel)) return true;
  if (rel && /(?:^|\/)proposals\//i.test(rel)) return true;
  if (/(?:^|\/)(?:_index|log|index)$/i.test(note.id)) return true;
  if (/(?:^|\/)proposals\//i.test(note.id)) return true;
  return false;
}

function firstPathOf(pathsJson?: string): string | null {
  if (!pathsJson) return null;
  try {
    const parsed = JSON.parse(pathsJson);
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      if (typeof item === 'string') {
        const cleaned = item.replace(/[\r\n`]+/g, '').trim();
        if (cleaned) return cleaned;
      }
    }
  } catch {
    // ignore malformed paths_json
  }
  return null;
}

function cleanInline(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, ' ').trim();
}

function formatBullet(note: MemoryIndexInput): string {
  const title = cleanInline(redactSecrets(note.title || note.id)).replace(/\|/g, '/').replace(/\]\]/g, '');
  const firstPath = firstPathOf(note.paths_json);
  const pathPart = firstPath ? ` (\`${firstPath}\`)` : '';
  const rawSummary = note.summary ? cleanInline(redactSecrets(note.summary)) : '';
  const summaryPart = rawSummary ? `: ${rawSummary}` : '';
  return `- [[${note.id}|${title}]]${pathPart}${summaryPart}`;
}

function compareNotes(a: MemoryIndexInput, b: MemoryIndexInput): number {
  return (
    (b.hit_count ?? 0) - (a.hit_count ?? 0) ||
    (b.last_accessed_at ?? '').localeCompare(a.last_accessed_at ?? '') ||
    (b.updated_at ?? '').localeCompare(a.updated_at ?? '') ||
    a.id.localeCompare(b.id)
  );
}

function footerLine(omitted: number): string {
  return `- *(+${omitted} more active notes — query with \`vault_search\`)*`;
}

export function compileMemoryIndex(
  projectName: string,
  notes: MemoryIndexInput[],
): CompiledMemoryIndex {
  const safeProject = cleanInline(redactSecrets(projectName || 'Project'));
  const header = `# ${safeProject} · Memory Index\n\n<!-- generated: hub-memory-index; do not edit manually -->`;

  const eligible = notes.filter(
    (n) =>
      n.memory_status === 'active' &&
      VALID_MEMORY_TYPES.has(n.memory_type) &&
      !isExcludedNote(n),
  );

  const grouped = new Map<MemoryType, MemoryIndexInput[]>();
  for (const { type } of GROUP_ORDER) grouped.set(type, []);
  for (const note of eligible) grouped.get(note.memory_type)!.push(note);
  for (const list of grouped.values()) list.sort(compareNotes);

  // Build ordered candidate items: each item knows its group heading and formatted bullet.
  const ordered: Array<{ heading: string; bullet: string }> = [];
  for (const { type, heading } of GROUP_ORDER) {
    for (const note of grouped.get(type)!) {
      ordered.push({ heading, bullet: formatBullet(note) });
    }
  }

  const render = (items: Array<{ heading: string; bullet: string }>, omitted: number): string => {
    const parts: string[] = [header];
    let currentHeading = '';
    for (const item of items) {
      if (item.heading !== currentHeading) {
        parts.push(`\n\n${item.heading}`);
        currentHeading = item.heading;
      }
      parts.push(`\n${item.bullet}`);
    }
    if (omitted > 0) {
      parts.push(`\n\n${footerLine(omitted)}`);
    }
    return parts.join('');
  };

  const included: Array<{ heading: string; bullet: string }> = [];
  let omittedCount = 0;

  for (let i = 0; i < ordered.length; i++) {
    const candidate = [...included, ordered[i]];
    const remaining = ordered.length - candidate.length;
    const rendered = render(candidate, remaining);
    if (Buffer.byteLength(rendered, 'utf8') <= MAX_INDEX_BYTES) {
      included.push(ordered[i]);
    } else {
      omittedCount = ordered.length - included.length;
      break;
    }
  }

  // Final safety check: ensure rendered output with footer fits within MAX_INDEX_BYTES.
  let markdown = render(included, omittedCount);
  while (included.length > 0 && Buffer.byteLength(markdown, 'utf8') > MAX_INDEX_BYTES) {
    included.pop();
    omittedCount = ordered.length - included.length;
    markdown = render(included, omittedCount);
  }

  // If even the header + footer exceeds MAX_INDEX_BYTES (e.g. very long project name), hard-trim to byte cap.
  if (Buffer.byteLength(markdown, 'utf8') > MAX_INDEX_BYTES) {
    let trimmed = markdown;
    while (trimmed.length > 0 && Buffer.byteLength(trimmed, 'utf8') > MAX_INDEX_BYTES) {
      trimmed = trimmed.slice(0, -1);
    }
    markdown = trimmed;
  }

  return {
    markdown,
    tokenEst: estimateTokens(markdown),
    includedCount: included.length,
    omittedCount,
  };
}
