import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  buildCommitMessagePrompt, loadCommitFormats, readGitmessage, resolveCommitFormat, saveCommitFormats,
} from '../src/commitFormat.js';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-format-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'repo');
  fs.mkdirSync(cwd);
  return { cwd, config: path.join(root, 'config'), file: path.join(cwd, '.gitmessage') };
}

const formats = {
  WORK: { label: 'Ticket', template: '[ABC-123] subject' },
  PERSONAL: { label: '', template: 'area — change' },
  EXTRAS: { label: 'Unused', template: '  ' },
};

test('repository template takes precedence over the domain', t => {
  const { cwd, config, file } = fixture(t);
  saveCommitFormats(config, formats);
  fs.writeFileSync(file, '  repo subject\n\nbody\n');
  assert.deepEqual(resolveCommitFormat(cwd, 'WORK', config), {
    domain: 'WORK', source: 'gitmessage', label: '.gitmessage',
    template: 'repo subject\n\nbody', hasGitmessage: true,
  });
});

test('blank repository template falls back to the selected domain only', t => {
  const { cwd, config, file } = fixture(t);
  saveCommitFormats(config, formats);
  fs.writeFileSync(file, ' \n');
  assert.deepEqual(resolveCommitFormat(cwd, 'WORK', config), {
    domain: 'WORK', source: 'domain', ...formats.WORK, hasGitmessage: false,
  });
  assert.deepEqual(resolveCommitFormat(cwd, 'PERSONAL', config), {
    domain: 'PERSONAL', source: 'domain', label: 'PERSONAL format',
    template: formats.PERSONAL.template, hasGitmessage: false,
  });
  assert.equal(resolveCommitFormat(cwd, 'EXTRAS', config).source, 'default');
});

test('missing config uses Conventional Commits and keeps the diff limit', t => {
  const { cwd, config } = fixture(t);
  const resolved = resolveCommitFormat(cwd, 'WORK', config);
  assert.equal(resolved.source, 'default');
  assert.equal(resolved.label, 'Conventional Commits');
  const prompt = buildCommitMessagePrompt(resolved, { status: '', stat: '', diff: 'x'.repeat(12001) });
  assert.match(prompt, /Conventional Commits 1\.0\.0/);
  assert.match(prompt, /Use a standard type/);
  assert.ok(prompt.endsWith('x'.repeat(12000) + '\n... (diff truncated)'));
});

test('all sources preserve strict output rules and git context', t => {
  const { cwd, config, file } = fixture(t);
  saveCommitFormats(config, formats);
  const domain = resolveCommitFormat(cwd, 'WORK', config);
  const fallback = resolveCommitFormat(cwd, 'EXTRAS', config);
  fs.writeFileSync(file, 'repo format');
  for (const format of [fallback, domain, resolveCommitFormat(cwd, 'WORK', config)]) {
    const prompt = buildCommitMessagePrompt(format, { status: 'M file', stat: '1 insertion', diff: '+hello' });
    if (format.source !== 'default') {
      assert.ok(prompt.includes(format.template));
      assert.doesNotMatch(prompt, /Use a standard type/);
    }
    assert.match(prompt, /ONLY the raw commit message.*no markdown code fences.*no preamble/);
    assert.match(prompt, /NEVER.*Co-Authored-By.*Signed-off-by.*Generated with.*AI attribution/);
    assert.match(prompt, /M file.*1 insertion.*\+hello/s);
  }
});

test('rejects symlinks, directories and files over 16 KiB', t => {
  const { cwd, file, config } = fixture(t);
  saveCommitFormats(config, formats);
  fs.symlinkSync(path.join(config, 'commit-formats.json'), file);
  assert.equal(readGitmessage(cwd), null);
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'x'.repeat(16384));
  assert.equal(readGitmessage(cwd)?.length, 16384);
  fs.appendFileSync(file, 'x');
  assert.equal(readGitmessage(cwd), null);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal(readGitmessage(cwd), null);
});

test('normalizes example config and rejects invalid saves without replacing valid settings', t => {
  const { config } = fixture(t);
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, 'commit-formats.example.json'), JSON.stringify({ WORK: formats.WORK }));
  fs.writeFileSync(path.join(config, 'commit-formats.json'), '{');
  assert.deepEqual(loadCommitFormats(config).WORK, formats.WORK);
  assert.deepEqual(loadCommitFormats(config).PERSONAL, { label: 'Conventional Commits', template: '' });
  saveCommitFormats(config, formats);
  assert.throws(() => saveCommitFormats(config, { ...formats, WORK: { label: 'Bad', template: 42 } }), TypeError);
  assert.deepEqual(loadCommitFormats(config), formats);
});
