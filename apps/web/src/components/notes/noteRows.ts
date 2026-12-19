import type { DomainName } from '../../types';
import type { NoteDomain, NoteSummary, NoteTree, TreeNote } from '../../lib/vaultApi';
import { isWikiRoot, noteStem } from '../../lib/noteImages';

import { defaultDomains, effectiveDomains, normalizeView, type NoteScope, type ViewState } from '../../lib/notesView';

export type Scope = NoteScope;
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

export const matchesType = (n: TreeNote, type: ViewState['type']) =>
  type === 'both' || (type === 'proposals' ? n.isProposal : !n.isProposal);

/** An empty selection matches everything; selected statuses OR together. */
export const matchesStatus = (n: TreeNote, statuses: ViewState['statuses']) =>
  !statuses.length || (n.isProposal && (statuses as string[]).includes(n.status));

export const matchesFilter = (n: TreeNote, filter: Filter) => {
  const view = viewFromFilter('all', filter);
  return matchesType(n, view.type) && matchesStatus(n, view.statuses);
};

/** Adapter for the legacy strip UI: "Review" is Proposals plus the review status. */
export function viewFromFilter(scope: Scope, filter: Filter): ViewState {
  return normalizeView({
    scope, group: 'folder',
    type: filter === 'review' ? 'proposals' : filter === 'all' ? 'both' : filter,
    statuses: filter === 'review' ? ['review'] : [],
    domains: [], // the adapter only filters by type/status; normalizeView fills in the default selection
  });
}

const rank = (name: string) => isWikiRoot(name) ? -1 : name === 'Proposals' ? 0 : name === 'Notes' ? 1 : name === 'Unsorted' ? 3 : 2;
const compare = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
const wikiCorePages = ['index', '_index', 'architecture', 'runbook', 'log'];
const wikiPageFolders = ['decisions', 'specs', 'modules', 'gotchas'];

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
  /** The session's own domain: its tree carries the session flags and it owns the editable folders. */
  active: DomainName;
  /**
   * Where unsorted notes and the single-section layout live: the session's domain when it is selected,
   * otherwise the first selected one.
   */
  home: DomainName;
  sections: Map<NoteDomain, NoteTree>;
  /** LiveSync state per selected domain; `null` when that domain's tree did not load. */
  sync: Array<{ domain: DomainName; running: boolean | null }>;
}

/**
 * Merges the trees of the selected domains. `selected` is clamped to what `active` may see, so a WORK
 * session can never list another domain even if handed one; trees outside the selection are ignored.
 */
export function mergeTrees(
  active: DomainName,
  trees: Map<DomainName, NoteTree>,
  selectedInput: DomainName[] = defaultDomains(active)
): MergedTree {
  const selected = effectiveDomains(selectedInput, active);
  const home = selected.includes(active) ? active : selected[0];
  const order = [home, ...selected.filter((d) => d !== home)];
  const sections = new Map<NoteDomain, NoteTree>();
  const seen = new Set<string>();
  const merged: MergedTree = {
    ...trees.get(home), active, home, sections, folders: trees.get(home)?.folders ?? [], notes: [], archived: [],
    deleted: [], pendingDeletes: [], sync: [],
  };
  // The Wiki is one tree: every selected domain's wiki pages and folders are shown under the home section.
  // A WORK session shows everything that way (its own Notes is often empty), one merged tree under WORK.
  const isWikiFolder = (f: string) => active === 'WORK' || /^wiki(?:\/|$)/i.test(f);
  const isWikiPath = (rel: string | undefined) => active === 'WORK' || (!!rel && /^[^/]+\/(?:Archive\/)?Wiki(?:\/|$)/i.test(rel));
  const seenTrash = new Set<string>();
  const seenPending = new Set<string>();
  for (const domain of new Set([home, ...domains.filter((d) => selected.includes(d)), 'UNASSIGNED'] as const)) {
    const folders = domain === 'UNASSIGNED' ? [] : trees.get(domain)?.folders ?? [];
    if (domain !== home && domain !== 'UNASSIGNED') {
      const own = sections.get(home)!;
      own.folders = [...new Set([...own.folders, ...folders.filter(isWikiFolder)])].sort();
    }
    sections.set(domain, { folders: domain === home ? folders : folders.filter(f => !isWikiFolder(f)), notes: [], archived: [] });
  }
  for (const domain of order) {
    const tree = trees.get(domain);
    merged.sync.push({ domain, running: tree?.syncRunning ?? null });
    if (!tree) continue;
    // Trash and paused deletes merge like live notes; each item remembers the domain that listed it.
    for (const d of tree.deleted ?? []) {
      if (!seenTrash.has(d.id)) { seenTrash.add(d.id); merged.deleted!.push({ ...d, domain }); }
    }
    for (const p of tree.pendingDeletes ?? []) {
      if (!seenPending.has(p.id)) { seenPending.add(p.id); merged.pendingDeletes!.push({ ...p, sourceDomain: domain }); }
    }
    for (const kind of ['notes', 'archived'] as const) {
      for (const note of tree[kind]) {
        if (seen.has(note.id)) continue;
        // Unsorted notes are never part of a WORK session.
        if (active === 'WORK' && note.domain === 'UNASSIGNED') continue;
        seen.add(note.id);
        const row = domain === active ? note : { ...note, inSession: false, inProject: false };
        merged[kind].push(row);
        // Unsorted notes arrive with PERSONAL and EXTRAS and belong to the home section (never WORK).
        const into: NoteDomain = (note.domain === 'UNASSIGNED' && home !== 'WORK') || (note.domain !== 'UNASSIGNED' && isWikiPath(note.relPath)) ? home : note.domain;
        if (!sections.has(into)) sections.set(into, { folders: [], notes: [], archived: [] });
        sections.get(into)![kind].push(row);
      }
    }
  }
  return merged;
}

