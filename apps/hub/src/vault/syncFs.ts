/**
 * Vault file access for the git sync.
 *
 * Every folder is opened without following symlinks and then addressed through `/proc/self/fd`, so a
 * parent swapped for a symlink by another process cannot redirect a read or write. Linux only.
 *
 * Incoming changes are applied as one transaction: new contents are staged first, originals are moved
 * aside rather than overwritten, and a failure (or, through the journal, a crash) puts them back.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Larger files are neither committed nor applied; GitHub rejects very large blobs anyway. */
export const MAX_SYNC_BYTES = 25 * 1024 * 1024;

const FOLDER = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
const FILE = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

/** The disk moved under the sync; the whole cycle is run again. */
export class Changed extends Error {
  constructor(rel: string) {
    super(`${rel} changed during the sync or cannot be replaced; it will be tried again`);
  }
}

export interface Operation {
  /** Vault-relative target. */
  rel: string;
  /** Where the original is moved to. Absent when the file is new. */
  keep?: string;
  /** Where the new content waits. Absent for a removal. */
  staged?: string;
  before?: string;
  after?: string;
}

export interface Plan {
  ops: Operation[];
  /** Folders that are only empty shells by the time a file takes their place. */
  folders: string[];
}

export function blobId(content: Buffer): string {
  return crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/** `name.conflict-<tag>.ext` beside `rel`, the name cut short enough for the filesystem. */
export function conflictName(rel: string, tag: string, n = 1): string {
  const base = path.posix.basename(rel);
  let ext = path.posix.extname(base);
  if (Buffer.byteLength(ext) > 32) ext = '';
  const suffix = `.conflict-${tag}${n > 1 ? `-${n}` : ''}${ext}`;
  const stem = [...base.slice(0, base.length - ext.length)];
  while (Buffer.byteLength(stem.join('') + suffix) > 255) stem.pop();
  return path.posix.join(path.posix.dirname(rel), stem.join('') + suffix);
}

const at = (fd: number, name: string) => `/proc/self/fd/${fd}/${name}`;
const code = (err: unknown) => (err as NodeJS.ErrnoException).code;

function openFolder(parent: number, name: string): number {
  try {
    return fs.openSync(at(parent, name), FOLDER);
  } catch (err) {
    // O_DIRECTORY reports a symlink as "not a directory", which would read as "nothing there".
    if (fs.lstatSync(at(parent, name), { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw Object.assign(new Error(`Symlink in the vault at ${name}`), { code: 'ELOOP' });
    }
    throw err;
  }
}

export class VaultDisk {
  constructor(private readonly root: string) {}

  /** Runs `task` with a safe path to `rel`, whose parents are opened one by one. */
  private inParent<T>(rel: string, create: boolean, task: (target: string) => T): T {
    const parts = rel.split('/');
    const name = parts.pop()!;
    if ([...parts, name].some(part => !part || part === '.' || part === '..')) throw new Error(`Refusing path ${rel}`);
    let fd = fs.openSync(this.root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try {
      for (const part of parts) {
        if (create) {
          try {
            fs.mkdirSync(at(fd, part), part === '.trash' ? 0o700 : 0o777);
          } catch (err) {
            if (code(err) !== 'EEXIST') throw err;
          }
        }
        const next = openFolder(fd, part);
        fs.closeSync(fd);
        fd = next;
      }
      return task(at(fd, name));
    } finally {
      fs.closeSync(fd);
    }
  }

  private stat(rel: string): fs.Stats | undefined {
    try {
      return this.inParent(rel, false, target => fs.lstatSync(target, { throwIfNoEntry: false }));
    } catch (err) {
      if (code(err) === 'ENOENT' || code(err) === 'ENOTDIR') return undefined;
      throw err;
    }
  }

  /** null: nothing there. 'dir': a folder. 'skip': something that must be left alone. */
  read(rel: string): Buffer | null | 'dir' | 'skip' {
    try {
      return this.inParent(rel, false, target => {
        const fd = fs.openSync(target, FILE);
        try {
          const stat = fs.fstatSync(fd);
          if (stat.isDirectory()) return 'dir';
          // A hard link could carry a file from outside the vault into the repository.
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SYNC_BYTES) return 'skip';
          return fs.readFileSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      });
    } catch (err) {
      return code(err) === 'ENOENT' || code(err) === 'ENOTDIR' ? null : 'skip';
    }
  }

  private hash(rel: string): string | undefined {
    const content = this.read(rel);
    return Buffer.isBuffer(content) ? blobId(content) : undefined;
  }

  /** Every entry below a folder of the vault, without ever following a symlink. */
  list(rel: string, skip: (name: string) => boolean): Array<{ rel: string; stat: fs.Stats }> {
    const found: Array<{ rel: string; stat: fs.Stats }> = [];
    const visit = (fd: number, prefix: string) => {
      for (const name of fs.readdirSync(`/proc/self/fd/${fd}`)) {
        if (skip(name)) continue;
        const stat = fs.lstatSync(at(fd, name), { throwIfNoEntry: false });
        if (!stat) continue;
        if (!stat.isDirectory()) {
          found.push({ rel: `${prefix}/${name}`, stat });
          continue;
        }
        const child = openFolder(fd, name);
        try {
          visit(child, `${prefix}/${name}`);
        } finally {
          fs.closeSync(child);
        }
      }
    };
    this.inParent(rel, false, target => {
      const fd = fs.openSync(target, FOLDER);
      try {
        visit(fd, rel);
      } finally {
        fs.closeSync(fd);
      }
    });
    return found;
  }

  rename(from: string, to: string): void {
    this.inParent(from, false, source => this.inParent(to, true, target => fs.renameSync(source, target)));
  }

  /** Never replaces: throws EEXIST when `to` is taken. */
  link(from: string, to: string): void {
    this.inParent(from, false, source => this.inParent(to, true, target => fs.linkSync(source, target)));
  }

  unlink(rel: string): void {
    try {
      this.inParent(rel, false, target => fs.unlinkSync(target));
    } catch (err) {
      if (code(err) !== 'ENOENT' && code(err) !== 'ENOTDIR') throw err;
    }
  }

  /** Writes a new file, taking the mode of `like` when that exists. */
  stage(rel: string, content: Buffer, like: string): void {
    const mode = this.stat(like)?.mode;
    this.inParent(rel, true, target => {
      fs.writeFileSync(target, content, { flag: 'wx', flush: true });
      if (mode !== undefined) fs.chmodSync(target, mode & 0o777);
    });
  }

  /** `rel` and every folder below it, parents first. */
  folders(rel: string): string[] {
    const found = [rel];
    for (let i = 0; i < found.length; i++) {
      for (const name of this.inParent(found[i], false, target => fs.readdirSync(target))) {
        const child = `${found[i]}/${name}`;
        if (this.stat(child)?.isDirectory()) found.push(child);
      }
    }
    return found;
  }

  /** Removes the folders under and including `rel` that hold no file. */
  private prune(rel: string): void {
    for (const folder of this.folders(rel).reverse()) {
      try {
        this.inParent(folder, false, target => fs.rmdirSync(target));
      } catch (err) {
        if (code(err) !== 'ENOTEMPTY') throw err;
      }
    }
  }

  private move(op: Operation): void {
    try {
      this.rename(op.rel, op.keep!);
    } catch (err) {
      if (code(err) === 'ENOENT') throw new Changed(op.rel);
      throw err;
    }
    // Checked after the move: whatever is aside now is exactly what would have been lost.
    if (this.hash(op.keep!) !== op.before) throw new Changed(op.rel);
  }

  private place(op: Operation): void {
    try {
      this.link(op.staged!, op.rel);
    } catch (err) {
      if (code(err) === 'EEXIST') throw new Changed(op.rel);
      throw err;
    }
  }

  /** Removals first, so a file can give way to a folder and the other way round. */
  execute(plan: Plan): void {
    for (const op of plan.ops) if (!op.staged) this.move(op);
    // rmdir refuses a folder that has gained a file since it was checked.
    for (const folder of [...plan.folders].reverse()) this.inParent(folder, false, target => fs.rmdirSync(target));
    for (const op of plan.ops) {
      if (!op.staged) continue;
      if (op.keep) this.move(op);
      this.place(op);
    }
  }

  /**
   * Puts everything back. Safe on a transaction that stopped anywhere, or never started. Every step is
   * tried; a failure is thrown at the end so the journal is kept and the rest is tried again.
   */
  rollback(plan: Plan): void {
    let failure: unknown;
    const attempt = (step: () => void) => {
      try {
        step();
      } catch (err) {
        failure ??= err;
      }
    };
    const ops = [...plan.ops].reverse();
    for (const op of ops) {
      if (!op.staged) continue;
      attempt(() => {
        // Ours only if it is still the very file we linked there, unchanged.
        const placed = this.stat(op.rel);
        const ours = placed !== undefined && placed.ino === this.stat(op.staged!)?.ino;
        this.unlink(op.staged!);
        if (ours && this.hash(op.rel) === op.after) this.unlink(op.rel);
      });
    }
    for (const folder of plan.folders) attempt(() => this.inParent(`${folder}/x`, true, () => {}));
    for (const op of ops) {
      attempt(() => {
        if (!op.keep || !this.stat(op.keep)) return;
        // A folder made where the file was.
        if (this.stat(op.rel)?.isDirectory()) this.prune(op.rel);
        this.restore(op.keep, op.rel, op.before);
      });
    }
    if (failure) throw failure;
  }

  /**
   * Returns a moved-aside file. If something new has its name, ours is dropped when unchanged (git has
   * it) and otherwise kept beside it. Returns where it went, if anywhere.
   */
  restore(keep: string, rel: string, before: string | undefined): string | undefined {
    const unchanged = this.hash(keep) === before;
    const tag = `late-${(this.hash(keep) ?? '').slice(0, 7)}`;
    for (let n = 0; n < 100; n++) {
      const target = n === 0 ? rel : conflictName(rel, tag, n);
      try {
        this.link(keep, target);
        this.unlink(keep);
        return target;
      } catch (err) {
        if (code(err) !== 'EEXIST') throw err;
        // Dropped only for a newer file of that name, never because a folder is in the way.
        if (unchanged && this.stat(target)?.isFile()) {
          this.unlink(keep);
          return undefined;
        }
      }
    }
    return undefined;
  }

  discardStaged(plan: Plan): void {
    for (const op of plan.ops) if (op.staged) this.unlink(op.staged);
  }
}
