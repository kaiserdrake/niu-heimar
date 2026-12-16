import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DomainName, NoteDomain } from './types.js';

export const VAULT_DOMAINS: DomainName[] = ['PERSONAL', 'WORK', 'EXTRAS'];
export const MAX_NOTE_BYTES = 1024 * 1024;
export const MAX_NOTE_FILES = 5000;

export function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/')) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function isDomain(value: unknown): value is DomainName {
  return typeof value === 'string' && (VAULT_DOMAINS as string[]).includes(value);
}

/** A hand-written domain: undefined when none is given, null when it is not one of ours. */
export function looseDomain(value: unknown): DomainName | null | undefined {
  if (value === undefined || value === null) return undefined;
  const name = String(value).trim().toUpperCase();
  if (!name) return undefined;
  return isDomain(name) ? name : null;
}

/** The domain comes from the path only; frontmatter can never override it. */
export function domainOfPath(rel: string): NoteDomain {
  const parts = rel.split('/');
  return parts.length > 1 && isDomain(parts[0]) ? parts[0] : 'UNASSIGNED';
}

export const ARCHIVE_FOLDER = 'Archive';

/** Archived state is the path: `<DOMAIN>/Archive/<original folder>/x.md`. */
export function isArchivedPath(rel: string | null | undefined): boolean {
  const parts = (rel ?? '').split('/');
  return parts.length > 2 && isDomain(parts[0]) && parts[1] === ARCHIVE_FOLDER;
}

export function archivedPath(rel: string): string {
  const [domain, ...rest] = rel.split('/');
  return [domain, ARCHIVE_FOLDER, ...rest].join('/');
}

export function restoredPath(rel: string): string {
  const [domain, , ...rest] = rel.split('/');
  return [domain, ...rest].join('/');
}

/** The restore name for the nth clash: `dir/Name.md` -> `dir/Name (1).md`. The one rule the hub and its preview share. */
export function numberedPath(rel: string, n: number): string {
  return `${rel.replace(/\.md$/i, '')} (${n}).md`;
}

/** An archived note keeps the folder it came from. */
export function folderOfPath(rel: string): string {
  const parts = (isArchivedPath(rel) ? restoredPath(rel) : rel).split('/').slice(0, -1);
  if (isDomain(parts[0])) return parts.slice(1).join('/') || 'Notes';
  return parts.join('/') || 'Unsorted';
}

/** One path segment that is safe to create (no separators, no dot files). */
export function safeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/^[-. ]+|[- .]+$/g, '')
    .slice(0, 100);
  return cleaned || fallback;
}

export class VaultPathError extends Error {}

/** All file access below the vault root. */
export class VaultFileStore {
  private readonly vaultDir: string;

  constructor(vaultDir?: string) {
    const raw = vaultDir ?? process.env.NIU_VAULT_DIR ?? '~/WORKSPACE/.vault';
    this.vaultDir = path.resolve(expandHome(raw));
  }

  public getVaultDir(): string {
    return this.vaultDir;
  }

  public ensureStructure(): void {
    for (const domain of VAULT_DOMAINS) {
      fs.mkdirSync(path.join(this.vaultDir, domain), { recursive: true });
    }
  }

  /** Vault-relative `/` path of an absolute path inside the vault, else null. */
  public relFromAbsolute(abs: string): string | null {
    const rel = path.relative(this.vaultDir, path.resolve(expandHome(abs)));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }

