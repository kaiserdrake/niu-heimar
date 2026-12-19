import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expandHome } from '../db.js';
import { checkFilePathGuard } from '../guard.js';
import type { ProjectConfig } from '../types.js';

const execFileAsync = promisify(execFile);

export interface StalenessResult {
  stale: boolean | 'unknown';
  commitsBehind: number | null;
  missingPaths?: string[];
  linesChanged?: number | null;
}

export type RemoteCommandRunner = (
  project: ProjectConfig,
  command: string,
  cwdOverride?: string,
) => Promise<{ stdout: string; exitCode: number }>;

export interface GitStalenessCacheOptions {
  getProject: (projectId: string) => ProjectConfig | undefined;
  runRemote?: RemoteCommandRunner;
  headTtlMs?: number;
  remoteTtlMs?: number;
  maxEntries?: number;
  gitTimeoutMs?: number;
  minLinesChanged?: number;
  remoteDebounceMs?: number;
}

interface HeadCacheEntry {
  sha: string;
  expiresAt: number;
}

interface RemoteCacheEntry {
  result: StalenessResult;
  expiresAt: number;
}

interface PendingRemoteItem {
  cacheKey: string;
  sourceCommit: string;
  pathspecs: string[];
}

const COMMIT_SHA_RE = /^[0-9a-fA-F]{4,64}$/;
const GLOB_CHAR_RE = /[*?[\]{}]/;
const DEFAULT_HEAD_TTL_MS = 10_000;
const DEFAULT_REMOTE_TTL_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_GIT_TIMEOUT_MS = 500;
const DEFAULT_REMOTE_DEBOUNCE_MS = 150;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function toGitPathspecs(paths: string[], cwd?: string) {
  const missingPaths: string[] = [];
  const specs: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== 'string') continue;
    const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!normalized) continue;
    // Validate against workspace escape / secret guards before passing to git.
    const guard = checkFilePathGuard(normalized);
    if (!guard.allowed) continue;
    if (cwd && !/[*?[{]/.test(normalized) && !fs.existsSync(path.join(cwd, normalized))) {
      missingPaths.push(raw);
    }
    specs.push(GLOB_CHAR_RE.test(normalized) ? `:(glob)${normalized}` : normalized);
  }
  return { pathspecs: specs, missingPaths };
}

export class GitStalenessCache {
  private readonly getProject: (projectId: string) => ProjectConfig | undefined;
  private readonly runRemote?: RemoteCommandRunner;
  private readonly headTtlMs: number;
  private readonly remoteTtlMs: number;
  private readonly maxEntries: number;
  private readonly minLinesChanged: number;
  private readonly gitTimeoutMs: number;
  private readonly remoteDebounceMs: number;

  private readonly headCache = new Map<string, HeadCacheEntry>();
  private readonly lru = new Map<string, StalenessResult>();
  private readonly remoteCache = new Map<string, RemoteCacheEntry>();
  private readonly pendingRemote = new Map<string, Map<string, PendingRemoteItem>>();
  private readonly remoteTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(options: GitStalenessCacheOptions) {
    this.getProject = options.getProject;
    this.runRemote = options.runRemote;
    this.headTtlMs = options.headTtlMs ?? DEFAULT_HEAD_TTL_MS;
    this.remoteTtlMs = options.remoteTtlMs ?? DEFAULT_REMOTE_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.minLinesChanged = options.minLinesChanged ?? 5;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
    this.remoteDebounceMs = options.remoteDebounceMs ?? DEFAULT_REMOTE_DEBOUNCE_MS;
  }

  public invalidateHead(projectId: string): void {
    this.headCache.delete(projectId);
  }

  public dispose(): void {
    for (const timer of this.remoteTimers.values()) clearTimeout(timer);
    this.remoteTimers.clear();
    this.pendingRemote.clear();
  }

  public async checkNote(
    projectId: string | null | undefined,
    sourceCommit: string | null | undefined,
    paths: string[],
  ): Promise<StalenessResult> {
    const project = projectId ? this.getProject(projectId) : undefined;
    const cwd = project?.type === 'local' ? expandHome(project.path) : undefined;
    // Working tree deletions can happen without a HEAD change or a source commit.
    if (cwd && !fs.existsSync(cwd)) return { stale: 'unknown', commitsBehind: null };
    const { pathspecs, missingPaths } = toGitPathspecs(paths, cwd);
    if (missingPaths.length) return { stale: true, commitsBehind: null, missingPaths };
    if (!sourceCommit || !paths.length) {
      return { stale: false, commitsBehind: null };
    }
    if (!project) {
      return { stale: 'unknown', commitsBehind: null };
    }
    if (!COMMIT_SHA_RE.test(sourceCommit.trim())) {
      return { stale: true, commitsBehind: null };
    }
    const commit = sourceCommit.trim();
    if (!pathspecs.length) {
      return { stale: 'unknown', commitsBehind: null };
    }

    const pathsHash = sha256(JSON.stringify(paths));
    if (project.type !== 'local') {
      return this.checkRemote(project, commit, pathsHash, pathspecs);
    }
    return this.checkLocal(project, commit, pathsHash, pathspecs);
  }

  public async checkMany(
    projectId: string,
    items: Array<{ id: string; sourceCommit?: string | null; paths: string[] }>,
  ): Promise<Record<string, StalenessResult>> {
    const out: Record<string, StalenessResult> = {};
    const results = await Promise.all(
      items.map(async (item) => ({
        id: item.id,
        result: await this.checkNote(projectId, item.sourceCommit, item.paths),
      })),
    );
    for (const entry of results) {
      out[entry.id] = entry.result;
    }
    return out;
  }

