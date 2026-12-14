import type { NoteSummary, NoteTree, TreeNote } from '../../lib/vaultApi';

export type Scope = 'session' | 'project' | 'all';
export type Filter = 'all' | 'proposals' | 'notes' | 'review';

export type Row =
  | { type: 'group'; key: string; level: 0; label: string; count: number; open: boolean }
  | { type: 'folder'; key: string; level: number; label: string; open: boolean; path: string; archived: boolean }
  | { type: 'note'; key: string; level: number; note: TreeNote };

// The hub's folder metadata defaults to Notes even for files at the domain root.
export function noteFolder(note: NoteSummary): string {
  if (note.domain === 'UNASSIGNED' || !note.relPath) return note.folder || 'Unsorted';
  return note.relPath.split('/').slice(note.archived ? 2 : 1, -1).join('/');
}

export const inScope = (n: TreeNote, scope: Scope) =>
  scope === 'all' || (scope === 'session' ? n.inSession : n.inProject);

export const matchesFilter = (n: TreeNote, filter: Filter) =>
  filter === 'all' ||
  (filter === 'proposals' && n.isProposal) ||
  (filter === 'notes' && !n.isProposal) ||
  (filter === 'review' && n.isProposal && n.status === 'review');

const rank = (name: string) => name === 'Proposals' ? 0 : name === 'Notes' ? 1 : name === 'Unsorted' ? 3 : 2;
const compare = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);

class Branch {
  children = new Map<string, Branch>();
  notes: TreeNote[] = [];

  ensure(path: string) {
    let branch: Branch = this;
    for (const name of path.split('/').filter(Boolean)) {
      if (!branch.children.has(name)) branch.children.set(name, new Branch());
      branch = branch.children.get(name)!;
    }
    return branch;
  }
}

export function buildRows(
  tree: NoteTree,
  scope: Scope,
  filter: Filter,
  query: string,
  hits: Set<string> | undefined,
  showArchive: boolean,
  openMap: Record<string, boolean>
): Row[] {
  const rows: Row[] = [];
  const narrowed = !!query || filter !== 'all';
  const isOpen = (key: string) => openMap[key] ?? true;
  const match = (n: TreeNote) => inScope(n, scope) && matchesFilter(n, filter) &&
    (!query || n.title.toLowerCase().includes(query) || hits?.has(n.id));

  function append(notes: TreeNote[], archived: boolean) {
    const root = new Branch();
    if (!archived && scope === 'all' && !narrowed) {
      for (const folder of tree.folders) root.ensure(folder);
    }
    for (const note of notes) root.ensure(noteFolder(note)).notes.push(note);

    function visit(branch: Branch, parent: string, level: number) {
      for (const label of [...branch.children.keys()].sort(compare)) {
        const path = parent ? `${parent}/${label}` : label;
        const key = `${archived ? 'archived' : 'folder'}/${path}`;
        const open = isOpen(key);
        rows.push({ type: 'folder', key, path, label, level, open, archived });
        if (open) visit(branch.children.get(label)!, path, level + 1);
      }
      for (const note of branch.notes.sort((a, b) => a.title.localeCompare(b.title))) {
        rows.push({ type: 'note', key: `note:${note.id}`, level, note });
      }
    }
    visit(root, '', archived ? 1 : 0);
  }

  append(tree.notes.filter(match), false);
  if (showArchive) {
    const notes = tree.archived.filter(match);
    const open = isOpen('archived');
    rows.push({ type: 'group', key: 'archived', level: 0, label: 'Archived', count: notes.length, open });
    if (open) append(notes, true);
  }
  return rows;
}
