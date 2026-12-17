import { execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expandHome } from './db.js';
import {
  MAX_DOWNLOAD_BYTES,
  FileMgrError,
  MAX_DIR_ENTRIES,
  PROTECTED_PATHS_FILE,
  compareEntries,
  lockReason,
  numberedName,
  parseFindOutput,
  parsePorcelainV2,
  parseProtectedGlobs,
  resolveSpacePath,
  validateName,
} from './filemgr.js';
import { checkCommandGuard, checkFilePathGuard, redactSecrets } from './guard.js';
import type { FileEntry, FileStatusEntry, ProjectConfig } from './types.js';

const execFileAsync = promisify(execFile);

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quotes a path for a remote shell while keeping a leading `~` expandable
 * (`'~/x'` would be taken literally and create a directory named `~`).
 */
export function shellQuotePath(p: string): string {
  if (p === '~') return '~';
  if (p.startsWith('~/')) return `~/${shellQuote(p.slice(2))}`;
  return shellQuote(p);
}

/** Start-of-output marker: anything a login shell printed before it is discarded. */
const FM_MARK = '__NIU_FM__\0';
const FM_SEP = '__NIU_SEP__\0';

/** `./`-prefixed quoting: never parsed as an option, `~` expansion or bare dotfile. */
function spaceArg(rel: string): string {
  return shellQuote(rel ? `./${rel}` : '.');
}

/**
 * Shell guard run in the same command as the operation: `rel` must resolve to
 * itself below the real space root, so no component may be a symlink (which also
 * stops in-root links from aliasing `.git` or protected paths).
 */
function requireRealDir(rel: string): string {
  const q = spaceArg(rel);
  const expected = rel ? `"$niu_root"${shellQuote(`/${rel}`)}` : '"$niu_root"';
  return [
    'niu_root=$(realpath -- .) || exit 44',
    `[ -e ${q} ] || [ -L ${q} ] || exit 44`,
    `[ "$(realpath -m -- ${q})" = ${expected} ] || exit 43`,
    `[ -d ${q} ] || exit 45`,
  ].join('\n');
}

function parentOf(rel: string): string {
  const dir = path.posix.dirname(rel);
  return dir === '.' ? '' : dir;
}

function fsFailure(project: ProjectConfig, exitCode: number, stderr: string): FileMgrError {
  const detail = redactSecrets(stderr.trim()).slice(0, 600);
  if (project.type !== 'local' && exitCode === 255) {
    return new FileMgrError(
      502,
      `SSH to ${project.sshAlias || project.host} failed (is the machine online and key-based SSH set up?): ${detail}`
    );
  }
  if (exitCode === 43) return new FileMgrError(403, 'Path goes through a symlink or leaves the space root', { reason: 'symlink' });
  if (exitCode === 44) return new FileMgrError(404, 'Path not found');
  if (exitCode === 45) return new FileMgrError(400, 'Not a directory');
  if (exitCode === 49) return new FileMgrError(409, 'Already exists');
  if (/permission denied|read-only file system|operation not permitted/i.test(detail)) {
    return new FileMgrError(403, detail, { reason: 'permission denied' });
  }
  return new FileMgrError(500, detail || `File operation failed (exit ${exitCode})`);
}

function tempName(name: string): string {
  return `${name.slice(0, 40)}.niu-upload-${crypto.randomBytes(6).toString('hex')}`;
}

/** Atomically publishes `tmp` as `dest`, failing with EEXIST instead of overwriting. */
async function placeExclusive(tmp: string, dest: string): Promise<void> {
  try {
    await fsp.link(tmp, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS') throw err;
    await fsp.copyFile(tmp, dest, fsSync.constants.COPYFILE_EXCL);
  }
}

function localFsFailure(err: unknown): FileMgrError {
  const e = err as NodeJS.ErrnoException;
  if (e.code === 'ENOENT') return new FileMgrError(404, 'Path not found');
  if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
    return new FileMgrError(403, redactSecrets(e.message), { reason: 'permission denied' });
  }
  return new FileMgrError(500, redactSecrets(e.message || 'Write failed'));
}

export interface UploadFile {
  name: string;
  data: Buffer;
}

export type ConflictMode = 'fail' | 'replace' | 'rename';

export interface WrittenFile {
  path: string;
  size: number;
  replaced: boolean;
}

export type GitInProgressOp = 'merge' | 'cherry-pick' | 'revert' | 'rebase';

export interface VcsStagedFile {
  status: string;
  path: string;
  origPath?: string;
  /** True when the entry has unresolved merge conflict stages (DD/AU/UD/UA/DU/AA/UU). */
  conflict?: boolean;
}

export class VcsError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'VcsError';
  }
}

const UNMERGED_STATUSES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
function isUnmergedStatus(x: string, y: string): boolean {
  return UNMERGED_STATUSES.has(`${x}${y}`);
}

const GIT_OP_PROBE =
  'for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do ' +
  'p=$(git rev-parse --git-path "$f" 2>/dev/null) || continue; ' +
  '[ -e "$p" ] && printf \'%s\\n\' "$f"; ' +
  'done';

function parseInProgressOp(output: string): GitInProgressOp | null {
  const markers = new Set(output.split('\n').map((s) => s.trim()).filter(Boolean));
  if (markers.has('MERGE_HEAD')) return 'merge';
  if (markers.has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (markers.has('REVERT_HEAD')) return 'revert';
  if (markers.has('rebase-merge') || markers.has('rebase-apply')) return 'rebase';
  return null;
}

/** A command that exits without reading its input raises EPIPE, which would crash the Hub if unhandled. */
function feedStdin(child: ChildProcess, input: string | undefined) {
  if (input === undefined) return;
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
}

export function isValidSshTarget(target: string): boolean {
  const t = target.trim();
  if (!t || t.startsWith('-')) return false;
  return /^[a-zA-Z0-9._@:-]{1,128}$/.test(t);
}

export function buildSshArgs(sshAlias: string): string[] {
  const stateDir = expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide');
  const controlDir = path.join(stateDir, 'ssh');
  fsSync.mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ControlMaster=auto',
    '-o', `ControlPath=${controlDir}/cm-%r@%h:%p`,
    '-o', 'ControlPersist=10m',
    '-o', 'ConnectTimeout=8',
    sshAlias,
  ];
}