  private lruGet(key: string): StalenessResult | undefined {
    const existing = this.lru.get(key);
    if (!existing) return undefined;
    this.lru.delete(key);
    this.lru.set(key, existing);
    return existing;
  }

  private lruSet(key: string, value: StalenessResult): void {
    if (this.lru.has(key)) {
      this.lru.delete(key);
    } else if (this.lru.size >= this.maxEntries) {
      const oldest = this.lru.keys().next().value;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
    this.lru.set(key, value);
  }

  private async getLocalHead(project: ProjectConfig): Promise<string | null> {
    const now = Date.now();
    const cached = this.headCache.get(project.id);
    if (cached && cached.expiresAt > now) {
      return cached.sha;
    }
    const cwd = expandHome(project.path);
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd,
        timeout: this.gitTimeoutMs,
      });
      const sha = stdout.trim();
      if (!sha) return null;
      this.headCache.set(project.id, { sha, expiresAt: now + this.headTtlMs });
      return sha;
    } catch {
      return null;
    }
  }

  private async countLinesChanged(cwd: string, range: string, pathspecs: string[]): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync('git', ['diff', '--numstat', range, '--', ...pathspecs],
        { cwd, timeout: this.gitTimeoutMs });
      let total = 0;
      for (const line of stdout.split('\n')) {
        if (!line) continue;
        const counts = /^(\d+)\t(\d+)\t/.exec(line);
        if (!counts) return null; // Binary changes have no reliable line count.
        total += Number(counts[1]) + Number(counts[2]);
      }
      return total;
    } catch {
      return null;
    }
  }

  private async checkLocal(
    project: ProjectConfig,
    sourceCommit: string,
    pathsHash: string,
    pathspecs: string[],
  ): Promise<StalenessResult> {
    const headSha = await this.getLocalHead(project);
    if (!headSha) {
      return { stale: 'unknown', commitsBehind: null };
    }
    const cacheKey = `${project.id}:${headSha}:${sourceCommit}:${pathsHash}`;
    const cached = this.lruGet(cacheKey);
    if (cached) return cached;

    const cwd = expandHome(project.path);
    let result: StalenessResult;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['rev-list', '--count', `${sourceCommit}..HEAD`, '--', ...pathspecs],
        { cwd, timeout: this.gitTimeoutMs },
      );
      const count = Number.parseInt(stdout.trim(), 10);
      if (!Number.isFinite(count) || count < 0) {
        result = { stale: true, commitsBehind: null };
      } else if (count > 0) {
        const linesChanged = await this.countLinesChanged(cwd, `${sourceCommit}..HEAD`, pathspecs);
        result = {
          stale: linesChanged === null || linesChanged >= this.minLinesChanged,
          commitsBehind: count,
          linesChanged,
        };
      } else {
        result = { stale: false, commitsBehind: 0 };
      }
    } catch {
      result = { stale: true, commitsBehind: null };
    }

    this.lruSet(cacheKey, result);
    return result;
  }

  private checkRemote(
    project: ProjectConfig,
    sourceCommit: string,
    pathsHash: string,
    pathspecs: string[],
  ): StalenessResult {
    const cacheKey = `${project.id}:${sourceCommit}:${pathsHash}`;
    const now = Date.now();
    const cached = this.remoteCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }

    if (this.runRemote) {
      let bucket = this.pendingRemote.get(project.id);
      if (!bucket) {
        bucket = new Map();
        this.pendingRemote.set(project.id, bucket);
      }
      bucket.set(cacheKey, { cacheKey, sourceCommit, pathspecs });

      if (!this.remoteTimers.has(project.id)) {
        const timer = setTimeout(() => {
          this.remoteTimers.delete(project.id);
          void this.flushRemoteBatch(project);
        }, this.remoteDebounceMs);
        timer.unref?.();
        this.remoteTimers.set(project.id, timer);
      }
    }

    return { stale: 'unknown', commitsBehind: null };
  }

  private async flushRemoteBatch(project: ProjectConfig): Promise<void> {
    if (!this.runRemote) return;
    const bucket = this.pendingRemote.get(project.id);
    if (!bucket || bucket.size === 0) return;
    this.pendingRemote.delete(project.id);

    const items = [...bucket.values()];
    const lines = items.map((item) => {
      const quotedSpecs = item.pathspecs.map(shellQuote).join(' ');
      const range = shellQuote(`${item.sourceCommit}..HEAD`);
      const key = shellQuote(item.cacheKey);
      return `c=$(git rev-list --count ${range} -- ${quotedSpecs} 2>/dev/null) && printf '%s\\t%s\\n' ${key} "$c" || printf '%s\\tERR\\n' ${key}`;
    });

    try {
      const { stdout } = await this.runRemote(project, lines.join('\n'));
      const expiresAt = Date.now() + this.remoteTtlMs;
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const tab = line.indexOf('\t');
        if (tab <= 0) continue;
        const key = line.slice(0, tab);
        const value = line.slice(tab + 1).trim();
        if (value === 'ERR') {
          this.remoteCache.set(key, {
            result: { stale: true, commitsBehind: null },
            expiresAt,
          });
          continue;
        }
        const count = Number.parseInt(value, 10);
        if (!Number.isFinite(count) || count < 0) {
          this.remoteCache.set(key, {
            result: { stale: true, commitsBehind: null },
            expiresAt,
          });
        } else if (count > 0) {
          this.remoteCache.set(key, {
            result: { stale: true, commitsBehind: count },
            expiresAt,
          });
        } else {
          this.remoteCache.set(key, {
            result: { stale: false, commitsBehind: 0 },
            expiresAt,
          });
        }
      }
    } catch {
      // Fail-open on SSH errors; leave cache unpopulated so future checks retry.
    }
  }
}
