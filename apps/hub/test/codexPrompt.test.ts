import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codexApprovalPrompt } from '../src/codexPrompt.js';

const grant = [
  '• I need to write outside the workspace.',
  '  Would you like to grant these permissions?',
  '  Reason: update the shared vault',
  '  Permission rule: write `/home/u/.vault`',
  '› 1. Yes, grant these permissions for this turn (y)',
  '  2. Yes, grant these permissions for this session (a)',
  '  3. No, continue without permissions (n)',
  '  Press enter to confirm or esc to cancel',
].join('\n');

test('an open approval menu is recognised', () => {
  assert.equal(codexApprovalPrompt(grant), 'Would you like to grant these permissions?');
  assert.equal(
    codexApprovalPrompt('Would you like to run the following command?\n$ ls\n› 1. Yes, proceed (y)\n  2. No (esc)'),
    'Would you like to run the following command?'
  );
});

test('answered prompts and quoted wording are not', () => {
  assert.equal(codexApprovalPrompt(`${grant}\n• Done.\n› Ask Codex to do anything\n  ? for shortcuts`), null);
  assert.equal(codexApprovalPrompt('• Codex asks "Would you like to grant these permissions?" here.\n› 1. Yes'), null);
  assert.equal(codexApprovalPrompt('Would you like to grant these permissions?\n  1. Yes\n  2. No'), null);
});

test('detects the folder trust screen', () => {
  const screen = [
    '  Folder access',
    '  /home/user/project',
    '  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.',
    '› 1. Trust and continue',
    '  2. Back to Agent Command Center',
    '  enter continue · esc back · ^c quit',
  ].join('\n');
  assert.equal(codexApprovalPrompt(screen), 'Trust this folder?');
});