export class WorkspaceService {
  async pingSshMachine(sshAlias: string): Promise<{ online: boolean; latencyMs?: number; error?: string }> {
    const target = sshAlias.trim();
    if (!isValidSshTarget(target)) {
      return { online: false, error: 'Invalid SSH target' };
    }
    const started = Date.now();
    try {
      await execFileAsync('ssh', [...buildSshArgs(target), 'true'], {
        timeout: 6_000,
        maxBuffer: 64 * 1024,
      });
      return { online: true, latencyMs: Date.now() - started };
    } catch (err: unknown) {
      const e = err as { stderr?: string; message?: string };
      const rawErr = redactSecrets((e.stderr || e.message || 'Unreachable').trim().split('\n')[0] || 'Unreachable');
      return { online: false, error: rawErr };
    }
  }

  async testSshConnection(
    sshAlias: string,
    workspaceRoot = '~/WORKSPACE'
  ): Promise<{
    ok: boolean;
    hostname?: string;
    discoveredProjects: Array<{ domain: 'WORK' | 'PERSONAL' | 'EXTRAS'; name: string; path: string }>;
    error?: string;
  }> {
    const target = sshAlias.trim();
    if (!isValidSshTarget(target)) {
      return {
        ok: false,
        discoveredProjects: [],
        error: 'Invalid SSH host/alias. Use an ~/.ssh/config alias or user@host.',
      };
    }
    const cleanRoot = (workspaceRoot || '~/WORKSPACE').trim().replace(/\/+$/, '') || '~/WORKSPACE';
    const probeScript = [
      'echo "__NIU_HOST__$(hostname 2>/dev/null || echo remote)"',
      `for d in WORK PERSONAL EXTRAS; do`,
      `  dir=${shellQuotePath(cleanRoot)}/"$d"`,
      `  if [ -d "$dir" ]; then`,
      `    for p in "$dir"/*/; do`,
      `      [ -d "$p" ] || continue`,
      `      name=$(basename "$p")`,
      `      case "$name" in .*) continue;; esac`,
      `      echo "__NIU_PROJ__$d\t$name"`,
      `    done`,
      `  fi`,
      `done`,
    ].join('\n');

    try {
      const { stdout } = await execFileAsync('ssh', [...buildSshArgs(target), 'sh', '-c', probeScript], {
        timeout: 12_000,
        maxBuffer: 1024 * 1024,
      });
      let hostname: string | undefined;
      const discoveredProjects: Array<{ domain: 'WORK' | 'PERSONAL' | 'EXTRAS'; name: string; path: string }> = [];
      for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (line.startsWith('__NIU_HOST__')) {
          hostname = line.slice('__NIU_HOST__'.length).trim() || undefined;
        } else if (line.startsWith('__NIU_PROJ__')) {
          const rest = line.slice('__NIU_PROJ__'.length);
          const [dom, name] = rest.split('\t');
          if ((dom === 'WORK' || dom === 'PERSONAL' || dom === 'EXTRAS') && name) {
            discoveredProjects.push({
              domain: dom,
              name,
              path: `${cleanRoot}/${dom}/${name}`,
            });
          }
        }
      }
      return { ok: true, hostname, discoveredProjects };
    } catch (err: unknown) {
      const e = err as { stderr?: string; message?: string };
      const rawErr = redactSecrets((e.stderr || e.message || 'SSH connection failed').trim());
      const hint = /permission denied\s*\(publickey/i.test(rawErr)
        ? ` — Key-based SSH is not authorized yet; run \`ssh-copy-id ${target}\` from the Hub host.`
        : '';
      return {
        ok: false,
        discoveredProjects: [],
        error: `${rawErr}${hint}`,
      };
    }
  }

  async runCommand(
    project: ProjectConfig,
    command: string,
    cwdOverride?: string,
    /**
     * `rawStdout` skips redaction for NUL-delimited file listings, which it would corrupt.
     * `input` is fed to stdin: it is data, not shell text, so the command guard does not scan it.
     */
    opts: { timeout?: number; rawStdout?: boolean; maxBuffer?: number; input?: string } = {}
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const clean = opts.rawStdout ? (s: string) => s : redactSecrets;
    const maxBuffer = opts.maxBuffer ?? 8 * 1024 * 1024;
    const guard = checkCommandGuard(command, project);
    if (!guard.allowed) throw new Error(guard.reason);

    try {
      if (project.type === 'local') {
        const cwd = expandHome(cwdOverride || project.path);
        // Never fall back to the Hub's own cwd: git commands would then act on the
        // niu-heimar repo instead of the project (and cross WORK/PERSONAL isolation).
        if (!fsSync.existsSync(cwd)) {
          return { stdout: '', stderr: `Project directory not found: ${cwd}`, exitCode: 1 };
        }
        const run = execFileAsync('zsh', ['-lc', command], {
          timeout: opts.timeout,
          cwd,
          maxBuffer,
        });
        feedStdin(run.child, opts.input);
        const { stdout, stderr } = await run;
        return { stdout: clean(stdout), stderr: redactSecrets(stderr), exitCode: 0 };
      }

      const targetDir = cwdOverride || project.path;
      const remoteCmd = `cd ${shellQuotePath(targetDir)} && zsh -lc ${shellQuote(command)}`;
      const run = execFileAsync(
        'ssh',
        [...buildSshArgs(project.sshAlias || project.host), remoteCmd],
        { maxBuffer, timeout: opts.timeout }
      );
      feedStdin(run.child, opts.input);
      const { stdout, stderr } = await run;
      return { stdout: clean(stdout), stderr: redactSecrets(stderr), exitCode: 0 };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
      return {
        stdout: clean(e.stdout || ''),
        stderr: redactSecrets(e.stderr || e.message || 'Command failed'),
        exitCode: typeof e.code === 'number' ? e.code : 1,
      };
    }
  }

  /**
   * Creates an isolated git worktree branch for a session.
   * Returns `null` when the project is not a git repository or the worktree could not be
   * created, so the caller can fall back to running in the project directory itself.
   */
  async ensureWorktree(
    project: ProjectConfig,
    sessionId: string
  ): Promise<{ branch: string; worktreePath: string } | null> {
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const branch = `wt/${sessionId}-${slug}`;
    const projectPath = project.type === 'local' ? expandHome(project.path) : project.path;
    const parentDir = path.posix.dirname(projectPath);
    const worktreePath = `${parentDir}/.worktrees/${project.name}/${sessionId}`;
    const q = project.type === 'local' ? shellQuote : shellQuotePath;

    const res = await this.runCommand(
      project,
      `git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo 'not a git repository' >&2; exit 3; }; ` +
        `mkdir -p ${q(path.posix.dirname(worktreePath))} && git worktree add -b ${shellQuote(branch)} ${q(worktreePath)} >&2 && echo NIU_WORKTREE_OK`
    );
    if (!res.stdout.includes('NIU_WORKTREE_OK')) {
      console.warn(`[workspace] worktree not created for ${project.id}: ${res.stderr.trim() || `exit ${res.exitCode}`}`);
      return null;
    }
    return { branch, worktreePath };
  }

