/**
 * Pure helpers for the session file manager: path resolution/guarding, name
 * validation and parsers for `git status --porcelain=v2 -z` / `find -printf`.
 */
import path from 'node:path';
import { checkFilePathGuard } from './guard.js';
import type { FileEntry, FileStatusEntry, FileStatusKind } from './types.js';

export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_REQUEST_BYTES = 48 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_DIR_ENTRIES = 2000;
export const PROTECTED_PATHS_FILE = '.protected-paths';

export class FileMgrError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'FileMgrError';
  }
}

/** Validates a single path component (new folder or uploaded file name). */
export function validateName(name: unknown): string {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
    throw new FileMgrError(400, `Invalid name: ${JSON.stringify(name) ?? 'missing'}`);
  }
  if (Buffer.byteLength(name) > 255) throw new FileMgrError(400, 'Name is too long');
  return name;
}

export function parseProtectedGlobs(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** Why `rel` (already normalised, non-empty) may not be touched, or null. */
export function lockReason(rel: string, protectedGlobs: string[] = []): string | null {
  const segments = rel.split('/');
  if (segments.some((s) => s.toLowerCase() === '.git')) return '.git is protected';
  if (rel === PROTECTED_PATHS_FILE) return `${PROTECTED_PATHS_FILE} is protected`;
  // Every ancestor is checked too, so `.env.d/x.example` cannot slip through on its suffix.
  for (let i = 1; i <= segments.length; i += 1) {
    const guard = checkFilePathGuard(segments.slice(0, i).join('/'), protectedGlobs);
    if (!guard.allowed) return guard.reason || 'Protected path';
  }
  return null;
}

/**
 * The single resolver for caller-supplied paths: POSIX, relative to the space
 * root, `""` meaning the root itself. Symlink containment is enforced separately,
 * next to the filesystem operation.
 */
export function resolveSpacePath(rel: unknown, protectedGlobs: string[] = []): string {
  if (typeof rel !== 'string') throw new FileMgrError(400, 'path is required');
  if (rel.includes('\0') || rel.includes('\\')) throw new FileMgrError(400, 'Invalid characters in path');
  if (rel.startsWith('/')) throw new FileMgrError(400, 'Path must be relative to the space root');
  if (rel.split('/').includes('..')) throw new FileMgrError(400, 'Path may not contain ".."');
  let out = path.posix.normalize(rel || '.').replace(/\/+$/, '');
  if (out === '.') out = '';
  if (out) {
    const reason = lockReason(out, protectedGlobs);
    if (reason) throw new FileMgrError(403, reason, { reason });
  }
  return out;
}

/** `name (n).ext` candidate used by the `rename` conflict strategy. */
export function numberedName(name: string, n: number): string {
  const ext = path.posix.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

function statusKind(x: string, y: string): FileStatusKind {
  if (x === 'R' || y === 'R') return 'renamed';
  if (x === 'D' || y === 'D') return 'deleted';
  if (x === 'A' || y === 'A') return 'added';
  return 'modified';
}

/**
 * Parses `git status --porcelain=v2 -z`. Git reports paths relative to the repo
 * root; `prefix` (`git rev-parse --show-prefix`) rebases them onto the space root.
 */
export function parsePorcelainV2(output: string, prefix = ''): FileStatusEntry[] {
  const records = output.split('\0');
  const strip = (p: string) => (p.startsWith(prefix) ? p.slice(prefix.length) : null);
  /** The path is everything after `n` space-separated fields (it may contain spaces). */
  const after = (rec: string, n: number) => {
    let idx = 0;
    for (let i = 0; i < n; i += 1) idx = rec.indexOf(' ', idx) + 1;
    return rec.slice(idx);
  };

  const entries: FileStatusEntry[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const type = rec.slice(0, 2);
    const x = rec[2];
    const y = rec[3];
    if (type === '1 ') {
      const p = strip(after(rec, 8));
      if (p) entries.push({ path: p, x, y, kind: statusKind(x, y) });
    } else if (type === '2 ') {
      const p = strip(after(rec, 9));
      i += 1; // origPath is its own NUL-terminated field
      const orig = records[i] ?? '';
      if (p) entries.push({ path: p, x, y, kind: statusKind(x, y), origPath: strip(orig) ?? orig });
    } else if (type === 'u ') {
      const p = strip(after(rec, 10));
      if (p) entries.push({ path: p, x, y, kind: 'conflict' });
    } else if (type === '? ') {
      const p = strip(rec.slice(2));
      if (p) entries.push({ path: p, x: '?', y: '?', kind: 'untracked' });
    }
  }
  return entries;
}

/** Parses `find -printf '%y\t%s\t%T@\t%f\0'` records. */
export function parseFindOutput(output: string): FileEntry[] {
  const entries: FileEntry[] = [];
  for (const rec of output.split('\0')) {
    const m = /^(.)\t(\d+)\t(-?[\d.]+)\t([\s\S]+)$/.exec(rec);
    if (!m) continue;
    const type = m[1] === 'd' ? 'dir' : m[1] === 'l' ? 'symlink' : 'file';
    entries.push({
      name: m[4],
      type,
      ...(type === 'file' ? { size: Number(m[2]) } : {}),
      mtimeMs: Math.round(Number(m[3]) * 1000),
      ignored: false,
    });
  }
  return entries;
}

/** Folders first, then case-insensitive by name. */
export function compareEntries(a: FileEntry, b: FileEntry): number {
  if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.name < b.name ? -1 : 1);
}