  /** Validates a relative note path and returns its absolute path. Only `.md`, no symlinks. */
  public resolve(rel: string): string {
    const parts = rel.split('/');
    if (
      !rel ||
      rel.includes('\0') ||
      rel.includes('\\') ||
      path.isAbsolute(rel) ||
      parts.some((p) => !p || p.startsWith('.'))
    ) {
      throw new VaultPathError(`Invalid vault path: ${rel}`);
    }
    if (!rel.toLowerCase().endsWith('.md')) throw new VaultPathError(`Not a Markdown file: ${rel}`);
    let current = this.vaultDir;
    for (const part of parts) {
      current = path.join(current, part);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(current);
      } catch {
        break;
      }
      if (stat.isSymbolicLink()) throw new VaultPathError(`Symlink in vault path: ${rel}`);
    }
    return path.join(this.vaultDir, ...parts);
  }

  public exists(rel: string): boolean {
    try {
      return fs.lstatSync(this.resolve(rel)).isFile();
    } catch {
      return false;
    }
  }

  /** Size of a regular note file, 0 when there is none. */
  public size(rel: string): number {
    try {
      const stat = fs.lstatSync(this.resolve(rel));
      return stat.isFile() ? stat.size : 0;
    } catch {
      return 0;
    }
  }

  /** In-place change of a file that is over the note limit, so `read`/`write` will not take it. */
  public patchLarge(rel: string, change: (raw: string) => string): void {
    if (this.size(rel) > 16 * MAX_NOTE_BYTES) return;
    const abs = this.resolve(rel);
    const raw = fs.readFileSync(abs, 'utf8');
    const next = change(raw);
    if (next === raw) return;
    this.replace(abs, next, () => true);
  }

  /** null when the file is missing, not a regular note, or too large. */
  public read(rel: string): { raw: string; sha: string; mtimeMs: number } | null {
    try {
      const abs = this.resolve(rel);
      const stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) return null;
      const raw = fs.readFileSync(abs, 'utf8');
      return { raw, sha: sha256(raw), mtimeMs: stat.mtimeMs };
    } catch {
      return null;
    }
  }

  /**
   * Temp file + rename. `expectedSha` is the content being replaced (null: the file must not exist);
   * returns false without writing when the disk no longer matches.
   */
  public write(rel: string, content: string, expectedSha: string | null): boolean {
    const abs = this.resolve(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    return this.replace(abs, content, () =>
      expectedSha === null ? !fs.existsSync(abs) : this.read(rel)?.sha === expectedSha
    );
  }

  private replace(abs: string, content: string, canReplace: () => boolean): boolean {
    const tmp = path.join(path.dirname(abs), `.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const mode = fs.lstatSync(abs, { throwIfNoEntry: false })?.mode;
    const fd = fs.openSync(tmp, 'wx', mode === undefined ? 0o666 : 0o600);
    try {
      try {
        fs.writeFileSync(fd, content, 'utf8');
        if (mode !== undefined) fs.fchmodSync(fd, mode & 0o777);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (!canReplace()) return false;
      fs.renameSync(tmp, abs);
      return true;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  /** A fresh private directory reserves the entire destination before rename. */
  public trash(rel: string, expectedSha?: string): string {
    const source = this.resolve(rel);
    const [domain, ...parts] = rel.split('/');
    if (!isDomain(domain) || !parts.length) throw new VaultPathError('Expected a domain note');
    const root = path.join(this.vaultDir, domain, '.trash');
    try {
      fs.mkdirSync(root, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (!fs.lstatSync(root).isDirectory()) throw new VaultPathError('Unsafe trash directory');
    }
    const batch = fs.mkdtempSync(path.join(root, 'deleted-'));
    const target = path.join(batch, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (expectedSha !== undefined && this.read(rel)?.sha !== expectedSha) {
      fs.rmSync(batch, { recursive: true });
      throw new VaultPathError('Note changed on disk');
    }
    fs.renameSync(source, target);
    return this.relFromAbsolute(target)!;
  }

  /**
   * Deletes one plain attachment (not a note) under a domain folder: a regular, singly-linked file
   * with no dot or symlink component. Returns false when there is nothing safe to delete.
   */
  public removeAttachment(rel: string): boolean {
    const parts = rel.split('/');
    if (!rel || rel.includes('\\') || rel.includes('\0') || parts.some((p) => !p || p.startsWith('.')) || !isDomain(parts[0])) return false;
    let current = this.vaultDir;
    try {
      for (const part of parts) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink()) return false;
      }
      const stat = fs.lstatSync(current);
      if (!stat.isFile() || stat.nlink !== 1) return false;
      fs.unlinkSync(current);
      return true;
    } catch {
      return false;
    }
  }

  /** Absolute path of a regular file inside a `<domain>/.trash/deleted-<batch>` folder, or null when it is not one. */
  private trashedFile(rel: string): string | null {
    const parts = rel.split('/');
    if (parts.length < 4 || !isDomain(parts[0]) || parts[1] !== '.trash' || !parts[2].startsWith('deleted-') ||
        rel.includes('\\') || rel.includes('\0') || parts.some((p) => !p || p === '.' || p === '..')) return null;
    let current = this.vaultDir;
    try {
      for (const part of parts) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink()) return null;
      }
      return fs.lstatSync(current).isFile() ? current : null;
    } catch {
      return null;
    }
  }

  /** Files that deleting `rel` may have left under its domain's trash, one per batch folder. */
  public trashCopies(rel: string): string[] {
    const [domain, ...rest] = rel.split('/');
    if (!isDomain(domain) || !rest.length) return [];
    const root = path.join(this.vaultDir, domain, '.trash');
    let batches: string[];
    try {
      if (!fs.lstatSync(root).isDirectory()) return [];
      batches = fs.readdirSync(root).filter((name) => name.startsWith('deleted-'));
    } catch {
      return [];
    }
    return batches.map((b) => [domain, '.trash', b, ...rest].join('/')).filter((r) => this.trashedFile(r));
  }

  public readTrashed(rel: string): string | null {
    const abs = this.trashedFile(rel);
    try {
      return abs && fs.statSync(abs).size <= MAX_NOTE_BYTES ? fs.readFileSync(abs, 'utf8') : null;
    } catch {
      return null;
    }
  }

  /** Deletes one trashed file, then its now-empty folders up to and including the batch directory. */
  public removeTrashed(rel: string): boolean {
    const abs = this.trashedFile(rel);
    if (!abs) return false;
    try {
      fs.unlinkSync(abs);
      const stop = path.join(this.vaultDir, ...rel.split('/').slice(0, 3));
      for (let dir = path.dirname(abs); dir.startsWith(stop); dir = path.dirname(dir)) {
        if (fs.readdirSync(dir).length) break;
        fs.rmdirSync(dir);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Atomically renames a settled note in the same vault filesystem. */
  public renameNote(from: string, to: string, expectedSha: string): boolean {
    const source = this.resolve(from);
    const target = this.resolve(to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (this.read(from)?.sha !== expectedSha ||
        fs.lstatSync(target, { throwIfNoEntry: false })) return false;
    try {
      fs.renameSync(source, target);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }

  /** Moves a note file without changing it. Returns false when `to` is already taken. */
  public move(from: string, to: string): boolean {
    const source = this.resolve(from);
    const target = this.resolve(to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      // Unlike rename, neither of these can replace an existing file.
      try {
        fs.linkSync(source, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err;
    }
    fs.unlinkSync(source);
    return true;
  }

  /** Every note below `start`, skipping dot entries and symlinks. */
  public walk(start = ''): { files: string[]; dirs: string[]; truncated: boolean } {
    const files: string[] = [];
    const dirs: string[] = [];
    let truncated = false;
    const visit = (rel: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(this.vaultDir, rel), { withFileTypes: true });
      } catch {
        // An unreadable directory must not look like "all of its notes were deleted".
        if (fs.existsSync(path.join(this.vaultDir, rel))) truncated = true;
        return;
      }
      dirs.push(rel);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue;
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) visit(child);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          if (files.length >= MAX_NOTE_FILES) truncated = true;
          else files.push(child);
        }
      }
    };
    visit(start);
    return { files, dirs, truncated };
  }
}