  /**
   * Safely removes an isolated git worktree (and its `wt/*` branch) created by `ensureWorktree`.
   */
  async removeWorktree(
    project: ProjectConfig,
    worktreePath: string,
    branch?: string | null
  ): Promise<{ ok: boolean; error?: string }> {
    const projectPath = project.type === 'local' ? expandHome(project.path) : project.path;
    const targetPath = project.type === 'local' ? expandHome(worktreePath) : worktreePath;
    if (!targetPath || targetPath === projectPath || !targetPath.includes('/.worktrees/')) {
      return { ok: false, error: 'Refused to remove non-worktree path' };
    }
    const q = project.type === 'local' ? shellQuote : shellQuotePath;
    const branchCleanup =
      branch && branch.startsWith('wt/') ? ` && (git branch -D ${shellQuote(branch)} >/dev/null 2>&1 || true)` : '';
    const cmd = `(git worktree remove --force ${q(targetPath)} || git worktree prune)${branchCleanup} && echo NIU_WORKTREE_REMOVED`;
    const res = await this.runCommand(project, cmd);
    if (!res.stdout.includes('NIU_WORKTREE_REMOVED')) {
      return { ok: false, error: res.stderr.trim() || `exit ${res.exitCode}` };
    }
    return { ok: true };
  }

  async getDiff(project: ProjectConfig, cwdOverride?: string): Promise<string> {
    // `git diff HEAD` includes both staged and unstaged changes so staged work shows
    // up in the Diff view; fall back to cached+working for a repo without commits.
    const cmd =
      'if git rev-parse --verify HEAD >/dev/null 2>&1; then ' +
      'git diff HEAD --no-color; else git diff --cached --no-color; git diff --no-color; fi';
    const res = await this.runCommand(project, cmd, cwdOverride);
    return res.stdout.trim();
  }

  async getGitStatusSummary(
    project: ProjectConfig,
    cwdOverride?: string
  ): Promise<{
    staged: number;
    modified: number;
    untracked: number;
    additions: number;
    deletions: number;
    clean: boolean;
  }> {
    const cmd = [
      'git status --porcelain 2>/dev/null || true',
      'echo "__NIU_NUMSTAT__"',
      'git diff --numstat 2>/dev/null || true',
      'git diff --cached --numstat 2>/dev/null || true',
    ].join('; ');
    const res = await this.runCommand(project, cmd, cwdOverride);
    const [statusPart = '', numstatPart = ''] = res.stdout.split('__NIU_NUMSTAT__');

    let staged = 0;
    let modified = 0;
    let untracked = 0;
    for (const raw of statusPart.split('\n')) {
      if (raw.length < 2) continue;
      const x = raw[0];
      const y = raw[1];
      if (x === '?' && y === '?') {
        untracked += 1;
      } else {
        if (x !== ' ' && x !== '?') staged += 1;
        if (y !== ' ' && y !== '?') modified += 1;
      }
    }

    let additions = 0;
    let deletions = 0;
    for (const line of numstatPart.split('\n')) {
      const m = /^(\d+)\t(\d+)\t/.exec(line.trim());
      if (m) {
        additions += Number(m[1]) || 0;
        deletions += Number(m[2]) || 0;
      }
    }

    return {
      staged,
      modified,
      untracked,
      additions,
      deletions,
      clean: staged === 0 && modified === 0 && untracked === 0 && additions === 0 && deletions === 0,
    };
  }

  async getGitCommitContext(
    project: ProjectConfig,
    cwdOverride?: string
  ): Promise<{ status: string; stat: string; diff: string; hasChanges: boolean }> {
    const cmd = [
      'git status --short 2>/dev/null || true',
      'echo "__NIU_STAT__"',
      'git diff --cached --stat 2>/dev/null || true',
      'git diff --stat 2>/dev/null || true',
      'echo "__NIU_DIFF__"',
      'git diff --cached --no-color 2>/dev/null || true',
      'git diff --no-color 2>/dev/null || true',
    ].join('; ');
    const res = await this.runCommand(project, cmd, cwdOverride);
    const [statusPart = '', rest = ''] = res.stdout.split('__NIU_STAT__');
    const [statPart = '', diffPart = ''] = rest.split('__NIU_DIFF__');
    const status = statusPart.trim();
    const stat = statPart.trim();
    const diff = diffPart.trim();
    return {
      status,
      stat,
      diff,
      hasChanges: Boolean(status || stat || diff),
    };
  }

