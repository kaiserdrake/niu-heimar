import type { NavId, ViewId } from '../types';

const VALID_VIEW_IDS: ReadonlySet<ViewId> = new Set(['chat', 'tui', 'diff', 'preview', 'git']);

// Older links and storage put global tmux in the workspace view slot.
export function workspaceRoute(view: string | null, fallback: ViewId = 'chat'): {
  activeNav: NavId;
  activeView: ViewId;
} {
  return {
    activeNav: view === 'tmux' ? 'tmux' : 'workspace',
    activeView: VALID_VIEW_IDS.has(view as ViewId) ? (view as ViewId) : fallback,
  };
}
