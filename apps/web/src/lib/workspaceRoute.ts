import type { NavId, ViewId } from '../types';

const VALID_VIEW_IDS: ReadonlySet<ViewId> = new Set(['chat', 'tui', 'diff', 'git']);

// Older links and storage put global tmux in the workspace view slot.
export function workspaceRoute(view: string | null, fallback: ViewId = 'chat'): {
  activeNav: NavId;
  activeView: ViewId;
} {
  if (view === 'preview') return { activeNav: 'workspace', activeView: 'chat' };
  return {
    activeNav: view === 'tmux' ? 'tmux' : 'workspace',
    activeView: VALID_VIEW_IDS.has(view as ViewId) ? (view as ViewId) : fallback,
  };
}
