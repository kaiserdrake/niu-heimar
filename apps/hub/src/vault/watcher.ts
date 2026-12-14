/**
 * One `fs.watch` per directory: on Linux this survives editors that replace files by rename, which
 * the built-in recursive watcher does not do reliably.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { VaultFileStore } from '../vaultfs.js';

const DEBOUNCE_MS = 300;

export class VaultWatcher {
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: VaultFileStore,
    private readonly onChange: (rels: string[], dirs: string[]) => void
  ) {}

  public start(): void {
    this.sync();
  }

  public stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.pending.clear();
  }

  /** Watches directories that appeared and drops the ones that are gone. */
  public sync(): string[] {
    const dirs = new Set(this.store.walk().dirs);
    for (const [rel, watcher] of this.watchers) {
      if (dirs.has(rel)) continue;
      watcher.close();
      this.watchers.delete(rel);
    }
    for (const rel of dirs) this.watch(rel);
    return [...dirs];
  }

  private watch(rel: string): void {
    if (this.watchers.has(rel)) return;
    try {
      const watcher = fs.watch(path.join(this.store.getVaultDir(), rel), (_event, name) => {
        if (!name || name.startsWith('.')) return;
        this.pending.add(rel ? `${rel}/${name}` : name);
        this.timer ??= setTimeout(() => this.flush(), DEBOUNCE_MS);
      });
      watcher.on('error', () => {
        watcher.close();
        this.watchers.delete(rel);
      });
      this.watchers.set(rel, watcher);
    } catch {
      // The periodic reconcile covers directories that cannot be watched.
    }
  }

  private flush(): void {
    this.timer = null;
    const changed = [...this.pending];
    this.pending.clear();
    this.onChange(changed, this.sync());
  }
}