export interface BuiltRows {
  rows: Row[];
  /** Notes passing every filter, before any archive collapsing. */
  counts: { live: number; archived: number };
  /** Conflicted notes that scope/type/status/search currently hide. */
  hiddenConflicts: number;
}

const matchesQuery = (n: TreeNote, query: string, hits: Set<string> | undefined) =>
  !query || n.title.toLowerCase().includes(query) || !!hits?.has(n.id);

/** Flat, newest first; ties break on title then id. */
export function buildRecentRows(notes: TreeNote[], domain: NoteDomain): Row[] {
  return [...notes]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    .map((note) => ({ type: 'note', key: `${domain}/note:${note.id}`, level: 0, note }));
}

export function buildRows(
  tree: MergedTree,
  view: ViewState,
  query: string,
  hits: Set<string> | undefined,
  showArchive: boolean,
  openMap: Record<string, boolean>
): BuiltRows {
  const rows: Row[] = [];
  const { scope } = view;
  const narrowed = !!query || view.type !== 'both' || view.statuses.length > 0;
  const isOpen = (key: string) => openMap[key] ?? true;
  const match = (n: TreeNote) => inScope(n, scope) && matchesType(n, view.type) &&
    matchesStatus(n, view.statuses) && matchesQuery(n, query, hits);
  const counts = { live: tree.notes.filter(match).length, archived: tree.archived.filter(match).length };
  const hiddenConflicts = [...tree.notes, ...(showArchive ? tree.archived : [])].filter((n) => n.conflict && !match(n)).length;

  function append(notes: TreeNote[], archived: boolean, domain: NoteDomain, level: number) {
    const root = new Branch();
    if (!archived && !narrowed) {
      const folders = tree.sections.get(domain)?.folders ?? [];
      if (scope === 'all') {
        for (const folder of folders) root.ensure(folder);
      } else {
        for (const folder of ['Proposals', 'Notes']) {
          if (folders.includes(folder)) root.ensure(folder);
        }
      }
    }
    for (const note of notes) root.ensure(noteFolder(note)).notes.push(note);

    function visit(branch: Branch, parent: string, level: number) {
      const projectFolder = /^Wiki\/Projects\/[^/]+$/.test(parent);
      const appendNote = (note: TreeNote) => rows.push({ type: 'note', key: `${domain}/note:${note.id}`, level, note });
      if (projectFolder) {
        for (const page of wikiCorePages) {
          for (const note of branch.notes) {
            if (!note.isProposal && noteStem(note) === page) appendNote(note);
          }
        }
      }
      const children = [...branch.children.keys()].sort(isWikiRoot(parent)
        ? (a, b) => Number(/^projects$/i.test(b)) - Number(/^projects$/i.test(a)) || a.localeCompare(b)
        : compare);
      const labels = projectFolder
        ? [...wikiPageFolders.filter(label => branch.children.has(label)), ...children.filter(label => !wikiPageFolders.includes(label))]
        : children;
      for (const label of labels) {
        const path = parent ? `${parent}/${label}` : label;
        const key = `${domain}/${archived ? 'archived' : 'folder'}/${path}`;
        const open = isOpen(key);
        rows.push({ type: 'folder', editable: !archived && domain === tree.active, key, path, label, level, open, archived });
        if (open) visit(branch.children.get(label)!, path, level + 1);
      }
      for (const note of branch.notes.sort((a, b) => a.title.localeCompare(b.title))) {
        if (!projectFolder || note.isProposal || !wikiCorePages.includes(noteStem(note))) appendNote(note);
      }
    }
    visit(root, '', level);
  }

  const grouped = scope === 'all' && [...tree.sections].some(([domain, section]) =>
    domain !== tree.home && section.notes.length);
  for (const [domain, section] of grouped ? tree.sections : [[tree.home, tree] as const]) {
    const notes = section.notes.filter(match);
    const level = grouped ? 1 : 0;
    if (grouped) {
      if (!notes.length && (narrowed || domain !== tree.home)) continue;
      const open = isOpen(domain);
      rows.push({ type: 'group', key: domain, label: domain, level: 0, count: notes.length, open });
      if (!open) continue;
    }
    if (view.group === 'recent') rows.push(...buildRecentRows(notes, domain));
    else append(notes, false, domain, level);
  }

  // One Archived group holds every domain's archive, split by domain when more than one has notes.
  if (showArchive) {
    const entries = (scope === 'all' ? [...tree.sections] : [[tree.home, tree] as const])
      .map(([domain, section]) => ({ domain, notes: section.archived.filter(match) }))
      .filter((entry) => entry.notes.length);
    if (entries.length) {
      const open = openMap.archived ?? !!query; // collapsed by default; a text search opens it
      rows.push({ type: 'group', key: 'archived', level: 0, label: 'Archived',
        count: entries.reduce((sum, entry) => sum + entry.notes.length, 0), open });
      if (open) {
        for (const { domain, notes } of entries) {
          if (entries.length > 1) {
            const key = `archived/${domain}`;
            const domainOpen = isOpen(key);
            rows.push({ type: 'group', key, level: 1, label: domain, count: notes.length, open: domainOpen });
            if (!domainOpen) continue;
          }
          append(notes, true, domain, entries.length > 1 ? 2 : 1);
        }
      }
    }
  }
  return { rows, counts, hiddenConflicts };
}
