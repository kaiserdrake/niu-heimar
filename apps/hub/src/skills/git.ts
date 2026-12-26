import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets } from '../guard.js';
import type { SkillsGitAuthorConfig } from './config.js';
import { bumpSemVer, MAX_SKILL_FILE_BYTES, parseSkillMarkdown, serializeSkillMarkdown } from './format.js';

const execFileAsync = promisify(execFile);

export const GIT_SHA_REGEX = /^[a-f0-9]{7,40}$/;

export interface SkillConflictInfo {
  files: string[];
  backupBranch: string;
  localSha: string;
  remoteSha: string;
}

export interface SkillCommitEntry {
  sha: string;
  shortSha: string;
  date: string;
  author: string;
  subject: string;
  version: string | null;
}

export interface MetricsSkillEntry {
  runs: number;
  successes: number;
  lastUsedAt: string | null;
}

export interface MachineMetricsFile {
  schemaVersion: 1;
  machineId: string;
  updatedAt: string;
  skills: Record<string, MetricsSkillEntry>;
}

export class GitCommandError extends Error {
  public readonly stderr: string;
  public readonly stdout: string;
  public readonly code: number | string | null;

  constructor(message: string, stdout = '', stderr = '', code: number | string | null = null) {
    super(redactSecrets(message));
    this.name = 'GitCommandError';
    this.stdout = redactSecrets(stdout);
    this.stderr = redactSecrets(stderr);
    this.code = code;
  }
}

export function isAuthGitError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('authentication failed') ||
    msg.includes('could not read username') ||
    msg.includes('permission denied (publickey)') ||
    msg.includes('repository not found') ||
    msg.includes('invalid username or password') ||
    msg.includes('403')
  );
}

export function isNetworkGitError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('could not resolve host') ||
    msg.includes('failed to connect') ||
    msg.includes('connection timed out') ||
    msg.includes('network is unreachable') ||
    msg.includes('temporary failure in name resolution') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    msg.includes('econnreset') ||
    msg.includes('unable to access')
  );
}

export function isMissingRemoteRefError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes("couldn't find remote ref") ||
    msg.includes('could not find remote ref') ||
    msg.includes('no such ref')
  );
}