  async getVcsOverview(
    project: ProjectConfig,
    cwdOverride?: string
  ): Promise<{
    remoteUrl: string | null;
    currentBranch: string;
    defaultBranch: string;
    defaultBranchHasCommits: boolean;
    defaultBranchPublished: boolean;
    currentBranchPublished: boolean;
    commitIdentity: { name: string; email: string; scope: string } | null;
    inProgressOp: GitInProgressOp | null;
    stagedFiles: VcsStagedFile[];
    unstagedFiles: Array<{ status: string; path: string; blocked?: string }>;
    unstagedCount: number;
    unpushedCommits: Array<{ hash: string; subject: string }>;
    pushProposals: Array<{
      id: string;
      title: string;
      detail: string;
      targetBranch: string;
      priority: 'high' | 'normal';
    }>;
  }> {
    const [remoteRes, branchRes, defBranchRes, statusRes, opRes, identRes, scopeRes] = await Promise.all([
      this.runCommand(project, 'git remote get-url origin 2>/dev/null || true', cwdOverride),
      this.runCommand(project, 'git branch --show-current 2>/dev/null || true', cwdOverride),
      this.runCommand(
        project,
        'if git show-ref --verify --quiet refs/heads/main; then echo main; elif git show-ref --verify --quiet refs/heads/master; then echo master; else echo main; fi',
        cwdOverride
      ),
      this.runCommand(project, 'git status --porcelain -z --untracked-files=all 2>/dev/null || true', cwdOverride, {
        rawStdout: true,
      }),
      this.runCommand(project, `${GIT_OP_PROBE}`, cwdOverride),
      // The same shell and directory as `git commit`, so includeIf and environment overrides apply.
      // useConfigOnly: report nothing instead of an identity git would guess from the machine.
      this.runCommand(project, 'git -c user.useConfigOnly=true var GIT_AUTHOR_IDENT 2>/dev/null || true', cwdOverride),
      this.runCommand(project, 'git config --show-scope --get user.email 2>/dev/null || true', cwdOverride),
    ]);

    const ident = /^(.*) <(.*)> \d+ [+-]\d{4}$/.exec(identRes.stdout.trim());
    const [scope, scopedEmail] = scopeRes.stdout.trim().split('\t');
    const commitIdentity = ident
      ? { name: ident[1], email: ident[2], scope: scopedEmail === ident[2] ? scope : 'environment' }
      : null;

    const rawRemoteUrl = remoteRes.stdout.trim() || null;
    const remoteUrl = rawRemoteUrl ? rawRemoteUrl.replace(/(https?:\/\/)[^@\s/]+@/i, '$1***@') : null;
    const currentBranch = branchRes.stdout.trim() || 'main';
    const defaultBranch = defBranchRes.stdout.trim() || 'main';
    const inProgressOp = parseInProgressOp(opRes.stdout);

    const [defCommitRes, defRemoteRes, curRemoteRes] = await Promise.all([
      this.runCommand(
        project,
        `git rev-parse --verify ${shellQuote(defaultBranch)} >/dev/null 2>&1 && echo yes || echo no`,
        cwdOverride
      ),
      this.runCommand(
        project,
        `git show-ref --verify --quiet ${shellQuote(`refs/remotes/origin/${defaultBranch}`)} && echo yes || echo no`,
        cwdOverride
      ),
      this.runCommand(
        project,
        `git show-ref --verify --quiet ${shellQuote(`refs/remotes/origin/${currentBranch}`)} && echo yes || echo no`,
        cwdOverride
      ),
    ]);

    const defaultBranchHasCommits = defCommitRes.stdout.trim() === 'yes';
    const defaultBranchPublished = defRemoteRes.stdout.trim() === 'yes';
    const currentBranchPublished = curRemoteRes.stdout.trim() === 'yes';

    const stagedFiles: VcsStagedFile[] = [];
    const unstagedFiles: Array<{ status: string; path: string; blocked?: string }> = [];
    const records = statusRes.stdout.split('\0');
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (record.length < 4) continue;
      const [x, y] = record;
      const file = record.slice(3);
      // Renames and copies carry their source path as the next NUL-delimited record.
      const origPath = 'RC'.includes(x) || 'RC'.includes(y) ? records[++i] : undefined;
      if (isUnmergedStatus(x, y)) {
        stagedFiles.push({ status: 'U', path: file, conflict: true });
      } else if (x !== ' ' && x !== '?' && x !== '!') {
        stagedFiles.push({
          status: x,
          path: file,
          ...(origPath ? { origPath } : {}),
        });
      }
      if (y === ' ') continue;
      const guard = checkFilePathGuard(file);
      unstagedFiles.push({
        status: x === '?' ? '??' : y,
        path: file,
        ...(guard.allowed ? {} : { blocked: guard.reason }),
      });
    }
    const unstagedCount = unstagedFiles.length;

    // Determine unpushed commits on currentBranch
    let logRange = '';
    if (currentBranchPublished) {
      logRange = `${shellQuote(`origin/${currentBranch}`)}..HEAD`;
    } else if (defaultBranchPublished) {
      logRange = `${shellQuote(`origin/${defaultBranch}`)}..HEAD`;
    } else {
      logRange = 'HEAD';
    }
    const logRes = await this.runCommand(
      project,
      `git log ${logRange} --oneline -n 20 2>/dev/null || true`,
      cwdOverride
    );
    const unpushedCommits: Array<{ hash: string; subject: string }> = [];
    for (const line of logRes.stdout.split('\n')) {
      const m = /^([0-9a-f]{7,})\s+(.+)$/.exec(line.trim());
      if (m) unpushedCommits.push({ hash: m[1], subject: m[2].trim() });
    }

    const pushProposals: Array<{
      id: string;
      title: string;
      detail: string;
      targetBranch: string;
      priority: 'high' | 'normal';
    }> = [];

    if (remoteUrl && defaultBranchHasCommits && !defaultBranchPublished) {
      pushProposals.push({
        id: `publish-${defaultBranch}`,
        title: `Publish base branch '${defaultBranch}' to origin`,
        detail: `Remote origin has no '${defaultBranch}' branch yet. Push '${defaultBranch}' first so worktree branches and PRs have a remote base.`,
        targetBranch: defaultBranch,
        priority: 'high',
      });
    }

    if (remoteUrl && currentBranch !== defaultBranch && unpushedCommits.length > 0) {
      pushProposals.push({
        id: `push-${currentBranch}`,
        title: `Push ${unpushedCommits.length} commit${unpushedCommits.length === 1 ? '' : 's'} on '${currentBranch}'`,
        detail: currentBranchPublished
          ? `Branch '${currentBranch}' is ahead of origin/${currentBranch}.`
          : `Branch '${currentBranch}' has not been pushed to origin yet.`,
        targetBranch: currentBranch,
        priority: 'normal',
      });
    } else if (remoteUrl && currentBranch === defaultBranch && defaultBranchPublished && unpushedCommits.length > 0) {
      pushProposals.push({
        id: `push-${defaultBranch}`,
        title: `Push ${unpushedCommits.length} commit${unpushedCommits.length === 1 ? '' : 's'} on '${defaultBranch}'`,
        detail: `Branch '${defaultBranch}' is ahead of origin/${defaultBranch}.`,
        targetBranch: defaultBranch,
        priority: 'normal',
      });
    }

