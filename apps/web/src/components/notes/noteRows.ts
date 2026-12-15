import type { DomainName } from '../../types';
import type { NoteDomain, NoteSummary, NoteTree, TreeNote } from '../../lib/vaultApi';

export type Scope = 'session' | 'project' | 'all';
export type Filter = 'all' | 'proposals' | 'notes' | 'review';

export type Row =
  | { type: 'group'; key: string; level: number; label: string; count: number; open: boolean }
  | { type: 'folder'; editable: boolean; key: string; level: number; label: string; open: boolean; path: string; archived: boolean }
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

export const domains: DomainName[] = ['PERSONAL', 'WORK', 'EXTRAS'];

/** Mirrors the hub: unsorted notes also belong to PERSONAL and EXTRAS, never to WORK. */
export const isLocal = (note: NoteDomain | undefined, active: DomainName) =>
  note === active || (note === 'UNASSIGNED' && active !== 'WORK');

export interface MergedTree extends NoteTree {
  active: DomainName;
  sections: Map<NoteDomain, NoteTree>;
}

export function mergeTrees(active: DomainName, trees: Map<DomainName, NoteTree>): MergedTree {
  const sections = new Map<NoteDomain, NoteTree>();
  const seen = new Set<string>();
  const merged: MergedTree = { active, sections, folders: trees.get(active)?.folders ?? [], notes: [], archived: [] };
  for (const domain of new Set([active, ...domains, 'UNASSIGNED'] as const)) {
    const folders = domain === 'UNASSIGNED' ? [] : trees.get(domain)?.folders ?? [];
    sections.set(domain, { folders, notes: [], archived: [] });
  }
  for (const domain of new Set([active, ...domains])) {
    const tree = trees.get(domain);
    if (!tree) continue;
    for (const kind of ['notes', 'archived'] as const) {
      for (const note of tree[kind]) {
        if (seen.has(note.id)) continue;
        seen.add(note.id);
        const row = domain === active ? note : { ...note, inSession: false, inProject: false };
        merged[kind].push(row);
        sections.get(isLocal(note.domain, active) ? active : note.domain)![kind].push(row);
      }
    }
  }
  return merged;
}

export function buildRows(
  tree: MergedTree,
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

  function append(notes: TreeNote[], archived: boolean, domain: NoteDomain, level: number) {
    const root = new Branch();
    if (!archived && scope === 'all' && !narrowed) {
      for (const folder of tree.sections.get(domain)!.folders) root.ensure(folder);
    }
    for (const note of notes) root.ensure(noteFolder(note)).notes.push(note);

    function visit(branch: Branch, parent: string, level: number) {
      for (const label of [...branch.children.keys()].sort(compare)) {
        const path = parent ? `${parent}/${label}` : label;
        const key = `${domain}/${archived ? 'archived' : 'folder'}/${path}`;
        const open = isOpen(key);
        rows.push({ type: 'folder', editable: !archived && domain === tree.active, key, path, label, level, open, archived });
        if (open) visit(branch.children.get(label)!, path, level + 1);
      }
      for (const note of branch.notes.sort((a, b) => a.title.localeCompare(b.title))) {
        rows.push({ type: 'note', key: `${domain}/note:${note.id}`, level, note });
      }
    }
    visit(root, '', level);
  }

  const grouped = scope === 'all' && [...tree.sections].some(([domain, section]) =>
    domain !== tree.active && (section.notes.length || (showArchive && section.archived.length)));
  for (const [domain, section] of grouped ? tree.sections : [[tree.active, tree] as const]) {
    const notes = section.notes.filter(match);
    const archived = showArchive ? section.archived.filter(match) : [];
    const level = grouped ? 1 : 0;
    if (grouped) {
      const count = notes.length + archived.length;
      if (!count && (narrowed || domain !== tree.active)) continue;
      const open = isOpen(domain);
      rows.push({ type: 'group', key: domain, label: domain, level: 0, count, open });
      if (!open) continue;
    }
    append(notes, false, domain, level);
    if (showArchive && (!grouped || archived.length)) {
      const key = domain + '/archived';
      const open = isOpen(key);
      rows.push({ type: 'group', key, level, label: 'Archived', count: archived.length, open });
      if (open) append(archived, true, domain, level + 1);
    }
  }
  return rows;
}
