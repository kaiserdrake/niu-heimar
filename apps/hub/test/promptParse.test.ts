import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFreeTextLabel, parseBlockedTerminalPrompt } from '../src/promptParse.js';

test('free-text labels from Claude Code, Codex and agy menus are flagged', () => {
  for (const l of [
    'Type something else.',
    'Type something.',
    'Chat about this',
    'Other',
    'Other (please specify)',
    'No, and tell Claude what to do differently (esc)',
    'No, and tell Codex how to proceed (esc)',
    'Custom answer',
    'Write your own instructions',
  ]) {
    assert.equal(isFreeTextLabel(l), true, l);
  }
});

test('ordinary choices are not free text', () => {
  for (const l of [
    'Yes',
    'Yes, allow all edits during this session (shift+tab)',
    "Yes, and don't ask again for this command",
    'No, keep planning',
    'Yes, proceed (y)',
    'Allow always',
    'Deny',
    'Customer database',
  ]) {
    assert.equal(isFreeTextLabel(l), false, l);
  }
});

test('parser marks only the free-text option and keeps keys', () => {
  const raw = [
    'Which approach should I take?',
    '  1. Refactor in place',
    '❯ 2. Rewrite the module',
    '  3. Type something else.',
  ].join('\n');
  const { options } = parseBlockedTerminalPrompt(raw, '');
  assert.deepEqual(options.map((o) => o.freeText), [undefined, undefined, true]);
  assert.deepEqual(options[2].keys, ['3']);
});

test('Codex shortcuts and y/n fallbacks are untouched', () => {
  const codex = parseBlockedTerminalPrompt('Would you like to run?\n› 1. Yes, proceed (y)\n  2. No, tell Codex what to do differently (esc)', '');
  assert.deepEqual(codex.options.map((o) => o.keys), [['y'], ['Escape']]);
  assert.equal(codex.options[0].freeText, undefined);
  assert.equal(codex.options[1].freeText, undefined);
  const yn = parseBlockedTerminalPrompt('Proceed? [y/n]', '');
  assert.ok(yn.options.every((o) => o.freeText === undefined));
});

test('Claude Auto startup selects acceptance one row below the default exit', () => {
  const raw = [
    'WARNING: Claude Code running in Bypass Permissions mode',
    '  Only continue if you accept the risks.',
    '',
    '❯ No, exit',
    '  Yes, I accept',
    '  enter to confirm · esc to cancel',
  ].join('\r\n');
  const { options, preview } = parseBlockedTerminalPrompt(raw, '');
  assert.deepEqual(options, [
    { id: 'opt-1', label: 'No, exit', kind: 'deny', keys: ['Enter'], keyHint: '↵' },
    { id: 'opt-2', label: 'Yes, I accept', kind: 'approve', keys: ['Down', 'Enter'], keyHint: '↓↵' },
  ]);
  assert.match(preview, /Only continue/);
  assert.doesNotMatch(preview, /No, exit|Yes, I accept|enter to confirm/);
});

test('cursor menus navigate both ways and stop at URLs and long prose', () => {
  const raw = [
    '  https://example.org',
    '  First',
    '  Second',
    '› Third',
    '  Fourth',
    '  Fifth',
    '  ' + 'Long prose '.repeat(10),
  ].join('\n');
  const { options } = parseBlockedTerminalPrompt(raw, '');
  assert.deepEqual(options.map(o => o.keys), [
    ['Up', 'Up', 'Enter'], ['Up', 'Enter'], ['Enter'], ['Down', 'Enter'], ['Down', 'Down', 'Enter'],
  ]);
});
