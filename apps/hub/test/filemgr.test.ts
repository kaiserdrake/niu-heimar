import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FileMgrError, numberedName, parsePorcelainV2, resolveSpacePath, validateName } from '../src/filemgr.js';

const status = (fn: () => unknown) => {
  try {
    fn();
    return 200;
  } catch (err) {
    assert.ok(err instanceof FileMgrError);
    return err.statusCode;
  }
};

test('resolveSpacePath', () => {
  const globs = ['secrets/', '*.pem'];
  const table: Array<[string, number, string?]> = [
    ['', 200, ''],
    ['.', 200, ''],
    ['a//b/', 200, 'a/b'],
    ['./a', 200, 'a'],
    ['.env.example', 200, '.env.example'],
    ['.gitignore', 200, '.gitignore'],
    ['../x', 400],
    ['a/../../x', 400],
    ['/etc', 400],
    ['a\\b', 400],
    ['a\0b', 400],
    ['.git', 403],
    ['.git/config', 403],
    ['sub/.GIT/x', 403],
    ['.env', 403],
    ['a/.env.local', 403],
    ['.env.d/x.example', 403],
    ['.protected-paths', 403],
    ['secrets/key', 403],
    ['a/cert.pem', 403],
  ];
  for (const [input, code, out] of table) {
    assert.equal(status(() => resolveSpacePath(input, globs)), code, JSON.stringify(input));
    if (out !== undefined) assert.equal(resolveSpacePath(input, globs), out);
  }
});

test('validateName', () => {
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\0', 'x'.repeat(256), undefined]) {
    assert.equal(status(() => validateName(bad)), 400, String(bad));
  }
  for (const ok of ['a', 'my file (1).txt', '.hidden', "it's"]) assert.equal(validateName(ok), ok);
});

test('numberedName', () => {
  assert.equal(numberedName('a.tar.gz', 2), 'a.tar (2).gz');
  assert.equal(numberedName('.gitignore', 1), '.gitignore (1)');
});

test('parsePorcelainV2 rebases paths and survives odd names', () => {
  const h = '100644 100644 100644 aaaa bbbb';
  const out = [
    `1 .M N... ${h} sub/mod file.txt`,
    `2 R. N... ${h} R100 sub/new name.txt`,
    'sub/old name.txt',
    'u UU N... 100644 100644 100644 100644 aaaa bbbb cccc sub/conflict',
    '? sub/line\nbreak',
    `1 AD N... ${h} sub/gone`,
    `1 M. N... ${h} elsewhere/x`,
    '',
  ].join('\0');
  assert.deepEqual(
    parsePorcelainV2(out, 'sub/').map((e) => [e.path, e.kind, e.origPath]),
    [
      ['mod file.txt', 'modified', undefined],
      ['new name.txt', 'renamed', 'old name.txt'],
      ['conflict', 'conflict', undefined],
      ['line\nbreak', 'untracked', undefined],
      ['gone', 'deleted', undefined],
    ]
  );
});