export function assertPathConfined(rootDir: string, targetPath: string): void {
  const realRoot = fs.realpathSync(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  // Check existing path or nearest existing ancestor for symlinks and confinement
  let probe = resolvedTarget;
  while (true) {
    try {
      const lstat = fs.lstatSync(probe);
      if (lstat.isSymbolicLink()) {
        throw new Error(`Refusing symlink path inside skills repository: ${probe}`);
      }
      const realProbe = fs.realpathSync(probe);
      if (realProbe !== realRoot && !realProbe.startsWith(`${realRoot}${path.sep}`)) {
        throw new Error(`Path escapes skills repository root: ${targetPath}`);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw new Error(`Path escapes skills repository root: ${targetPath}`);
        }
        probe = parent;
        continue;
      }
      throw err;
    }
  }

  // Also ensure the lexical relative path from the resolved root does not escape
  const rel = path.relative(path.resolve(rootDir), resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes skills repository root: ${targetPath}`);
  }
}

export function safeReadConfinedFile(
  rootDir: string,
  targetPath: string,
  maxBytes: number = MAX_SKILL_FILE_BYTES
): string {
  assertPathConfined(rootDir, targetPath);
  const stat = fs.statSync(targetPath);
  if (stat.size > maxBytes) {
    throw new Error(`File exceeds maximum allowed size of ${maxBytes} bytes (${stat.size} bytes): ${targetPath}`);
  }
  return fs.readFileSync(targetPath, 'utf8');
}

export function atomicWriteFile(absPath: string, content: string, rootDir?: string): void {
  if (rootDir) {
    assertPathConfined(rootDir, absPath);
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, absPath);
}

export function mergeMachineMetrics(
  ours: MachineMetricsFile,
  theirs: MachineMetricsFile
): MachineMetricsFile {
  const allSlugs = new Set([
    ...Object.keys(ours.skills ?? {}),
    ...Object.keys(theirs.skills ?? {}),
  ]);
  const sortedSlugs = [...allSlugs].sort();
  const mergedSkills: Record<string, MetricsSkillEntry> = {};

  for (const slug of sortedSlugs) {
    const a = ours.skills?.[slug];
    const b = theirs.skills?.[slug];
    const runs = Math.max(a?.runs ?? 0, b?.runs ?? 0);
    const successes = Math.max(a?.successes ?? 0, b?.successes ?? 0);
    let lastUsedAt: string | null = null;
    if (a?.lastUsedAt && b?.lastUsedAt) {
      lastUsedAt = a.lastUsedAt >= b.lastUsedAt ? a.lastUsedAt : b.lastUsedAt;
    } else {
      lastUsedAt = a?.lastUsedAt ?? b?.lastUsedAt ?? null;
    }
    mergedSkills[slug] = { runs, successes, lastUsedAt };
  }

  const updatedAt =
    ours.updatedAt >= theirs.updatedAt ? ours.updatedAt : theirs.updatedAt;

  return {
    schemaVersion: 1,
    machineId: ours.machineId || theirs.machineId,
    updatedAt: updatedAt || new Date().toISOString(),
    skills: mergedSkills,
  };
}

export class GitOpQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly lockFilePath: string;
  private readonly staleLockMs = 5 * 60 * 1000;

  constructor(localRepoPath: string) {
    this.lockFilePath = path.join(path.dirname(localRepoPath), '.niu-skills.lock');
  }

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(() => this.runWithLock(fn), () => this.runWithLock(fn));
    this.tail = next.catch(() => {});
    return next;
  }

  private async runWithLock<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireFileLock();
    try {
      return await fn();
    } finally {
      this.releaseFileLock();
    }
  }

  private async acquireFileLock(): Promise<void> {
    fs.mkdirSync(path.dirname(this.lockFilePath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 30_000;

    while (true) {
      if (await this.tryCreateLock()) return;

      if (this.breakStaleLock()) continue;

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for skills git lockfile: ${this.lockFilePath}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** Links a fully written file into place, so the lockfile is never visible without its owner. */
  private async tryCreateLock(): Promise<boolean> {
    const tmp = `${this.lockFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(tmp, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 });
      await fs.promises.link(tmp, this.lockFilePath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      return false;
    } finally {
      await fs.promises.rm(tmp, { force: true });
    }
  }

  /** Check and unlink stay synchronous so no other work in this process runs between them. */
  private breakStaleLock(): boolean {
    if (!this.isLockStale()) return false;
    try {
      fs.unlinkSync(this.lockFilePath);
      return true;
    } catch {
      // Another process beat us to it
      return false;
    }
  }

  private isLockStale(): boolean {
    try {
      const stat = fs.statSync(this.lockFilePath);
      if (Date.now() - stat.mtimeMs > this.staleLockMs) return true;
      const raw = JSON.parse(fs.readFileSync(this.lockFilePath, 'utf8')) as { pid?: number };
      if (typeof raw.pid === 'number' && raw.pid > 0 && raw.pid !== process.pid) {
        try {
          process.kill(raw.pid, 0);
          return false;
        } catch (err) {
          // EPERM means the process is alive under another user.
          return (err as NodeJS.ErrnoException).code === 'ESRCH';
        }
      }
      return false;
    } catch (err) {
      // A lock that just vanished is not stale: unlinking now could remove its successor.
      return (err as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }

  private releaseFileLock(): void {
    try {
      fs.unlinkSync(this.lockFilePath);
    } catch {
      // Ignore if already removed
    }
  }
}

export class SkillsGitClient {
  public readonly localPath: string;

  constructor(localPath: string) {
    this.localPath = path.resolve(localPath);
  }

  async runGit(
    args: string[],
    options: { cwd?: string; timeoutMs?: number } = {}
  ): Promise<{ stdout: string; stderr: string }> {
    const cwd = options.cwd ?? this.localPath;
    const timeout = options.timeoutMs ?? 20_000;
    try {
      const result = await execFileAsync('git', args, {
        cwd,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_ASKPASS: 'true',
          LC_ALL: 'C',
        },
      });
      return {
        stdout: redactSecrets(String(result.stdout ?? '')),
        stderr: redactSecrets(String(result.stderr ?? '')),
      };
    } catch (err) {
      const e = err as { message?: string; stdout?: string; stderr?: string; code?: number | string };
      const stderr = String(e.stderr ?? '');
      const stdout = String(e.stdout ?? '');
      const msg = stderr.trim() || e.message || `git ${args[0] ?? ''} failed`;
      throw new GitCommandError(msg, stdout, stderr, e.code ?? null);
    }
  }

  hasLocalRepo(): boolean {
    return fs.existsSync(path.join(this.localPath, '.git'));
  }

  async hasValidHead(): Promise<boolean> {
    if (!this.hasLocalRepo()) return false;
    try {
      await this.runGit(['rev-parse', '--verify', 'HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  async getHeadSha(): Promise<string | null> {
    if (!this.hasLocalRepo()) return null;
    try {
      const { stdout } = await this.runGit(['rev-parse', 'HEAD']);
      const sha = stdout.trim();
      return sha || null;
    } catch {
      return null;
    }
  }

  async getAheadBehind(branch: string): Promise<{ ahead: number; behind: number }> {
    if (!this.hasLocalRepo()) return { ahead: 0, behind: 0 };
    try {
      const { stdout } = await this.runGit([
        'rev-list',
        '--left-right',
        '--count',
        `origin/${branch}...HEAD`,
      ]);
      const parts = stdout.trim().split(/\s+/);
      return {
        behind: Number(parts[0] ?? 0) || 0,
        ahead: Number(parts[1] ?? 0) || 0,
      };
    } catch {
      return { ahead: 0, behind: 0 };
    }
  }

  async cloneRepo(repoUrl: string): Promise<void> {
    const parentDir = path.dirname(this.localPath);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    await this.runGit(['clone', '--', repoUrl, this.localPath], {
      cwd: parentDir,
      timeoutMs: 30_000,
    });
    try {
      fs.chmodSync(this.localPath, 0o700);
    } catch {
      // Ignore on filesystems without POSIX chmod
    }
  }

  async ensureCleanWorkingTree(): Promise<void> {
    if (!this.hasLocalRepo()) return;
    const rebaseMerge = path.join(this.localPath, '.git', 'rebase-merge');
    const rebaseApply = path.join(this.localPath, '.git', 'rebase-apply');
    if (fs.existsSync(rebaseMerge) || fs.existsSync(rebaseApply)) {
      try {
        await this.runGit(['rebase', '--abort']);
      } catch {
        // Ignore if already aborted
      }
    }
    // Remove stray *.tmp files left by interrupted atomic writes
    this.removeTempFilesRecursive(this.localPath);
  }

  private removeTempFilesRecursive(dir: string): void {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        this.removeTempFilesRecursive(full);
      } else if (entry.name.endsWith('.tmp')) {
        try {
          fs.unlinkSync(full);
        } catch {
          // Ignore
        }
      }
    }
  }

  async setRemoteUrl(repoUrl: string): Promise<void> {
    await this.runGit(['remote', 'set-url', 'origin', repoUrl]);
  }

  async checkoutBranch(branch: string, create = false): Promise<void> {
    if (create) {
      await this.runGit(['checkout', '-B', branch]);
    } else {
      await this.runGit(['checkout', branch]);
    }
  }

  async stageAndCommit(
    relPaths: string[],
    subject: string,
    author: SkillsGitAuthorConfig,
    body?: string
  ): Promise<string | null> {
    if (relPaths.length > 0) {
      await this.runGit(['add', '--', ...relPaths]);
    }
    // Check if anything is actually staged
    try {
      await this.runGit(['diff', '--cached', '--quiet']);
      return await this.getHeadSha();
    } catch {
      // Non-zero exit means there are staged changes to commit
    }

    const args = [
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      'commit',
      '-m',
      subject,
    ];
    if (body && body.trim()) {
      args.push('-m', body.trim());
    }
    await this.runGit(args);
    return await this.getHeadSha();
  }

  async stageDeleteAndCommit(
    relPath: string,
    subject: string,
    author: SkillsGitAuthorConfig
  ): Promise<string | null> {
    await this.runGit(['rm', '-rf', '--', relPath]);
    await this.runGit([
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      'commit',
      '-m',
      subject,
    ]);
    return await this.getHeadSha();
  }

  async fetchBranch(branch: string, timeoutMs = 15_000): Promise<void> {
    await this.runGit(['fetch', 'origin', branch], { timeoutMs });
  }

  async pullFastForward(branch: string): Promise<void> {
    await this.runGit(['pull', '--ff-only', 'origin', branch], { timeoutMs: 20_000 });
  }

  async pushBranch(branch: string, setUpstream = false): Promise<void> {
    const args = setUpstream
      ? ['push', '-u', 'origin', `HEAD:${branch}`]
      : ['push', 'origin', branch];
    await this.runGit(args, { timeoutMs: 20_000 });
  }

  async rebaseOntoOrigin(
    branch: string,
    author: SkillsGitAuthorConfig
  ): Promise<{ ok: true } | { ok: false; conflict: SkillConflictInfo }> {
    const localSha = (await this.getHeadSha()) ?? '';
    let remoteSha = '';
    try {
      const { stdout } = await this.runGit(['rev-parse', `origin/${branch}`]);
      remoteSha = stdout.trim();
    } catch {
      remoteSha = '';
    }

    try {
      await this.runGit([
        '-c',
        `user.name=${author.name}`,
        '-c',
        `user.email=${author.email}`,
        'rebase',
        `origin/${branch}`,
      ]);
      return { ok: true };
    } catch {
      // Inspect conflicted files
      let conflictedFiles: string[] = [];
      try {
        const { stdout } = await this.runGit(['diff', '--name-only', '--diff-filter=U']);
        conflictedFiles = stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      } catch {
        conflictedFiles = [];
      }

      const allMetricsOnly =
        conflictedFiles.length > 0 &&
        conflictedFiles.every((f) => f.startsWith('metrics/') && f.endsWith('.json'));

      if (allMetricsOnly) {
        const resolved = await this.tryAutoResolveMetricsRebase(conflictedFiles, author);
        if (resolved) {
          return { ok: true };
        }
      }

      // Abort rebase immediately so .git/rebase-merge is never left dangling
      try {
        await this.runGit(['rebase', '--abort']);
      } catch {
        // Ignore
      }

      const stamp = formatBackupTimestamp(new Date());
      const backupBranch = `backup/local-${stamp}`;
      await this.runGit(['branch', backupBranch, 'HEAD']);

      return {
        ok: false,
        conflict: {
          files: conflictedFiles.length > 0 ? conflictedFiles : ['skills/'],
          backupBranch,
          localSha,
          remoteSha,
        },
      };
    }
  }

  private async tryAutoResolveMetricsRebase(
    conflictedFiles: string[],
    author: SkillsGitAuthorConfig
  ): Promise<boolean> {
    try {
      for (const relPath of conflictedFiles) {
        const { stdout: oursRaw } = await this.runGit(['show', `:2:${relPath}`]);
        const { stdout: theirsRaw } = await this.runGit(['show', `:3:${relPath}`]);
        const ours = JSON.parse(oursRaw) as MachineMetricsFile;
        const theirs = JSON.parse(theirsRaw) as MachineMetricsFile;
        const merged = mergeMachineMetrics(ours, theirs);
        atomicWriteFile(
          path.join(this.localPath, relPath),
          `${JSON.stringify(merged, null, 2)}\n`,
          this.localPath
        );
        await this.runGit(['add', '--', relPath]);
      }
      await this.runGit([
        '-c',
        `user.name=${author.name}`,
        '-c',
        `user.email=${author.email}`,
        '-c',
        'core.editor=true',
        'rebase',
        '--continue',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async resolveConflict(
    strategy: 'keep_local' | 'accept_remote',
    branch: string,
    conflict: SkillConflictInfo,
    author: SkillsGitAuthorConfig
  ): Promise<void> {
    await this.ensureCleanWorkingTree();
    if (strategy === 'keep_local') {
      await this.runGit(['rev-parse', '--verify', conflict.backupBranch]);
    }
    await this.fetchBranch(branch);
    await this.runGit(['reset', '--hard', `origin/${branch}`]);

    if (strategy === 'accept_remote') {
      return;
    }

    // keep_local: re-apply conflicted files from backupBranch with forward-bumped version
    const pathsToStage: string[] = [];
    for (const relPath of conflict.files) {
      if (!relPath.startsWith('skills/') || !relPath.endsWith('/SKILL.md')) continue;
      let localContent: string;
      try {
        const { stdout } = await this.runGit(['show', `${conflict.backupBranch}:${relPath}`]);
        localContent = stdout;
      } catch {
        continue;
      }

      const dirName = relPath.split('/')[1];
      const parsedLocal = parseSkillMarkdown(localContent, dirName);
      const absTarget = path.join(this.localPath, relPath);
      if (fs.existsSync(absTarget)) {
        try {
          const parsedRemote = parseSkillMarkdown(
            safeReadConfinedFile(this.localPath, absTarget, MAX_SKILL_FILE_BYTES),
            dirName
          );
          parsedLocal.version = bumpSemVer(parsedRemote.version, 'minor');
        } catch {
          parsedLocal.version = bumpSemVer(parsedLocal.version, 'minor');
        }
      }
      parsedLocal.updatedAt = new Date().toISOString();
      atomicWriteFile(absTarget, serializeSkillMarkdown(parsedLocal), this.localPath);
      pathsToStage.push(relPath);
    }

    if (pathsToStage.length > 0) {
      await this.stageAndCommit(
        pathsToStage,
        `chore(skills): resolve conflict keeping local changes (from ${conflict.backupBranch})`,
        author
      );
      await this.pushBranch(branch);
    }
  }

  async getFileHistory(relPath: string, limit = 25): Promise<SkillCommitEntry[]> {
    if (!this.hasLocalRepo() || !(await this.hasValidHead())) return [];
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const { stdout } = await this.runGit([
      'log',
      '-n',
      String(safeLimit),
      '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s',
      '--',
      relPath,
    ]);
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.map((line) => {
      const [sha, shortSha, date, author, subject] = line.split('\x1f');
      const versionMatch = /\(v(\d+\.\d+\.\d+)\)|->\s*v(\d+\.\d+\.\d+)|to\s+v(\d+\.\d+\.\d+)/.exec(
        subject ?? ''
      );
      const version = versionMatch?.[1] ?? versionMatch?.[2] ?? versionMatch?.[3] ?? null;
      return {
        sha: sha ?? '',
        shortSha: shortSha ?? '',
        date: date ?? '',
        author: author ?? '',
        subject: subject ?? '',
        version,
      };
    });
  }

  async showFileAtSha(sha: string, relPath: string): Promise<string> {
    if (!GIT_SHA_REGEX.test(sha)) {
      throw new Error(`Invalid git commit SHA: "${sha}"`);
    }
    const { stdout } = await this.runGit(['show', `${sha}:${relPath}`]);
    return stdout;
  }

  async diffFileFromSha(sha: string, relPath: string): Promise<string> {
    if (!GIT_SHA_REGEX.test(sha)) {
      throw new Error(`Invalid git commit SHA: "${sha}"`);
    }
    const { stdout } = await this.runGit(['diff', sha, 'HEAD', '--', relPath]);
    return stdout;
  }
}

function formatBackupTimestamp(d: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const rand = crypto.randomBytes(3).toString('hex');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}${pad(d.getMilliseconds(), 3)}-${rand}`;
}
