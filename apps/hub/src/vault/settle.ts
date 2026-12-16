import fs from 'node:fs';
import type { VaultFileStore } from '../vaultfs.js';

/** LiveSync truncates in place and can restore an old mtime. Observe size and
 * ctime too, including across the read, before trusting a snapshot. */
export class FileSettle {
  private seen = new Map<string, { signature: string; due: number }>();
  readonly pending = new Set<string>();

  constructor(private store: VaultFileStore, private now: () => number, private delay: number) {}

  private signature(rel: string) {
    const stat = fs.lstatSync(this.store.resolve(rel), { throwIfNoEntry: false });
    return stat?.isFile() ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/') : '';
  }

  forget(rel: string) {
    this.pending.delete(rel);
    this.seen.delete(rel);
  }

  consumeChange(rel: string) {
    const entry = this.seen.get(rel);
    if (!entry?.due) return false;
    entry.due = 0;
    return true;
  }

  accept(rel: string) {
    this.pending.delete(rel);
    this.seen.set(rel, { signature: this.signature(rel), due: 0 });
  }

  ready(rel: string) {
    if (!this.delay) return true;
    const signature = this.signature(rel);
    if (!signature) {
      this.forget(rel);
      return false;
    }
    const previous = this.seen.get(rel);
    if (previous?.signature !== signature) {
      this.seen.set(rel, { signature, due: this.now() + this.delay });
      this.pending.add(rel);
      return false;
    }
    if (previous.due > this.now()) return false;
    this.pending.delete(rel);
    return true;
  }

  due() {
    for (const rel of this.pending) if (this.seen.get(rel)!.due <= this.now()) return true;
    return false;
  }
}