    return {
      remoteUrl,
      currentBranch,
      defaultBranch,
      defaultBranchHasCommits,
      defaultBranchPublished,
      currentBranchPublished,
      commitIdentity,
      inProgressOp,
      stagedFiles,
      unstagedFiles,
      unstagedCount,
      unpushedCommits,
      pushProposals,
    };
  }

  /** Stages exactly the given repo-relative paths. */
  async stageFiles(
    project: ProjectConfig,
    paths: string[],
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    for (const file of paths) {
      const guard = checkFilePathGuard(file);
      if (!guard.allowed) throw new Error(guard.reason);
    }
    // Paths go over stdin, taken literally from the repo root.
    return this.runCommand(project, 'git add --pathspec-from-file=- --pathspec-file-nul', cwdOverride, {
      input: paths.map((file) => `:(top,literal)${file}`).join('\0'),
    });
  }

  /**
   * Unstages exactly the given repo-relative entries from the index without touching the
   * working tree (and without matching directory prefixes). Refuses with 409 during an
   * in-progress merge/cherry-pick/revert/rebase, on unmerged conflict entries, or when
   * restoring an entry would silently evict a conflicting staged file/directory path.
   */
  async unstageFiles(
    project: ProjectConfig,
    paths: string[],
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    for (const file of paths) {
      const normalized = path.posix.normalize(file.replace(/\\/g, '/'));
      if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) {
        throw new VcsError(400, `Path escapes workspace root: ${file}`);
      }
    }

    // Probe repo validity, in-progress merge/cherry-pick/revert/rebase, HEAD, object format, and porcelain status.
    const probeCmd = [
      'git rev-parse --show-toplevel >/dev/null || exit $?',
      GIT_OP_PROBE,
      'printf "__NIU_VCS_SEP__\\0"',
      'git rev-parse --verify HEAD >/dev/null 2>&1 && printf "yes" || printf "no"',
      'printf "__NIU_VCS_SEP__\\0"',
      'git rev-parse --show-object-format 2>/dev/null || printf "sha1"',
      'printf "__NIU_VCS_SEP__\\0"',
      'git status --porcelain -z',
    ].join('\n');
    const probe = await this.runCommand(project, probeCmd, cwdOverride, { rawStdout: true });
    if (probe.exitCode !== 0) return probe;

    const [opPart = '', headPart = '', formatPart = '', statusPart = ''] = probe.stdout.split('__NIU_VCS_SEP__\0');
    const inProgressOp = parseInProgressOp(opPart);
    if (inProgressOp) {
      throw new VcsError(
        409,
        `Cannot unstage while a ${inProgressOp} is in progress; finish or abort it first`
      );
    }

    const hasHead = headPart.trim() === 'yes';
    const zeroOid = formatPart.trim() === 'sha256' ? '0'.repeat(64) : '0'.repeat(40);
    const expanded = new Set(paths);
    const unmergedPaths = new Set<string>();
    // Any index entry that can D/F-collide with a HEAD blob/commit cannot itself exist in HEAD,
    // so it must appear in `git status --porcelain -z` as staged-in-index or unmerged.
    const stagedInIndex = new Set<string>();
    const records = statusPart.split('\0');
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (record.length < 4) continue;
      const [x, y] = record;
      const file = record.slice(3);
      if (isUnmergedStatus(x, y)) {
        unmergedPaths.add(file);
        stagedInIndex.add(file);
        continue;
      }
      if (x !== ' ' && x !== '?' && x !== '!' && x !== 'D') {
        stagedInIndex.add(file);
      }
      if ('RC'.includes(x) || 'RC'.includes(y)) {
        const orig = records[++i];
        if (x === 'R' && orig && (expanded.has(file) || expanded.has(orig))) {
          expanded.add(file);
          expanded.add(orig);
        }
      }
    }

    for (const file of expanded) {
      if (unmergedPaths.has(file)) {
        throw new VcsError(409, `Cannot unstage conflicted (unmerged) file: ${file}`);
      }
    }

    const expandedPaths = Array.from(expanded);

    // Look up exact non-tree entries in HEAD (directories are trees and must not match).
    const headEntries = new Map<string, { mode: string; oid: string }>();
    if (hasHead) {
      const lsTreeRes = await this.runCommand(
        project,
        'top=$(git rev-parse --show-toplevel) && xargs -0 git -C "$top" ls-tree -z HEAD --',
        cwdOverride,
        {
          rawStdout: true,
          input: expandedPaths.map((p) => `:(top,literal)${p}\0`).join(''),
        }
      );
      if (lsTreeRes.exitCode !== 0) return lsTreeRes;
      for (const entry of lsTreeRes.stdout.split('\0')) {
        if (!entry) continue;
        const tab = entry.indexOf('\t');
        if (tab < 0) continue;
        const [mode, type, oid] = entry.slice(0, tab).split(' ');
        const entryPath = entry.slice(tab + 1);
        if (mode && oid && type && type !== 'tree' && expanded.has(entryPath)) {
          headEntries.set(entryPath, { mode, oid });
        }
      }
    }

    const restorePaths = expandedPaths.filter((p) => headEntries.has(p));
    const removePaths = expandedPaths.filter((p) => !headEntries.has(p));

    // Guard against file/directory index collisions without scanning parent subtrees:
    // any colliding entry in the index must differ from HEAD and is already in `stagedInIndex`.
    if (restorePaths.length > 0) {
      for (const existing of stagedInIndex) {
        if (expanded.has(existing)) continue;
        for (const p of restorePaths) {
          if (existing.startsWith(`${p}/`) || p.startsWith(`${existing}/`)) {
            throw new VcsError(
              409,
              `Cannot unstage '${p}' while '${existing}' is staged (file/directory conflict); unstage '${existing}' first`
            );
          }
        }
      }
    }

    // Record skip-worktree (`S`/`s`) and assume-unchanged (`h`/`s`) flags on restored entries
    // before `--index-info` clears them. Because D/F collisions are already ruled out, each
    // restorePath matches at most one exact index entry.
    const skipWorktreePaths: string[] = [];
    const assumeUnchangedPaths: string[] = [];
    if (restorePaths.length > 0) {
      const restoreSet = new Set(restorePaths);
      const flagsRes = await this.runCommand(
        project,
        'top=$(git rev-parse --show-toplevel) && xargs -0 git -C "$top" ls-files -v -z --',
        cwdOverride,
        {
          rawStdout: true,
          input: restorePaths.map((p) => `:(top,literal)${p}\0`).join(''),
        }
      );
      if (flagsRes.exitCode !== 0) return flagsRes;
      for (const entry of flagsRes.stdout.split('\0')) {
        if (entry.length < 3 || entry[1] !== ' ') continue;
        const tag = entry[0];
        const entryPath = entry.slice(2);
        if (!restoreSet.has(entryPath)) continue;
        if (tag === 'S' || tag === 's') skipWorktreePaths.push(entryPath);
        if (tag === 'h' || tag === 's') assumeUnchangedPaths.push(entryPath);
      }
    }

    // Apply all removals and restores in one atomic `--index-info` call so a failure can never
    // leave a rename or batch half-unstaged, and never touch the working tree.
    const infoLines: string[] = [];
    for (const p of removePaths) {
      infoLines.push(`0 ${zeroOid}\t${p}\0`);
    }
    for (const p of restorePaths) {
      const e = headEntries.get(p)!;
      infoLines.push(`${e.mode} ${e.oid}\t${p}\0`);
    }
    if (infoLines.length > 0) {
      const updateRes = await this.runCommand(
        project,
        'top=$(git rev-parse --show-toplevel) && git -C "$top" update-index -z --index-info',
        cwdOverride,
        { input: infoLines.join('') }
      );
      if (updateRes.exitCode !== 0) return updateRes;
    }

    // Re-apply preserved index flags so sparse-checkout / assume-unchanged entries stay clean.
    if (skipWorktreePaths.length > 0) {
      const swRes = await this.runCommand(
        project,
        'top=$(git rev-parse --show-toplevel) && git -C "$top" update-index -z --skip-worktree --stdin',
        cwdOverride,
        { input: skipWorktreePaths.map((p) => `${p}\0`).join('') }
      );
      if (swRes.exitCode !== 0) return swRes;
    }
    if (assumeUnchangedPaths.length > 0) {
      const auRes = await this.runCommand(
        project,
        'top=$(git rev-parse --show-toplevel) && git -C "$top" update-index -z --assume-unchanged --stdin',
        cwdOverride,
        { input: assumeUnchangedPaths.map((p) => `${p}\0`).join('') }
      );
      if (auRes.exitCode !== 0) return auRes;
    }

    return { stdout: '', stderr: '', exitCode: 0 };
  }

  /**
   * Unstages all staged entries from the index without touching the working tree.
   * Refuses with 409 while a merge/cherry-pick/revert/rebase is in progress or unmerged
   * entries exist, since path-less `git reset --mixed` would delete MERGE_HEAD and conflict stages.
   */
  async unstageAll(
    project: ProjectConfig,
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const checkCmd = [
      'git rev-parse --git-dir >/dev/null || exit $?',
      GIT_OP_PROBE,
      'printf "__NIU_VCS_SEP__\\0"',
      'git ls-files -u -z',
    ].join('\n');
    const check = await this.runCommand(project, checkCmd, cwdOverride, { rawStdout: true });
    if (check.exitCode !== 0) return check;

    const [opPart = '', unmergedPart = ''] = check.stdout.split('__NIU_VCS_SEP__\0');
    const inProgressOp = parseInProgressOp(opPart);
    if (inProgressOp) {
      throw new VcsError(
        409,
        `Cannot unstage all while a ${inProgressOp} is in progress; finish or abort it first`
      );
    }
    if (unmergedPart.length > 0) {
      throw new VcsError(409, 'Cannot unstage all while unresolved merge conflicts exist');
    }

    return this.runCommand(
      project,
      'if git rev-parse --verify HEAD >/dev/null 2>&1; then git reset -q --mixed; else git read-tree --empty; fi',
      cwdOverride
    );
  }

  async runVcsAction(
    project: ProjectConfig,
    action: 'commit' | 'push' | 'merge',
    branch: string,
    message?: string,
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    if (action === 'commit') {
      // Commits only what is staged; git itself refuses an empty index.
      return this.runCommand(project, 'git commit -F -', cwdOverride, { input: message || 'chore: update' });
    }
    if (action === 'push') {
      return this.runCommand(project, `git push -u origin -- ${shellQuote(branch)}`, cwdOverride);
    }
    const mergeCmd =
      project.vcs === 'gitlab'
        ? 'glab mr merge --squash'
        : 'gh pr merge --squash --delete-branch';
    return this.runCommand(project, mergeCmd, cwdOverride);
  }

  // ---- Session file manager -------------------------------------------------

  /** Runs a file-manager script in the space root and returns its stdout after the marker. */
  private async runFileScript(project: ProjectConfig, root: string, script: string): Promise<string> {
    let res;
    try {
      res = await this.runCommand(project, `printf '__NIU_FM__\\0'\n${script}`, root, {
        rawStdout: true,
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (err) {
      const reason = (err as Error).message;
      throw new FileMgrError(403, reason, { reason });
    }
    const at = res.stdout.indexOf(FM_MARK);
    if (at < 0 && !(project.type !== 'local' && res.exitCode === 255)) {
      // The `cd` into the space failed, so the script never started.
      throw new FileMgrError(404, 'Space not found — the worktree may have been removed');
    }
    if (res.exitCode !== 0) throw fsFailure(project, res.exitCode, res.stderr);
    return res.stdout.slice(at + FM_MARK.length);
  }

  private async loadProtectedGlobs(project: ProjectConfig, root: string): Promise<string[]> {
    const out = await this.runFileScript(project, root, `cat ./${PROTECTED_PATHS_FILE} 2>/dev/null || true`);
    return parseProtectedGlobs(out);
  }

  async listDir(
    project: ProjectConfig,
    root: string,
    relInput: string
  ): Promise<{ path: string; entries: FileEntry[]; truncated: boolean }> {
    const rel = resolveSpacePath(relInput);
    const q = spaceArg(rel);
    const out = await this.runFileScript(
      project,
      root,
      [
        requireRealDir(rel),
        `cat ./${PROTECTED_PATHS_FILE} 2>/dev/null`,
        `printf '\\0__NIU_SEP__\\0'`,
        `find ${q} -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%T@\\t%f\\0' || exit 46`,
        `printf '__NIU_SEP__\\0'`,
        `(cd ${q} && find . -mindepth 1 -maxdepth 1 ! -name .git -print0 | git check-ignore --stdin -z 2>/dev/null) || true`,
      ].join('\n')
    );
    const [protectedText = '', findPart = '', ignoredPart = ''] = out.split(FM_SEP);
    const globs = parseProtectedGlobs(protectedText.replace(/\0$/, ''));
    resolveSpacePath(rel, globs);

    const ignored = new Set(ignoredPart.split('\0').map((n) => n.replace(/^\.\//, '')));
    const all = parseFindOutput(findPart).sort(compareEntries);
    const entries = all.slice(0, MAX_DIR_ENTRIES).map((e) => ({
      ...e,
      ignored: ignored.has(e.name),
      ...(lockReason(rel ? `${rel}/${e.name}` : e.name, globs) ? { locked: true } : {}),
    }));
    return { path: rel, entries, truncated: all.length > entries.length };
  }

  async getFileStatus(
    project: ProjectConfig,
    root: string
  ): Promise<{ isRepo: boolean; entries: FileStatusEntry[] }> {
    const out = await this.runFileScript(
      project,
      root,
      [
        'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0',
        'niu_prefix=$(git rev-parse --show-prefix) || exit 46',
        `printf '%s\\0' "$niu_prefix"`,
        'git --no-optional-locks -c core.quotepath=off status --porcelain=v2 -z --untracked-files=all --renames -- .',
      ].join('\n')
    );
    if (!out) return { isRepo: false, entries: [] };
    const cut = out.indexOf('\0');
    return { isRepo: true, entries: parsePorcelainV2(out.slice(cut + 1), out.slice(0, cut)) };
  }

  async makeDir(project: ProjectConfig, root: string, relInput: string): Promise<{ path: string }> {
    validateName(typeof relInput === 'string' ? relInput.split('/').pop() : relInput);
    const rel = resolveSpacePath(relInput, await this.loadProtectedGlobs(project, root));
    const q = spaceArg(rel);
    await this.runFileScript(
      project,
      root,
      [requireRealDir(parentOf(rel)), `[ -e ${q} ] || [ -L ${q} ] && exit 49`, `mkdir -- ${q}`].join('\n')
    );
    return { path: rel };
  }

  /** Renames a file or folder within its own directory; the destination may not exist. */
  async renamePath(
    project: ProjectConfig,
    root: string,
    relInput: string,
    newName: unknown
  ): Promise<{ path: string; from: string }> {
    const name = validateName(newName);
    const globs = await this.loadProtectedGlobs(project, root);
    const rel = resolveSpacePath(relInput, globs);
    if (!rel) throw new FileMgrError(403, 'The space root cannot be renamed', { reason: 'root' });
    const dest = resolveSpacePath(parentOf(rel) ? `${parentOf(rel)}/${name}` : name, globs);
    if (dest === rel) throw new FileMgrError(400, 'The name is unchanged');
    const q = spaceArg(rel);
    const d = spaceArg(dest);
    await this.runFileScript(
      project,
      root,
      [
        requireRealDir(parentOf(rel)),
        `[ -e ${q} ] || [ -L ${q} ] || exit 44`,
        `[ -e ${d} ] || [ -L ${d} ] && exit 49`,
        `mv -T -- ${q} ${d} || exit 46`,
      ].join('\n')
    );
    return { path: dest, from: rel };
  }

  async deletePath(
    project: ProjectConfig,
    root: string,
    relInput: string,
    recursive: boolean
  ): Promise<{ deleted: string; count: number }> {
    const globs = await this.loadProtectedGlobs(project, root);
    const rel = resolveSpacePath(relInput, globs);
    if (!rel) throw new FileMgrError(403, 'The space root cannot be deleted', { reason: 'root' });
    const q = spaceArg(rel);
    const preamble = [requireRealDir(parentOf(rel)), `[ -e ${q} ] || [ -L ${q} ] || exit 44`];

    const out = await this.runFileScript(
      project,
      root,
      [
        ...preamble,
        `if [ -d ${q} ] && [ ! -L ${q} ]; then printf 'dir\\0'; find ${q} -mindepth 1 -printf '%P\\0' || exit 46; else printf 'file\\0'; fi`,
      ].join('\n')
    );
    const [type, ...children] = out.split('\0').filter(Boolean);
    if (children.length && !recursive) throw new FileMgrError(409, 'Directory is not empty');
    // A recursive delete must not take protected files with it, nested git repos included.
    for (const child of children) {
      const reason = lockReason(`${rel}/${child}`, globs);
      if (reason) {
        throw new FileMgrError(403, `Folder contains a protected path (${rel}/${child}): ${reason}`, { reason });
      }
    }

    // `rm` on a symlink removes the link itself; `rm -r` is only used on real directories.
    const removeDir = recursive ? `rm -rf -- ${q}` : `rmdir -- ${q}`;
    await this.runFileScript(
      project,
      root,
      [...preamble, type === 'dir' ? `[ -L ${q} ] && exit 43\n${removeDir}` : `rm -f -- ${q}`].join('\n')
    );
    return { deleted: rel, count: children.length + 1 };
  }

  /**
   * Reads one regular file for download. It goes through the same shell as the other file
   * actions, so it behaves alike for local and SSH projects; base64 keeps binary data intact.
   */
  async readFile(project: ProjectConfig, root: string, relInput: string): Promise<{ name: string; data: Buffer }> {
    const globs = await this.loadProtectedGlobs(project, root);
    const rel = resolveSpacePath(relInput, globs);
    if (!rel) throw new FileMgrError(400, 'path is required');
    const q = spaceArg(rel);
    const out = await this.runFileScript(
      project,
      root,
      [
        requireRealDir(parentOf(rel)),
        `[ -L ${q} ] && exit 43`,
        `[ -e ${q} ] || exit 44`,
        // A pipe or device would block or never end.
        `if [ ! -f ${q} ]; then printf 'other\\0'`,
        `elif [ "$(wc -c < ${q})" -gt ${MAX_DOWNLOAD_BYTES} ]; then printf 'big\\0'`,
        `else printf 'file\\0'; base64 < ${q} || exit 46; fi`,
      ].join('\n')
    );
    const [kind, body = ''] = out.split('\0');
    if (kind === 'other') throw new FileMgrError(400, 'Only regular files can be downloaded');
    if (kind === 'big') throw new FileMgrError(413, 'The file is over the 25 MB download limit');
    return { name: path.posix.basename(rel), data: Buffer.from(body, 'base64') };
  }

  /**
   * Writes uploaded files into `dir`. Each file is staged next to its target and
   * moved into place, so partial content never appears under the real name.
   */
  async writeFiles(
    project: ProjectConfig,
    root: string,
    dirInput: string,
    files: UploadFile[],
    onConflict: ConflictMode
  ): Promise<{ written: WrittenFile[] }> {
    const globs = await this.loadProtectedGlobs(project, root);
    const dir = resolveSpacePath(dirInput, globs);
    const targets = files.map((f) => {
      const name = validateName(path.posix.basename(typeof f.name === 'string' ? f.name : ''));
      const rel = resolveSpacePath(dir ? `${dir}/${name}` : name, globs);
      return { name, rel, data: f.data };
    });

    // Also verifies `dir` itself, and reports every clash before anything is written.
    const existing = new Set(
      (
        await this.runFileScript(
          project,
          root,
          [
            requireRealDir(dir),
            ...targets.map((t, i) => `if [ -e ${spaceArg(t.rel)} ] || [ -L ${spaceArg(t.rel)} ]; then printf '%s\\0' ${i}; fi`),
          ].join('\n')
        )
      )
        .split('\0')
        .filter(Boolean)
        .map(Number)
    );
    if (onConflict === 'fail') {
      const seen = new Set<string>();
      const conflicts = targets.filter((t, i) => {
        const clash = existing.has(i) || seen.has(t.name);
        seen.add(t.name);
        return clash;
      });
      if (conflicts.length) {
        throw new FileMgrError(409, 'Files already exist', { conflicts: [...new Set(conflicts.map((t) => t.name))] });
      }
    }

    const written: WrittenFile[] = [];
    for (const [i, t] of targets.entries()) {
      try {
        const replaced =
          onConflict === 'replace' && (existing.has(i) || targets.slice(0, i).some((p) => p.name === t.name));
        const finalName =
          project.type === 'local'
            ? await this.writeLocalFile(root, dir, t.name, t.data, onConflict)
            : await this.writeRemoteFile(project, root, dir, t.name, t.data, onConflict);
        written.push({ path: dir ? `${dir}/${finalName}` : finalName, size: t.data.length, replaced });
      } catch (err) {
        const e = err instanceof FileMgrError ? err : localFsFailure(err);
        throw new FileMgrError(e.statusCode, `${t.name}: ${e.message}`, {
          ...e.extra,
          ...(e.statusCode === 409 ? { conflicts: [t.name] } : {}),
          written,
        });
      }
    }
    return { written };
  }

  private async writeLocalFile(
    root: string,
    dir: string,
    name: string,
    data: Buffer,
    onConflict: ConflictMode
  ): Promise<string> {
    const rootReal = await fsp.realpath(expandHome(root));
    const dirAbs = path.join(rootReal, dir);
    if ((await fsp.realpath(dirAbs)) !== dirAbs) {
      throw new FileMgrError(403, 'Path goes through a symlink or leaves the space root', { reason: 'symlink' });
    }

    const tmp = path.join(dirAbs, tempName(name));
    try {
      await fsp.writeFile(tmp, data, { flag: 'wx' });
      if (onConflict === 'replace') {
        const dest = path.join(dirAbs, name);
        const prior = await fsp.lstat(dest).catch(() => null);
        if (prior?.isDirectory()) throw new FileMgrError(409, 'A folder with this name already exists');
        if (prior?.isFile()) await fsp.chmod(tmp, prior.mode & 0o7777);
        await fsp.rename(tmp, dest);
        return name;
      }
      for (let n = 0; n <= 999; n += 1) {
        const candidate = n ? numberedName(name, n) : name;
        try {
          await placeExclusive(tmp, path.join(dirAbs, candidate));
          return candidate;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
          if (onConflict === 'fail') throw new FileMgrError(409, 'Already exists');
        }
      }
      throw new FileMgrError(409, 'No free file name');
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  /** `runCommand` has no stdin, so remote uploads stream over their own `ssh` call. */
  private async writeRemoteFile(
    project: ProjectConfig,
    root: string,
    dir: string,
    name: string,
    data: Buffer,
    onConflict: ConflictMode
  ): Promise<string> {
    const inDir = (n: string) => spaceArg(dir ? `${dir}/${n}` : n);
    // Names stay `./`-prefixed, and the shell derives extension and numbered candidates,
    // so `prod.env` or `.env.sample` never read as an environment access to the command guard.
    const place =
      onConflict === 'replace'
        ? [
            `niu_dest=${inDir(name)}`,
            '[ -d "$niu_dest" ] && [ ! -L "$niu_dest" ] && exit 49',
            'if [ -f "$niu_dest" ] && [ ! -L "$niu_dest" ]; then chmod --reference="$niu_dest" "$niu_tmp" 2>/dev/null; fi',
            'mv -fT -- "$niu_tmp" "$niu_dest" || exit 46',
          ]
        : [
            `niu_name=${shellQuote(`./${name}`)}`,
            // Same split as `path.extname`: a leading dot does not start an extension.
            'niu_base=${niu_name#./}',
            'niu_ext=',
            'case "${niu_base#?}" in *.*) niu_ext=".${niu_base##*.}" ;; esac',
            'niu_stem=${niu_name%"$niu_ext"}',
            'niu_n=0',
            `while [ "$niu_n" -le ${onConflict === 'rename' ? 999 : 0} ]; do`,
            '  [ "$niu_n" -gt 0 ] && niu_name="$niu_stem ($niu_n)$niu_ext"',
            '  niu_n=$((niu_n + 1))',
            `  niu_dest=${dir ? spaceArg(dir) : '.'}/"$niu_name"`,
            '  [ -e "$niu_dest" ] || [ -L "$niu_dest" ] && continue',
            // `ln` refuses to overwrite; filesystems without hard links fall back to `mv -n`.
            '  if ! ln -T -- "$niu_tmp" "$niu_dest" 2>/dev/null; then',
            '    mv -nT -- "$niu_tmp" "$niu_dest"',
            // `mv -n` may skip silently: a surviving temp file means nothing was written.
            '    if [ -e "$niu_tmp" ]; then [ -e "$niu_dest" ] || [ -L "$niu_dest" ] && exit 49; exit 46; fi',
            '  fi',
            `  printf '%s' "\${niu_name#./}"`,
            '  exit 0',
            'done',
            'exit 49',
          ];
    const script = [
      requireRealDir(dir),
      `niu_tmp=${inDir(tempName(name))}`,
      `trap 'rm -f -- "$niu_tmp"' EXIT`,
      'cat > "$niu_tmp" || exit 46',
      // A dropped connection must not leave a truncated file behind.
      `[ "$(wc -c < "$niu_tmp")" -eq ${data.length} ] || exit 46`,
      ...place,
    ].join('\n');
    const remoteCmd = `cd ${shellQuotePath(root)} && sh -c ${shellQuote(script)}`;
    const guard = checkCommandGuard(remoteCmd, project);
    if (!guard.allowed) throw new FileMgrError(403, guard.reason || 'Blocked by Hub guard', { reason: guard.reason });

    return new Promise((resolve, reject) => {
      const child = execFile(
        'ssh',
        [...buildSshArgs(project.sshAlias || project.host), remoteCmd],
        { maxBuffer: 1024 * 1024, timeout: 5 * 60_000 },
        (err, stdout, stderr) => {
          if (!err) return resolve(onConflict === 'replace' ? name : stdout);
          const code = typeof err.code === 'number' ? err.code : 1;
          reject(fsFailure(project, code, stderr || err.message));
        }
      );
      // An early remote exit closes the pipe; the exit callback reports the real error.
      child.stdin?.on('error', () => {});
      child.stdin?.end(data);
    });
  }
}
