import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expandHome } from './db.js';
import { checkCommandGuard, redactSecrets } from './guard.js';
import type { ProjectConfig } from './types.js';

const execFileAsync = promisify(execFile);

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quotes a path for a remote shell while keeping a leading `~` expandable
 * (`'~/x'` would be taken literally and create a directory named `~`).
 */
function shellQuotePath(p: string): string {
  if (p === '~') return '~';
  if (p.startsWith('~/')) return `~/${shellQuote(p.slice(2))}`;
  return shellQuote(p);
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
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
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
        const { stdout, stderr } = await execFileAsync('zsh', ['-lc', command], {
          cwd,
          maxBuffer: 8 * 1024 * 1024,
        });
        return { stdout: redactSecrets(stdout), stderr: redactSecrets(stderr), exitCode: 0 };
      }

      const targetDir = cwdOverride || project.path;
      const remoteCmd = `cd ${shellQuotePath(targetDir)} && zsh -lc ${shellQuote(command)}`;
      const { stdout, stderr } = await execFileAsync(
        'ssh',
        [...buildSshArgs(project.sshAlias || project.host), remoteCmd],
        { maxBuffer: 8 * 1024 * 1024 }
      );
      return { stdout: redactSecrets(stdout), stderr: redactSecrets(stderr), exitCode: 0 };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
      return {
        stdout: redactSecrets(e.stdout || ''),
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
    return res.stdout.trim() ? res.stdout : '(working tree clean)';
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
    stagedFiles: Array<{ status: string; path: string }>;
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
    const [remoteRes, branchRes, defBranchRes, stagedRes, statusRes] = await Promise.all([
      this.runCommand(project, 'git remote get-url origin 2>/dev/null || true', cwdOverride),
      this.runCommand(project, 'git branch --show-current 2>/dev/null || true', cwdOverride),
      this.runCommand(
        project,
        'if git show-ref --verify --quiet refs/heads/main; then echo main; elif git show-ref --verify --quiet refs/heads/master; then echo master; else echo main; fi',
        cwdOverride
      ),
      this.runCommand(project, 'git diff --cached --name-status 2>/dev/null || true', cwdOverride),
      this.runCommand(project, 'git status --porcelain 2>/dev/null || true', cwdOverride),
    ]);

    const rawRemoteUrl = remoteRes.stdout.trim() || null;
    const remoteUrl = rawRemoteUrl ? rawRemoteUrl.replace(/(https?:\/\/)[^@\s/]+@/i, '$1***@') : null;
    const currentBranch = branchRes.stdout.trim() || 'main';
    const defaultBranch = defBranchRes.stdout.trim() || 'main';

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

    const stagedFiles: Array<{ status: string; path: string }> = [];
    for (const line of stagedRes.stdout.split('\n')) {
      const m = /^([A-Z?]+)\s+(.+)$/.exec(line.trim());
      if (m) stagedFiles.push({ status: m[1], path: m[2].trim() });
    }

    let unstagedCount = 0;
    for (const line of statusRes.stdout.split('\n')) {
      if (!line.trim()) continue;
      const xy = line.slice(0, 2);
      if (xy === '??' || (xy[1] && xy[1] !== ' ')) unstagedCount += 1;
    }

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
      stagedFiles,
      unstagedCount,
      unpushedCommits,
      pushProposals,
    };
  }

  async runVcsAction(
    project: ProjectConfig,
    action: 'commit' | 'push' | 'merge',
    branch: string,
    message?: string,
    cwdOverride?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    if (action === 'commit') {
      // Respect curated staged files (e.g. from /git-stage); only stage all if index is empty
      return this.runCommand(
        project,
        `if git diff --cached --quiet; then git add -A; fi && git commit -m ${shellQuote(message || 'chore: update')}`,
        cwdOverride
      );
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
}
