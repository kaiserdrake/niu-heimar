/**
 * VCS stage/unstage route & service tests against temp git repos, run for both
 * local and "SSH" projects (using a fake `ssh` shim that executes locally).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import Fastify from 'fastify';
import type { ProjectConfig, SessionRecord } from '../src/types.js';
import { registerVcsRoutes } from '../src/vcsRoutes.js';
import { WorkspaceService } from '../src/workspace.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-vcs-unstage-'));
process.env.NIU_STATE_DIR = path.join(tmp, 'state');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, 'ssh'),
  '#!/bin/sh\nwhile [ $# -gt 2 ]; do shift; done\n[ "$1" = offline ] && { echo "connect timed out" >&2; exit 255; }\nexec sh -c "$2"\n',
  { mode: 0o755 }
);
process.env.PATH = `${bin}:${process.env.PATH}`;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function gitIn(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' }
  );
}

function putFile(root: string, rel: string, body: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
}

interface StagedEntry {
  status: string;
  path: string;
  origPath?: string;
  conflict?: boolean;
}

interface UnstagedEntry {
  status: string;
  path: string;
  blocked?: string;
}

interface VcsStatusResponse {
  inProgressOp: 'merge' | 'cherry-pick' | 'revert' | 'rebase' | null;
  stagedFiles: StagedEntry[];
  unstagedFiles: UnstagedEntry[];
  unstagedCount: number;
}

for (const type of ['local', 'ssh'] as const) {
  describe(`vcs unstage routes (${type})`, () => {
    const repo = path.join(tmp, type, "repo it's");
    const unborn = path.join(tmp, type, 'unborn repo');
    const workRepo = path.join(tmp, type, 'work repo');

    // Main committed repo with spaces, quotes, leading dashes, and a file named HEAD.
    fs.mkdirSync(repo, { recursive: true });
    gitIn(repo, 'init', '-b', 'main');
    putFile(repo, 'mod file.txt', 'v1\n');
    putFile(repo, 'del "quoted" \'f\'.txt', 'delete me\n');
    putFile(repo, 'old "name" file.txt', 'line 1\nline 2\nline 3\n');
    putFile(repo, 'old two.txt', 'rename solo 1\nrename solo 2\n');
    putFile(repo, 'HEAD', 'head v1\n');
    gitIn(repo, 'add', '-A');
    gitIn(repo, 'commit', '-m', 'initial');

    // Unborn repo (no commits yet).
    fs.mkdirSync(unborn, { recursive: true });
    gitIn(unborn, 'init', '-b', 'main');
    putFile(unborn, 'first "quoted" file.txt', 'unborn 1\n');
    putFile(unborn, "second 'space' file.txt", 'unborn 2\n');
    putFile(unborn, '--dash.txt', 'unborn 3\n');
    gitIn(unborn, 'add', '-A');

    // WORK domain repo.
    fs.mkdirSync(workRepo, { recursive: true });
    gitIn(workRepo, 'init', '-b', 'main');
    putFile(workRepo, 'app.ts', 'const a = 1;\n');
    gitIn(workRepo, 'add', '-A');
    gitIn(workRepo, 'commit', '-m', 'init');
    putFile(workRepo, 'app.ts', 'const a = 2;\n');
    putFile(workRepo, '.env', 'SECRET=1\n');
    gitIn(workRepo, 'add', 'app.ts');

    const project = {
      id: 'p',
      name: 'p',
      path: repo,
      type,
      sshAlias: 'fake',
      host: 'fake',
      domain: 'PERSONAL',
    } as ProjectConfig;
    const workProject = {
      id: 'w',
      name: 'w',
      path: workRepo,
      type,
      sshAlias: 'fake',
      host: 'fake',
      domain: 'WORK',
    } as ProjectConfig;
    const offlineProject = {
      ...project,
      id: 'off',
      type: 'ssh',
      sshAlias: 'offline',
      host: 'offline',
    } as ProjectConfig;

    const projects: Record<string, ProjectConfig> = { p: project, w: workProject, off: offlineProject };
    const sessions: Record<string, Partial<SessionRecord>> = {
      active: { id: 'active', project_id: 'p', worktree_path: null, status: 'active' },
      unborn: { id: 'unborn', project_id: 'p', worktree_path: unborn, status: 'active' },
      archived: { id: 'archived', project_id: 'p', worktree_path: null, status: 'archived' },
      work: { id: 'work', project_id: 'w', worktree_path: null, status: 'active' },
      offline: { id: 'offline', project_id: 'off', worktree_path: null, status: 'active' },
    };

    const app = Fastify();
    registerVcsRoutes(app, {
      getSession: (id) => sessions[id] as SessionRecord | undefined,
      getProject: (id) => projects[id],
      workspace: new WorkspaceService(),
    });
    after(() => app.close());

    const status = async (sid = 'active'): Promise<VcsStatusResponse> => {
      const res = await app.inject({ url: `/api/sessions/${sid}/vcs/status` });
      assert.equal(res.statusCode, 200, res.body);
      return res.json();
    };
    const stage = (paths: unknown, sid = 'active') =>
      app.inject({ method: 'POST', url: `/api/sessions/${sid}/vcs/stage`, payload: { paths } });
    const unstage = (payload: Record<string, unknown>, sid = 'active') =>
      app.inject({ method: 'POST', url: `/api/sessions/${sid}/vcs/unstage`, payload });

    test('unstages modified, deleted, added, renamed (both paths), HEAD, and quoted paths without touching working tree', async () => {
      // Prepare staged modified (+ extra unstaged edit), deleted, newly added, two renames, and HEAD file.
      putFile(repo, 'mod file.txt', 'v2-staged\n');
      gitIn(repo, 'add', '--', 'mod file.txt');
      putFile(repo, 'mod file.txt', 'v3-working-tree\n');

      fs.rmSync(path.join(repo, 'del "quoted" \'f\'.txt'));
      gitIn(repo, 'add', '--', 'del "quoted" \'f\'.txt');

      putFile(repo, 'new "added" \'file\'.txt', 'brand new\n');
      gitIn(repo, 'add', '--', 'new "added" \'file\'.txt');

      gitIn(repo, 'mv', 'old "name" file.txt', 'new "name" file.txt');
      gitIn(repo, 'mv', 'old two.txt', 'new two.txt');

      putFile(repo, 'HEAD', 'head v2\n');
      gitIn(repo, 'add', '--', 'HEAD');

      const before = await status();
      const rename1 = before.stagedFiles.find((f) => f.path === 'new "name" file.txt');
      assert.deepEqual(rename1, {
        status: 'R',
        path: 'new "name" file.txt',
        origPath: 'old "name" file.txt',
      });
      const rename2 = before.stagedFiles.find((f) => f.path === 'new two.txt');
      assert.deepEqual(rename2, { status: 'R', path: 'new two.txt', origPath: 'old two.txt' });

      // 1. Unstage rename passing both paths.
      let res = await unstage({ paths: ['old "name" file.txt', 'new "name" file.txt'] });
      assert.equal(res.statusCode, 200, res.body);
      let st = await status();
      assert.equal(st.stagedFiles.some((f) => f.path.includes('"name"')), false);
      assert.equal(fs.existsSync(path.join(repo, 'old "name" file.txt')), false);
      assert.equal(fs.readFileSync(path.join(repo, 'new "name" file.txt'), 'utf8'), 'line 1\nline 2\nline 3\n');

      // 2. Unstage second rename passing ONLY the new path — hub expands both paths.
      res = await unstage({ paths: ['new two.txt'] });
      assert.equal(res.statusCode, 200, res.body);
      st = await status();
      assert.equal(st.stagedFiles.some((f) => f.path === 'old two.txt' || f.path === 'new two.txt'), false);
      assert.equal(fs.existsSync(path.join(repo, 'old two.txt')), false);
      assert.equal(fs.readFileSync(path.join(repo, 'new two.txt'), 'utf8'), 'rename solo 1\nrename solo 2\n');

      // 3. Unstage deleted file with quotes — stays deleted on disk.
      res = await unstage({ paths: ['del "quoted" \'f\'.txt'] });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(fs.existsSync(path.join(repo, 'del "quoted" \'f\'.txt')), false);

      // 4. Unstage newly added file with quotes — stays on disk as untracked.
      res = await unstage({ paths: ['new "added" \'file\'.txt'] });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(fs.readFileSync(path.join(repo, 'new "added" \'file\'.txt'), 'utf8'), 'brand new\n');

      // 5. Unstage modified file — working tree keeps v3-working-tree!
      res = await unstage({ paths: ['mod file.txt'] });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(fs.readFileSync(path.join(repo, 'mod file.txt'), 'utf8'), 'v3-working-tree\n');

      // 6. Unstage file literally named HEAD — working tree keeps head v2!
      res = await unstage({ paths: ['HEAD'] });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(fs.readFileSync(path.join(repo, 'HEAD'), 'utf8'), 'head v2\n');

      st = await status();
      assert.deepEqual(st.stagedFiles, []);
      assert.ok(st.unstagedCount >= 6);
    });

    test('unstage all clears every staged entry and keeps working tree intact', async () => {
      gitIn(repo, 'add', '-A');
      const before = await status();
      assert.ok(before.stagedFiles.length > 0);

      const res = await unstage({ all: true });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { all: true });

      const afterAll = await status();
      assert.deepEqual(afterAll.stagedFiles, []);
      assert.equal(fs.readFileSync(path.join(repo, 'mod file.txt'), 'utf8'), 'v3-working-tree\n');
      assert.equal(fs.readFileSync(path.join(repo, 'new "added" \'file\'.txt'), 'utf8'), 'brand new\n');
      assert.equal(fs.readFileSync(path.join(repo, 'HEAD'), 'utf8'), 'head v2\n');
      assert.equal(fs.existsSync(path.join(repo, 'del "quoted" \'f\'.txt')), false);
    });

    test('works on a repo with no commits yet (unborn HEAD) for one file and all files', async () => {
      const before = await status('unborn');
      assert.equal(before.stagedFiles.length, 3);

      // Unstage one file with quotes & spaces.
      let res = await unstage({ paths: ['first "quoted" file.txt'] }, 'unborn');
      assert.equal(res.statusCode, 200, res.body);
      let st = await status('unborn');
      assert.deepEqual(
        st.stagedFiles.map((f) => f.path).sort(),
        ['--dash.txt', "second 'space' file.txt"]
      );
      assert.equal(fs.readFileSync(path.join(unborn, 'first "quoted" file.txt'), 'utf8'), 'unborn 1\n');

      // Unstage a leading-dash file.
      res = await unstage({ paths: ['--dash.txt'] }, 'unborn');
      assert.equal(res.statusCode, 200, res.body);
      st = await status('unborn');
      assert.deepEqual(
        st.stagedFiles.map((f) => f.path),
        ["second 'space' file.txt"]
      );
      assert.equal(fs.readFileSync(path.join(unborn, '--dash.txt'), 'utf8'), 'unborn 3\n');

      // Unstage all remaining files on unborn HEAD.
      res = await unstage({ all: true }, 'unborn');
      assert.equal(res.statusCode, 200, res.body);
      st = await status('unborn');
      assert.deepEqual(st.stagedFiles, []);
      assert.equal(fs.readFileSync(path.join(unborn, "second 'space' file.txt"), 'utf8'), 'unborn 2\n');
    });

    test('enforces archived-session, path, validation, and WORK domain guards', async () => {
      // Stage one file on active session first.
      const sRes = await stage(['mod file.txt']);
      assert.equal(sRes.statusCode, 200, sRes.body);

      // Archived session: both stage and unstage are refused (403) without changing index.
      assert.equal((await stage(['HEAD'], 'archived')).statusCode, 403);
      assert.equal((await unstage({ paths: ['mod file.txt'] }, 'archived')).statusCode, 403);
      assert.equal((await unstage({ all: true }, 'archived')).statusCode, 403);
      const afterArchived = await status();
      assert.deepEqual(afterArchived.stagedFiles.map((f) => f.path), ['mod file.txt']);

      // Path escape attempts rejected with 400.
      assert.equal((await unstage({ paths: ['../escape.txt'] })).statusCode, 400);
      assert.equal((await unstage({ paths: ['/etc/passwd'] })).statusCode, 400);
      assert.equal((await unstage({ paths: ['bad\0path'] })).statusCode, 400);

      // Invalid request shapes rejected with 400.
      assert.equal((await unstage({})).statusCode, 400);
      assert.equal((await unstage({ paths: [] })).statusCode, 400);
      assert.equal((await unstage({ all: true, paths: ['mod file.txt'] })).statusCode, 400);

      // Unknown session rejected with 404.
      assert.equal((await unstage({ all: true }, 'missing')).statusCode, 404);

      // WORK domain: stage blocks .env (400), unstage works on WORK repo and preserves working tree.
      assert.equal((await stage(['.env'], 'work')).statusCode, 400);
      assert.equal((await unstage({ paths: ['app.ts'] }, 'work')).statusCode, 200);
      const workSt = await status('work');
      assert.deepEqual(workSt.stagedFiles, []);
      assert.equal(fs.readFileSync(path.join(workRepo, 'app.ts'), 'utf8'), 'const a = 2;\n');

      // Offline SSH returns 502.
      if (type === 'ssh') {
        assert.equal((await unstage({ all: true }, 'offline')).statusCode, 502);
      }
    });

    test('refuses unstage (409) during merge, cherry-pick, revert, and rebase without damaging state', async () => {
      const makeConflictBase = (name: string) => {
        const dir = path.join(tmp, type, name);
        fs.mkdirSync(dir, { recursive: true });
        gitIn(dir, 'init', '-b', 'main');
        putFile(dir, 'shared.txt', 'base\n');
        putFile(dir, 'clean.txt', 'clean-base\n');
        putFile(dir, 'del-us.txt', 'keep\n');
        putFile(dir, 'del-them.txt', 'keep\n');
        gitIn(dir, 'add', '-A');
        gitIn(dir, 'commit', '-m', 'base');

        gitIn(dir, 'checkout', '-b', 'side');
        putFile(dir, 'shared.txt', 'side\n');
        putFile(dir, 'both-add.txt', 'side-add\n');
        putFile(dir, 'del-us.txt', 'side-edit\n');
        fs.rmSync(path.join(dir, 'del-them.txt'));
        putFile(dir, 'clean.txt', 'side-clean\n');
        gitIn(dir, 'add', '-A');
        gitIn(dir, 'commit', '-m', 'side');

        gitIn(dir, 'checkout', 'main');
        putFile(dir, 'shared.txt', 'main\n');
        putFile(dir, 'both-add.txt', 'main-add\n');
        fs.rmSync(path.join(dir, 'del-us.txt'));
        putFile(dir, 'del-them.txt', 'main-edit\n');
        gitIn(dir, 'add', '-A');
        gitIn(dir, 'commit', '-m', 'main');
        return dir;
      };

      // 1. Merge conflict (UU, AA, DU, UD) + clean staged change.
      const mergeDir = makeConflictBase('op-merge');
      assert.throws(() => gitIn(mergeDir, 'merge', 'side'));
      sessions['op-merge'] = { id: 'op-merge', project_id: 'p', worktree_path: mergeDir, status: 'active' };

      const mergeSt = await status('op-merge');
      assert.equal(mergeSt.inProgressOp, 'merge');
      const byPath = Object.fromEntries(mergeSt.stagedFiles.map((f) => [f.path, f]));
      for (const conflicted of ['shared.txt', 'both-add.txt', 'del-us.txt', 'del-them.txt']) {
        assert.deepEqual(byPath[conflicted], { status: 'U', path: conflicted, conflict: true });
      }
      assert.deepEqual(byPath['clean.txt'], { status: 'M', path: 'clean.txt' });

      const unmergedBefore = gitIn(mergeDir, 'ls-files', '-u');
      assert.ok(unmergedBefore.length > 0);
      assert.equal(fs.existsSync(path.join(mergeDir, '.git', 'MERGE_HEAD')), true);

      assert.equal((await unstage({ all: true }, 'op-merge')).statusCode, 409);
      assert.equal((await unstage({ paths: ['shared.txt'] }, 'op-merge')).statusCode, 409);
      assert.equal((await unstage({ paths: ['both-add.txt'] }, 'op-merge')).statusCode, 409);
      assert.equal((await unstage({ paths: ['clean.txt'] }, 'op-merge')).statusCode, 409);
      assert.equal(fs.existsSync(path.join(mergeDir, '.git', 'MERGE_HEAD')), true);
      assert.equal(gitIn(mergeDir, 'ls-files', '-u'), unmergedBefore);

      // 2. Clean merge --no-commit (MERGE_HEAD present, zero unmerged entries).
      const mergeNoCommitDir = path.join(tmp, type, 'op-merge-nocommit');
      fs.mkdirSync(mergeNoCommitDir, { recursive: true });
      gitIn(mergeNoCommitDir, 'init', '-b', 'main');
      putFile(mergeNoCommitDir, 'a.txt', 'a\n');
      gitIn(mergeNoCommitDir, 'add', '-A');
      gitIn(mergeNoCommitDir, 'commit', '-m', 'base');
      gitIn(mergeNoCommitDir, 'checkout', '-b', 'feat');
      putFile(mergeNoCommitDir, 'b.txt', 'b\n');
      gitIn(mergeNoCommitDir, 'add', '-A');
      gitIn(mergeNoCommitDir, 'commit', '-m', 'feat');
      gitIn(mergeNoCommitDir, 'checkout', 'main');
      putFile(mergeNoCommitDir, 'c.txt', 'c\n');
      gitIn(mergeNoCommitDir, 'add', '-A');
      gitIn(mergeNoCommitDir, 'commit', '-m', 'main');
      gitIn(mergeNoCommitDir, 'merge', '--no-commit', '--no-ff', 'feat');
      sessions['op-merge-nc'] = { id: 'op-merge-nc', project_id: 'p', worktree_path: mergeNoCommitDir, status: 'active' };

      assert.equal((await status('op-merge-nc')).inProgressOp, 'merge');
      assert.equal((await unstage({ all: true }, 'op-merge-nc')).statusCode, 409);
      assert.equal((await unstage({ paths: ['b.txt'] }, 'op-merge-nc')).statusCode, 409);
      assert.equal(fs.existsSync(path.join(mergeNoCommitDir, '.git', 'MERGE_HEAD')), true);

      // 3. Cherry-pick conflict (CHERRY_PICK_HEAD).
      const cpDir = makeConflictBase('op-cp');
      assert.throws(() => gitIn(cpDir, 'cherry-pick', 'side'));
      sessions['op-cp'] = { id: 'op-cp', project_id: 'p', worktree_path: cpDir, status: 'active' };
      assert.equal((await status('op-cp')).inProgressOp, 'cherry-pick');
      assert.equal((await unstage({ all: true }, 'op-cp')).statusCode, 409);
      assert.equal((await unstage({ paths: ['clean.txt'] }, 'op-cp')).statusCode, 409);
      assert.equal(fs.existsSync(path.join(cpDir, '.git', 'CHERRY_PICK_HEAD')), true);

      // 4. Revert conflict (REVERT_HEAD).
      const revDir = path.join(tmp, type, 'op-revert');
      fs.mkdirSync(revDir, { recursive: true });
      gitIn(revDir, 'init', '-b', 'main');
      putFile(revDir, 'x.txt', '1\n');
      gitIn(revDir, 'add', '-A');
      gitIn(revDir, 'commit', '-m', 'c1');
      putFile(revDir, 'x.txt', '2\n');
      gitIn(revDir, 'add', '-A');
      gitIn(revDir, 'commit', '-m', 'c2');
      const c2 = gitIn(revDir, 'rev-parse', 'HEAD').trim();
      putFile(revDir, 'x.txt', '3\n');
      gitIn(revDir, 'add', '-A');
      gitIn(revDir, 'commit', '-m', 'c3');
      assert.throws(() => gitIn(revDir, 'revert', c2));
      sessions['op-rev'] = { id: 'op-rev', project_id: 'p', worktree_path: revDir, status: 'active' };
      assert.equal((await status('op-rev')).inProgressOp, 'revert');
      assert.equal((await unstage({ all: true }, 'op-rev')).statusCode, 409);
      assert.equal((await unstage({ paths: ['x.txt'] }, 'op-rev')).statusCode, 409);
      assert.equal(fs.existsSync(path.join(revDir, '.git', 'REVERT_HEAD')), true);

      // 5. Rebase conflict (rebase-merge), then finish rebase and verify leftover REBASE_HEAD does not block unstage.
      const rebDir = makeConflictBase('op-rebase');
      assert.throws(() => gitIn(rebDir, 'rebase', 'side'));
      sessions['op-reb'] = { id: 'op-reb', project_id: 'p', worktree_path: rebDir, status: 'active' };
      assert.equal((await status('op-reb')).inProgressOp, 'rebase');
      assert.equal((await unstage({ all: true }, 'op-reb')).statusCode, 409);
      assert.equal((await unstage({ paths: ['shared.txt'] }, 'op-reb')).statusCode, 409);
      assert.equal(fs.existsSync(path.join(rebDir, '.git', 'rebase-merge')), true);

      // Resolve conflicts and finish rebase; git leaves REBASE_HEAD behind.
      putFile(rebDir, 'shared.txt', 'resolved\n');
      putFile(rebDir, 'both-add.txt', 'resolved\n');
      gitIn(rebDir, 'rm', '-f', '--', 'del-us.txt', 'del-them.txt');
      gitIn(rebDir, 'add', 'shared.txt', 'both-add.txt');
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'rebase', '--continue'],
        { cwd: rebDir, env: { ...process.env, GIT_EDITOR: 'true' }, stdio: 'pipe' }
      );
      assert.equal(fs.existsSync(path.join(rebDir, '.git', 'rebase-merge')), false);
      assert.equal(fs.existsSync(path.join(rebDir, '.git', 'REBASE_HEAD')), true);
      putFile(rebDir, 'clean.txt', 'post-rebase-edit\n');
      gitIn(rebDir, 'add', 'clean.txt');
      assert.equal((await status('op-reb')).inProgressOp, null);
      assert.equal((await unstage({ paths: ['clean.txt'] }, 'op-reb')).statusCode, 200);
      gitIn(rebDir, 'add', 'clean.txt');
      assert.equal((await unstage({ all: true }, 'op-reb')).statusCode, 200);
      assert.deepEqual((await status('op-reb')).stagedFiles, []);

      // 6. Unmerged entries without MERGE_HEAD (stash pop conflict).
      const stashDir = path.join(tmp, type, 'op-stash-conflict');
      fs.mkdirSync(stashDir, { recursive: true });
      gitIn(stashDir, 'init', '-b', 'main');
      putFile(stashDir, 'c.txt', 'v1\n');
      putFile(stashDir, 'other.txt', 'o1\n');
      gitIn(stashDir, 'add', '-A');
      gitIn(stashDir, 'commit', '-m', 'base');
      putFile(stashDir, 'c.txt', 'stashed\n');
      gitIn(stashDir, 'stash');
      putFile(stashDir, 'c.txt', 'committed\n');
      gitIn(stashDir, 'add', '-A');
      gitIn(stashDir, 'commit', '-m', 'main-change');
      assert.throws(() => gitIn(stashDir, 'stash', 'pop'));
      putFile(stashDir, 'other.txt', 'o2\n');
      gitIn(stashDir, 'add', 'other.txt');
      sessions['op-stash'] = { id: 'op-stash', project_id: 'p', worktree_path: stashDir, status: 'active' };

      const stashSt = await status('op-stash');
      assert.equal(stashSt.inProgressOp, null);
      assert.deepEqual(
        stashSt.stagedFiles.find((f) => f.path === 'c.txt'),
        { status: 'U', path: 'c.txt', conflict: true }
      );
      const stashUnmerged = gitIn(stashDir, 'ls-files', '-u');
      assert.ok(stashUnmerged.length > 0);
      // unstage all and unstage conflicted file both return 409 and preserve conflict stages.
      assert.equal((await unstage({ all: true }, 'op-stash')).statusCode, 409);
      assert.equal((await unstage({ paths: ['c.txt'] }, 'op-stash')).statusCode, 409);
      assert.equal(gitIn(stashDir, 'ls-files', '-u'), stashUnmerged);
      // Unstaging an unrelated non-conflicted staged file still works without touching c.txt's stages.
      assert.equal((await unstage({ paths: ['other.txt'] }, 'op-stash')).statusCode, 200);
      assert.equal(gitIn(stashDir, 'ls-files', '-u'), stashUnmerged);
      assert.deepEqual((await status('op-stash')).stagedFiles, [{ status: 'U', path: 'c.txt', conflict: true }]);
    });

    test('unstages exact entries only without matching directory prefixes (file<->dir replacement & subdirs)', async () => {
      const dfDir = path.join(tmp, type, 'df-exact');
      fs.mkdirSync(dfDir, { recursive: true });
      gitIn(dfDir, 'init', '-b', 'main');
      putFile(dfDir, 'foo', 'orig-file\n');
      putFile(dfDir, 'dir/item', 'orig-dir-item\n');
      putFile(dfDir, 'sub/nested.txt', 'sub-v1\n');
      gitIn(dfDir, 'add', '-A');
      gitIn(dfDir, 'commit', '-m', 'base');

      // Scenario A: file `foo` replaced by directory `foo/` with `foo/bar` and `foo/baz`.
      fs.rmSync(path.join(dfDir, 'foo'));
      putFile(dfDir, 'foo/bar', 'bar\n');
      putFile(dfDir, 'foo/baz', 'baz\n');
      // Scenario B: directory `dir/item` replaced by file `dir`.
      fs.rmSync(path.join(dfDir, 'dir'), { recursive: true });
      putFile(dfDir, 'dir', 'now-a-file\n');
      // Scenario C: modified nested file under directory `sub/`.
      putFile(dfDir, 'sub/nested.txt', 'sub-v2\n');
      gitIn(dfDir, 'add', '-A');

      sessions['df'] = { id: 'df', project_id: 'p', worktree_path: dfDir, status: 'active' };

      // Scenario C: unstaging directory name `sub` must NOT touch `sub/nested.txt`.
      assert.equal((await unstage({ paths: ['sub'] }, 'df')).statusCode, 200);
      assert.ok((await status('df')).stagedFiles.some((f) => f.path === 'sub/nested.txt'));

      // Scenario B1: unstaging file `dir` must unstage ONLY `dir`, leaving `D dir/item` staged!
      assert.equal((await unstage({ paths: ['dir'] }, 'df')).statusCode, 200);
      let st = await status('df');
      assert.equal(st.stagedFiles.some((f) => f.path === 'dir'), false);
      assert.deepEqual(
        st.stagedFiles.find((f) => f.path === 'dir/item'),
        { status: 'D', path: 'dir/item' }
      );
      assert.equal(fs.readFileSync(path.join(dfDir, 'dir'), 'utf8'), 'now-a-file\n');

      // Scenario B2: re-stage `dir`, then unstaging `dir/item` alone while `A dir` is staged must return 409!
      gitIn(dfDir, 'add', '--', 'dir');
      assert.equal((await unstage({ paths: ['dir/item'] }, 'df')).statusCode, 409);
      assert.ok((await status('df')).stagedFiles.some((f) => f.path === 'dir'));
      // Unstaging both `['dir', 'dir/item']` together succeeds cleanly!
      assert.equal((await unstage({ paths: ['dir', 'dir/item'] }, 'df')).statusCode, 200);
      st = await status('df');
      assert.equal(st.stagedFiles.some((f) => f.path === 'dir' || f.path === 'dir/item'), false);
      assert.equal(fs.readFileSync(path.join(dfDir, 'dir'), 'utf8'), 'now-a-file\n');

      // Scenario A1: unstaging `foo/bar` leaves `D foo` and `A foo/baz` staged.
      assert.equal((await unstage({ paths: ['foo/bar'] }, 'df')).statusCode, 200);
      st = await status('df');
      assert.equal(st.stagedFiles.some((f) => f.path === 'foo/bar'), false);
      assert.deepEqual(st.stagedFiles.find((f) => f.path === 'foo'), { status: 'D', path: 'foo' });
      assert.deepEqual(st.stagedFiles.find((f) => f.path === 'foo/baz'), { status: 'A', path: 'foo/baz' });

      // Scenario A2: unstaging `foo` alone while `A foo/baz` is staged must return 409 and keep `foo/baz` staged!
      assert.equal((await unstage({ paths: ['foo'] }, 'df')).statusCode, 409);
      assert.ok((await status('df')).stagedFiles.some((f) => f.path === 'foo/baz'));

      // Scenario A3: unstaging `['foo', 'foo/baz']` together succeeds cleanly without touching working tree!
      assert.equal((await unstage({ paths: ['foo', 'foo/baz'] }, 'df')).statusCode, 200);
      st = await status('df');
      assert.equal(st.stagedFiles.some((f) => f.path === 'foo' || f.path === 'foo/baz'), false);
      assert.equal(fs.readFileSync(path.join(dfDir, 'foo/bar'), 'utf8'), 'bar\n');
      assert.equal(fs.readFileSync(path.join(dfDir, 'foo/baz'), 'utf8'), 'baz\n');

      // Unborn repo: unstaging directory prefix `dir` must NOT unstage `dir/file.txt`.
      const unbornDir = path.join(tmp, type, 'unborn-prefix');
      fs.mkdirSync(unbornDir, { recursive: true });
      gitIn(unbornDir, 'init', '-b', 'main');
      putFile(unbornDir, 'dir/file.txt', 'hello\n');
      gitIn(unbornDir, 'add', 'dir/file.txt');
      sessions['unborn-prefix'] = { id: 'unborn-prefix', project_id: 'p', worktree_path: unbornDir, status: 'active' };
      assert.equal((await unstage({ paths: ['dir'] }, 'unborn-prefix')).statusCode, 200);
      assert.deepEqual((await status('unborn-prefix')).stagedFiles, [{ status: 'A', path: 'dir/file.txt' }]);
    });

    test('preserves skip-worktree and assume-unchanged flags in sparse checkout without phantom D', async () => {
      const spDir = path.join(tmp, type, 'sparse-flags');
      fs.mkdirSync(spDir, { recursive: true });
      gitIn(spDir, 'init', '-b', 'main');
      putFile(spDir, 'keep/assume.txt', 'a1\n');
      putFile(spDir, 'keep/both.txt', 'b1\n');
      putFile(spDir, 'drop/sparse.txt', 's1\n');
      gitIn(spDir, 'add', '-A');
      gitIn(spDir, 'commit', '-m', 'base');

      gitIn(spDir, 'sparse-checkout', 'set', 'keep');
      assert.equal(fs.existsSync(path.join(spDir, 'drop/sparse.txt')), false);

      // Stage index modifications while preserving skip-worktree / assume-unchanged flags.
      const blobA = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: spDir, input: 'a2\n', encoding: 'utf8' }).trim();
      const blobB = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: spDir, input: 'b2\n', encoding: 'utf8' }).trim();
      const blobS = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: spDir, input: 's2\n', encoding: 'utf8' }).trim();
      gitIn(spDir, 'update-index', '--cacheinfo', `100644,${blobA},keep/assume.txt`);
      gitIn(spDir, 'update-index', '--cacheinfo', `100644,${blobB},keep/both.txt`);
      gitIn(spDir, 'update-index', '--cacheinfo', `100644,${blobS},drop/sparse.txt`);
      fs.rmSync(path.join(spDir, 'keep/both.txt'));
      gitIn(spDir, 'update-index', '--assume-unchanged', 'keep/assume.txt');
      gitIn(spDir, 'update-index', '--skip-worktree', 'keep/both.txt');
      gitIn(spDir, 'update-index', '--assume-unchanged', 'keep/both.txt');
      gitIn(spDir, 'update-index', '--skip-worktree', 'drop/sparse.txt');
      assert.deepEqual(
        gitIn(spDir, 'ls-files', '-v', '--', 'drop/sparse.txt', 'keep/assume.txt', 'keep/both.txt').trim().split('\n'),
        ['S drop/sparse.txt', 'h keep/assume.txt', 's keep/both.txt']
      );

      sessions['sparse'] = { id: 'sparse', project_id: 'p', worktree_path: spDir, status: 'active' };
      const before = await status('sparse');
      assert.deepEqual(
        before.stagedFiles.map((f) => f.path).sort(),
        ['drop/sparse.txt', 'keep/assume.txt', 'keep/both.txt']
      );

      assert.equal(
        (await unstage({ paths: ['drop/sparse.txt', 'keep/assume.txt', 'keep/both.txt'] }, 'sparse')).statusCode,
        200
      );

      const afterSt = await status('sparse');
      assert.deepEqual(afterSt.stagedFiles, []);
      assert.deepEqual(afterSt.unstagedFiles, []);
      const flags = gitIn(spDir, 'ls-files', '-v', '--', 'drop/sparse.txt', 'keep/assume.txt', 'keep/both.txt')
        .trim()
        .split('\n');
      assert.deepEqual(flags, ['S drop/sparse.txt', 'h keep/assume.txt', 's keep/both.txt']);
    });

    test('performs rename unstage in one atomic update-index call and never runs ls-files on parent prefixes', async () => {
      const atomicDir = path.join(tmp, type, 'atomic-rename');
      fs.mkdirSync(atomicDir, { recursive: true });
      gitIn(atomicDir, 'init', '-b', 'main');
      putFile(atomicDir, 'deep/nested/old.txt', 'line 1\nline 2\n');
      putFile(atomicDir, 'deep/sibling.txt', 'sib\n');
      gitIn(atomicDir, 'add', '-A');
      gitIn(atomicDir, 'commit', '-m', 'base');
      gitIn(atomicDir, 'mv', 'deep/nested/old.txt', 'deep/nested/new.txt');

      const seen: Array<{ command: string; input?: string }> = [];
      class SpyWorkspace extends WorkspaceService {
        override async runCommand(
          proj: ProjectConfig,
          command: string,
          cwdOverride?: string,
          opts?: { rawStdout?: boolean; maxBuffer?: number; input?: string }
        ) {
          seen.push({ command, input: opts?.input });
          return super.runCommand(proj, command, cwdOverride, opts);
        }
      }

      const spy = new SpyWorkspace();
      const res = await spy.unstageFiles(project, ['deep/nested/new.txt'], atomicDir);
      assert.equal(res.exitCode, 0, res.stderr);

      // Exactly one update-index call (atomic --index-info carrying both removal and restore).
      const updateCalls = seen.filter((c) => c.command.includes('update-index'));
      assert.equal(updateCalls.length, 1);
      assert.ok(updateCalls[0].command.includes('--index-info'));
      assert.ok(updateCalls[0].input?.includes('0 0000000000000000000000000000000000000000\tdeep/nested/new.txt\0'));
      assert.ok(updateCalls[0].input?.includes('\tdeep/nested/old.txt\0'));

      // ls-files must NEVER be passed parent directory prefixes (`deep` or `deep/nested`).
      for (const call of seen.filter((c) => c.command.includes('ls-files'))) {
        const items = (call.input || '').split('\0').filter(Boolean);
        assert.equal(items.includes(':(top,literal)deep'), false);
        assert.equal(items.includes(':(top,literal)deep/nested'), false);
      }

      // Verify both rename paths were unstaged and working tree is untouched.
      assert.equal(gitIn(atomicDir, 'diff', '--cached', '--name-only').trim(), '');
      assert.equal(fs.existsSync(path.join(atomicDir, 'deep/nested/old.txt')), false);
      assert.equal(fs.readFileSync(path.join(atomicDir, 'deep/nested/new.txt'), 'utf8'), 'line 1\nline 2\n');
    });
  });
}
