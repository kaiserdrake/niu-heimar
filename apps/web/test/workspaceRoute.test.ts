import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceRoute } from '../src/lib/workspaceRoute';

test('legacy tmux storage falls back to ADE and a legacy link preserves the saved workspace', () => {
  assert.deepEqual(workspaceRoute('tmux'), { activeNav: 'tmux', activeView: 'chat' });
  assert.deepEqual(workspaceRoute('tmux', 'tui'), { activeNav: 'tmux', activeView: 'tui' });
  assert.deepEqual(workspaceRoute('diff', 'tui'), { activeNav: 'workspace', activeView: 'diff' });
});

test('a saved Preview view or a Preview link over another saved view opens ADE', () => {
  const ade = { activeNav: 'workspace', activeView: 'chat' };
  assert.deepEqual(workspaceRoute('preview'), ade);
  assert.deepEqual(workspaceRoute('preview', 'tui'), ade);
});
