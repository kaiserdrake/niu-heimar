/**
 * Route tests against temp git repos, run for a local project and again for an
 * "SSH" project whose `ssh` is a stub that runs the remote command locally.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import Fastify from 'fastify';
import { registerFileRoutes } from '../src/fileRoutes.js';
import type { ProjectConfig, SessionRecord } from '../src/types.js';
import { WorkspaceService } from '../src/workspace.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-files-'));
process.env.NIU_STATE_DIR = path.join(tmp, 'state');
process.env.NIU_VAULT_DIR = path.join(tmp, 'vault');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, 'ssh'),
  '#!/bin/sh\nwhile [ $# -gt 2 ]; do shift; done\n[ "$1" = offline ] && { echo "connect timed out" >&2; exit 255; }\nexec sh -c "$2"\n',
  { mode: 0o755 }
);
process.env.PATH = `${bin}:${process.env.PATH}`;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makeRepo(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      stdio: 'pipe',
    });
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  git('init', '-b', 'main');
  put('.gitignore', 'ignored_dir/\n*.log\n');
  put('modified.txt', 'a\n');
  put('deleted.txt', 'a\n');
  put('old name.txt', 'rename me\nrename me\n');
  put('conflict.txt', 'base\n');
  put('src/keep.ts', 'x\n');
  git('add', '-A');
  git('commit', '-m', 'base');
  git('checkout', '-b', 'other');
  put('conflict.txt', 'theirs\n');
  git('commit', '-am', 'theirs');
  git('checkout', 'main');
  put('conflict.txt', 'ours\n');
  git('commit', '-am', 'ours');
  assert.throws(() => git('merge', 'other'));
  put('modified.txt', 'b\n');
  fs.rmSync(path.join(root, 'deleted.txt'));
  git('mv', 'old name.txt', 'new name.txt');
  put('staged.txt', 's\n');
  git('add', 'staged.txt');
  put('untracked.txt', 'u\n');
  put('ignored_dir/x', 'i\n');
  put('debug.log', 'i\n');
}

for (const type of ['local', 'ssh'] as const) {
  describe(`file routes (${type})`, async () => {
    const root = path.join(tmp, type, "space it's");
    const outside = path.join(tmp, type, 'outside');
    makeRepo(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'precious'), 'keep');

    const project = { id: 'p', name: 'p', path: root, type, sshAlias: 'fake', host: 'fake', domain: 'PERSONAL' } as ProjectConfig;
    const sessions: Record<string, Partial<SessionRecord>> = {
      s: { id: 's', project_id: 'p', worktree_path: null, status: 'active' },
      sub: { id: 'sub', project_id: 'p', worktree_path: path.join(root, 'src'), status: 'active' },
      old: { id: 'old', project_id: 'p', worktree_path: null, status: 'archived' },
      gone: { id: 'gone', project_id: 'p', worktree_path: path.join(tmp, 'nope'), status: 'active' },
      off: { id: 'off', project_id: 'off', worktree_path: null, status: 'active' },
    };
    const app = Fastify({ bodyLimit: 64 * 1024 * 1024 });
    registerFileRoutes(app, {
      getSession: (id) => sessions[id] as SessionRecord | undefined,
      getProject: (id) => (id === 'off' ? { ...project, type: 'ssh', sshAlias: 'offline' } : project),
      workspace: new WorkspaceService(),
    });
    after(() => app.close());

    const url = (suffix = '', sid = 's') => `/api/sessions/${sid}/files${suffix}`;
    const q = (p: string) => `?path=${encodeURIComponent(p)}`;
    const list = (p = '', sid = 's') => app.inject({ url: url(q(p), sid) });
    const mkdir = (p: string, sid = 's') => app.inject({ method: 'POST', url: url('/mkdir', sid), payload: { path: p } });
    const del = (p: string, recursive = false, sid = 's') =>
      app.inject({ method: 'DELETE', url: url(q(p) + (recursive ? '&recursive=1' : ''), sid) });
    const upload = (dir: string, files: Array<[string, string | Buffer]>, onConflict?: string, sid = 's') =>
      app.inject({
        method: 'POST',
        url: url('/upload', sid),
        payload: { dir, onConflict, files: files.map(([name, body]) => ({ name, dataBase64: Buffer.from(body).toString('base64') })) },
      });
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
    const exists = (rel: string) => fs.existsSync(path.join(root, rel));
    const leftovers = () => fs.readdirSync(root, { recursive: true }).filter((f) => String(f).includes('niu-upload'));

    test('lists a directory with ignored and locked flags, folders first', async () => {
      fs.writeFileSync(path.join(root, '.env'), 'X=1');
      fs.writeFileSync(path.join(root, '.env.example'), 'X=');
      const res = await list();
      assert.equal(res.statusCode, 200, res.body);
      const body = res.json();
      assert.equal(body.truncated, false);
      assert.deepEqual(body.entries.slice(0, 3).map((e: { name: string }) => e.name), ['.git', 'ignored_dir', 'src']);
      const by = Object.fromEntries(body.entries.map((e: { name: string }) => [e.name, e]));
      assert.equal(by.ignored_dir.ignored, true);
      assert.equal(by['debug.log'].ignored, true);
      assert.equal(by['modified.txt'].ignored, false);
      assert.equal(by['modified.txt'].size, 2);
      assert.equal(by['.git'].locked, true);
      assert.equal(by['.env'].locked, true);
      assert.equal(by['.env.example'].locked, undefined);
      assert.equal((await list('ignored_dir')).json().entries[0].ignored, true);
      assert.equal((await list('.git')).statusCode, 403);
      assert.equal((await list('nope')).statusCode, 404);
      assert.equal((await list('modified.txt')).statusCode, 400);
      assert.equal((await list('../')).statusCode, 400);
      fs.rmSync(path.join(root, '.env'));
      fs.rmSync(path.join(root, '.env.example'));
    });

    test('reports git status for every kind, relative to the space root', async () => {
      const res = await app.inject({ url: url('/status') });
      assert.equal(res.statusCode, 200, res.body);
      const kinds = Object.fromEntries(res.json().entries.map((e: { path: string; kind: string }) => [e.path, e.kind]));
      assert.deepEqual(kinds, {
        'modified.txt': 'modified',
        'deleted.txt': 'deleted',
        'new name.txt': 'renamed',
        'staged.txt': 'added',
        'untracked.txt': 'untracked',
        'conflict.txt': 'conflict',
      });
      fs.writeFileSync(path.join(root, 'src/keep.ts'), 'changed\n');
      const sub = (await app.inject({ url: url('/status', 'sub') })).json();
      assert.deepEqual(sub.entries.map((e: { path: string }) => e.path), ['keep.ts']);
    });

    test('download keeps bytes intact and refuses protected, linked and non-regular paths', async () => {
      const bytes = Buffer.from([0, 255, 10, 13, 0, 128]);
      fs.writeFileSync(path.join(root, "bin 'x'.dat"), bytes);
      fs.writeFileSync(path.join(root, '.env'), 'X=1');
      fs.symlinkSync(path.join(outside, 'precious'), path.join(root, 'sneaky'));
      const get = (p: string, sid = 's') => app.inject({ url: url('/download', sid) + q(p) });
      const res = await get("bin 'x'.dat");
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.rawPayload, bytes);
      assert.match(String(res.headers['content-disposition']), /^attachment; filename\*=UTF-8''bin%20%27x%27\.dat$/);
      assert.equal((await get('src/keep.ts', 'old')).statusCode, 200);
      for (const [p, code] of [['.env', 403], ['.git/HEAD', 403], ['sneaky', 403], ['src', 400], ['nope', 404], ['../x', 400]] as const) {
        assert.equal((await get(p)).statusCode, code, p);
      }
      for (const p of ["bin 'x'.dat", '.env', 'sneaky']) fs.rmSync(path.join(root, p));
    });

    test('mkdir', async () => {
      const res = await mkdir('src/new dir');
      assert.equal(res.statusCode, 201, res.body);
      assert.ok(fs.statSync(path.join(root, 'src/new dir')).isDirectory());
      assert.equal((await mkdir('src/new dir')).statusCode, 409);
      assert.equal((await mkdir('missing/x')).statusCode, 404);
      assert.equal((await mkdir('.git/x')).statusCode, 403);
      assert.equal((await mkdir('src/..')).statusCode, 400);
      assert.equal((await mkdir('src/')).statusCode, 400);
    });

    test('upload: fail, replace, rename', async () => {
      const bytes = Buffer.from([0, 1, 2, 255, 10, 0]);
      const first = await upload('src', [['bin data.dat', bytes], ['.env.example', 'A=']]);
      assert.equal(first.statusCode, 201, first.body);
      assert.deepEqual(fs.readFileSync(path.join(root, 'src/bin data.dat')), bytes);

      const clash = await upload('src', [['fresh.txt', 'f'], ['keep.ts', 'new']]);
      assert.equal(clash.statusCode, 409);
      assert.deepEqual(clash.json().conflicts, ['keep.ts']);
      assert.equal(exists('src/fresh.txt'), false);

      fs.chmodSync(path.join(root, 'src/keep.ts'), 0o755);
      const replaced = await upload('src', [['keep.ts', 'replaced']], 'replace');
      assert.deepEqual(replaced.json().written, [{ path: 'src/keep.ts', size: 8, replaced: true }]);
      assert.equal(read('src/keep.ts'), 'replaced');
      assert.equal(fs.statSync(path.join(root, 'src/keep.ts')).mode & 0o777, 0o755);

      const renamed = await upload('src', [['keep.ts', 'third']], 'rename');
      assert.equal(renamed.json().written[0].path, 'src/keep (1).ts');
      assert.equal(read('src/keep.ts'), 'replaced');
      assert.equal(read('src/keep (1).ts'), 'third');

      assert.equal((await upload('', [['.env', 'S=1']])).statusCode, 403);
      assert.equal((await upload('.git', [['x', 'y']])).statusCode, 403);
      assert.equal((await upload('', [['a\\b', 'y']])).statusCode, 400);
      assert.equal((await upload('', [['../../escape', 'y']])).json().written[0].path, 'escape');
      const partial = await upload('', [['one', '1'], ['src', 'dir clash']], 'replace');
      assert.equal(partial.statusCode, 409, partial.body);
      assert.deepEqual(partial.json().written.map((w: { path: string }) => w.path), ['one']);
      assert.deepEqual(leftovers(), []);
    });

    test('.env templates at the root can be uploaded, renamed, replaced and deleted', async () => {
      for (const [mode, written] of [
        ['fail', '.env.sample'],
        ['rename', '.env (1).sample'],
        ['replace', '.env.sample'],
      ]) {
        const res = await upload('', [['.env.sample', mode]], mode);
        assert.equal(res.statusCode, 201, res.body);
        assert.equal(res.json().written[0].path, written);
      }
      assert.equal((await del('.env.sample')).statusCode, 200);
      assert.equal((await mkdir('.env.template')).statusCode, 201);
      assert.equal((await list('.env.template')).statusCode, 200);
      assert.equal((await del('.env.template', true)).statusCode, 200);
    });

    test('upload limits', async () => {
      const big = await upload('', [['big', Buffer.alloc(25 * 1024 * 1024 + 1)]]);
      assert.equal(big.statusCode, 413);
      const half = Buffer.alloc(24.5 * 1024 * 1024);
      assert.equal((await upload('', [['a1', half], ['a2', half]])).statusCode, 413);
      assert.equal(exists('a1'), false);
    });

    test('symlinks cannot be used to escape or alias protected directories', async () => {
      fs.symlinkSync(outside, path.join(root, 'link'));
      fs.symlinkSync('.git', path.join(root, 'gitlink'));
      for (const dir of ['link', 'gitlink']) {
        assert.equal((await mkdir(`${dir}/x`)).statusCode, 403, dir);
        assert.equal((await upload(dir, [['x', 'y']])).statusCode, 403, dir);
        assert.equal((await list(dir)).statusCode, 403, dir);
      }
      assert.equal((await del('link/precious')).statusCode, 403);
      assert.deepEqual(fs.readdirSync(outside), ['precious']);
      const entry = (await list()).json().entries.find((e: { name: string }) => e.name === 'link');
      assert.equal(entry.type, 'symlink');

      // Deleting or replacing a link acts on the link itself.
      assert.equal((await del('link', true)).statusCode, 200);
      assert.equal(exists('link'), false);
      fs.symlinkSync(path.join(outside, 'precious'), path.join(root, 'flink'));
      assert.equal((await upload('', [['flink', 'mine']], 'replace')).statusCode, 201);
      assert.equal(fs.readFileSync(path.join(outside, 'precious'), 'utf8'), 'keep');
      assert.equal(read('flink'), 'mine');
      await del('gitlink');
      assert.ok(exists('.git/HEAD'));
    });

    test('delete', async () => {
      fs.mkdirSync(path.join(root, 'tree/a'), { recursive: true });
      fs.writeFileSync(path.join(root, 'tree/a/f'), '1');
      fs.symlinkSync(outside, path.join(root, 'tree/out'));
      assert.equal((await del('tree')).statusCode, 409);
      const res = await del('tree', true);
      assert.deepEqual(res.json(), { deleted: 'tree', count: 4 });
      assert.equal(exists('tree'), false);
      assert.ok(fs.existsSync(path.join(outside, 'precious')));
      assert.equal((await del('tree')).statusCode, 404);
      fs.mkdirSync(path.join(root, 'empty'));
      assert.equal((await del('empty')).statusCode, 200);
      for (const p of ['', '.git', '.git/HEAD']) assert.equal((await del(p, true)).statusCode, 403, p);
      assert.ok(exists('.git/HEAD'));
    });

    test('a folder holding a nested git repo is never deleted', async () => {
      // `.git` directory deep down, and a `.git` file as used by submodules and worktrees.
      fs.mkdirSync(path.join(root, 'nest/a/b/.git'), { recursive: true });
      fs.writeFileSync(path.join(root, 'nest/a/b/.git/HEAD'), 'ref');
      fs.mkdirSync(path.join(root, 'linked/mod'), { recursive: true });
      fs.writeFileSync(path.join(root, 'linked/mod/.git'), 'gitdir: x');
      for (const dir of ['nest', 'nest/a', 'nest/a/b', 'linked', 'linked/mod']) {
        const res = await del(dir, true);
        assert.equal(res.statusCode, 403, `${dir}: ${res.body}`);
      }
      assert.ok(exists('nest/a/b/.git/HEAD'));
      assert.ok(exists('linked/mod/.git'));
    });

    test('upload conflict naming is the same locally and over SSH', async () => {
      const cases = [
        ['prod.env', 'prod (1).env'],
        ['my.tar.gz', 'my.tar (1).gz'],
        ['.gitignore2', '.gitignore2 (1)'],
        ['noext', 'noext (1)'],
        ['trail.', 'trail (1).'],
        ["q'uote.env", "q'uote (1).env"],
      ];
      fs.mkdirSync(path.join(root, 'names'));
      for (const [name, second] of cases) {
        for (const [mode, written] of [['fail', name], ['rename', second], ['replace', name]]) {
          const res = await upload('names', [[name, mode]], mode);
          assert.equal(res.statusCode, 201, `${name} ${mode}: ${res.body}`);
          assert.equal(res.json().written[0].path, `names/${written}`);
        }
      }
      assert.deepEqual(leftovers(), []);
    });

    if (type === 'ssh') {
      test('the no-hard-link fallback never reports a clobber-refused write as success', async () => {
        const ln = path.join(bin, 'ln');
        try {
          // `ln` unsupported: the `mv -n` fallback still places the file.
          fs.writeFileSync(ln, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
          assert.equal((await upload('', [['nolink', 'mine']])).statusCode, 201);
          assert.equal(read('nolink'), 'mine');
          // Target appears between the existence check and the move.
          fs.writeFileSync(ln, '#!/bin/sh\nprintf theirs > "$4"\nexit 1\n', { mode: 0o755 });
          for (const mode of ['fail', 'rename']) {
            const res = await upload('', [[`raced-${mode}`, 'mine']], mode);
            assert.equal(res.statusCode, 409, res.body);
            assert.deepEqual(res.json().written, []);
            assert.equal(read(`raced-${mode}`), 'theirs');
          }
          assert.deepEqual(leftovers(), []);
        } finally {
          fs.rmSync(ln, { force: true });
        }
      });
    }

    test('.protected-paths and .env survive deletion of their parent', async () => {
      fs.mkdirSync(path.join(root, 'cfg/vault'), { recursive: true });
      fs.writeFileSync(path.join(root, 'cfg/vault/k'), '1');
      fs.writeFileSync(path.join(root, '.protected-paths'), '# comment\nvault/\n');
      assert.equal((await del('cfg', true)).statusCode, 403);
      assert.equal((await del('cfg/vault', true)).statusCode, 403);
      assert.equal((await mkdir('cfg/vault/x')).statusCode, 403);
      assert.equal((await list('cfg/vault')).statusCode, 403);
      assert.equal((await del('.protected-paths')).statusCode, 403);
      assert.ok(exists('cfg/vault/k'));
      fs.rmSync(path.join(root, '.protected-paths'));
      fs.writeFileSync(path.join(root, 'cfg/.env'), 'S=1');
      assert.equal((await del('cfg', true)).statusCode, 403);
      assert.ok(exists('cfg/.env'));
    });

    test('archived, missing and offline sessions', async () => {
      assert.equal((await list('', 'old')).statusCode, 200);
      assert.equal((await mkdir('x', 'old')).statusCode, 403);
      assert.equal((await del('one', false, 'old')).statusCode, 403);
      assert.equal((await upload('', [['x', 'y']], undefined, 'old')).statusCode, 403);
      assert.equal((await list('', 'nobody')).statusCode, 404);
      assert.equal((await list('', 'gone')).statusCode, 404);
      assert.equal((await list('', 'off')).statusCode, 502);
    });

    test('a directory outside any repo lists without status', async () => {
      const bare = path.join(tmp, type, 'bare');
      fs.mkdirSync(bare);
      fs.writeFileSync(path.join(bare, 'f'), '');
      sessions.bare = { id: 'bare', project_id: 'p', worktree_path: bare, status: 'active' };
      assert.equal((await list('', 'bare')).json().entries.length, 1);
      assert.deepEqual((await app.inject({ url: url('/status', 'bare') })).json(), { isRepo: false, entries: [] });
    });
  });
}
