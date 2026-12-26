import type { DomainName } from '../../types';
import type { NoteDomain, NoteSummary, NoteTree, TreeNote } from '../../lib/vaultApi';
import { isProtectedWikiFolder, isWikiRoot, noteStem } from '../../lib/noteImages';

import { ALL_DOMAINS, defaultDomains, effectiveDomains, isPendingReview, normalizeView, type NoteScope, type ViewState } from '../../lib/notesView';

export type Scope = NoteScope;
export type Filter = 'all' | 'proposals' | 'notes' | 'review';

export type Row =
  | { type: 'group'; key: string; level: number; label: string; count: number; open: boolean }
  | { type: 'folder'; editable: boolean; key: string; level: number; label: string; open: boolean; path: string; archived: boolean }
  /** `review` marks the row listed under "For review". */
  | { type: 'note'; key: string; level: number; note: TreeNote; review?: boolean };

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
  /** Proposals awaiting review in every loaded tree, selected or not, newest first. */
  review: TreeNote[];
}

/**
 * Merges the trees of the selected domains. Trees outside the selection are ignored, except that their
 * pending proposals are collected into `review`.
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
  const pending = new Map<string, TreeNote>();
  for (const domain of new Set([active, ...trees.keys()])) {
    for (const note of trees.get(domain)?.notes ?? []) {
      if (pending.has(note.id) || !isPendingReview(note.isProposal, note.status)) continue;
      pending.set(note.id, domain === active ? note : { ...note, inSession: false, inProject: false });
    }
  }
  const merged: MergedTree = {
    ...trees.get(home), active, home, sections, review: [...pending.values()].sort(newestFirst), folders: trees.get(home)?.folders ?? [], notes: [], archived: [],
    deleted: [], pendingDeletes: [],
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
  /** Proposals listed under "For review" that `counts.live` leaves out. */
  reviewOnly: number;
  /** Conflicted notes that scope/type/status/search currently hide. */
  hiddenConflicts: number;
}

export interface MobileTreeNode {
  key: string;
  label: string;
  kind: 'domain' | 'project' | 'folder';
  /** Notes here and in every node below. */
  count: number;
  children: MobileTreeNode[];
  notes: TreeNote[];
}

/**
 * The mobile list: domain, then folder, with each project's folders gathered under the project.
 * The session's domain comes first, and within a domain `Notes`, other folders, then projects.
 */
export function buildMobileTree(notes: TreeNote[], activeDomain: DomainName): MobileTreeNode[] {
  const order: string[] = [activeDomain, ...ALL_DOMAINS.filter((d) => d !== activeDomain), 'UNSORTED'];
  const roots: MobileTreeNode[] = [];
  const child = (list: MobileTreeNode[], parent: string, label: string, kind: MobileTreeNode['kind']) => {
    const key = `${parent}/${kind === 'project' ? 'project:' : ''}${label}`;
    let node = list.find((n) => n.key === key);
    if (!node) list.push((node = { key, label, kind, count: 0, children: [], notes: [] }));
    node.count++;
    return node;
  };
  for (const note of notes) {
    let node = child(roots, '', note.domain === 'UNASSIGNED' ? 'UNSORTED' : note.domain, 'domain');
    let folder = noteFolder(note);
    const project = note.domain === 'UNASSIGNED' ? null : /^Wiki\/Projects\/([^/]+)(?:\/(.*))?$/i.exec(folder);
    if (project) {
      node = child(node.children, node.key, project[1], 'project');
      folder = project[2] ?? '';
    }
    for (const part of folder.split('/').filter(Boolean)) node = child(node.children, node.key, part, 'folder');
    node.notes.push(note);
  }
  const rank = (n: MobileTreeNode) => (n.kind === 'project' ? 2 : n.label === 'Notes' ? 0 : 1);
  const sort = (list: MobileTreeNode[]) => {
    list.sort((a, b) => a.kind === 'domain'
      ? order.indexOf(a.label) - order.indexOf(b.label)
      : rank(a) - rank(b) || a.label.localeCompare(b.label));
    for (const node of list) {
      node.notes.sort((a, b) => a.title.localeCompare(b.title));
      sort(node.children);
    }
  };
  sort(roots);
  return roots;
}

/**
 * Folders a note can be moved to. Every project offers its `notes` folder, even before it exists:
 * the move creates it.
 */
export function noteMoveTargets(folders: string[]): string[] {
  const targets = new Map(folders.map((folder) => [folder.toLowerCase(), folder]));
  for (const folder of folders) {
    const project = /^Wiki\/Projects\/[^/]+/i.exec(folder)?.[0];
    const notes = `${project}/notes`;
    if (project && !targets.has(notes.toLowerCase())) targets.set(notes.toLowerCase(), notes);
  }
  return [...targets.values()].filter((folder) => !isProtectedWikiFolder(folder)).sort();
}

const matchesQuery = (n: TreeNote, query: string, hits: Set<string> | undefined) =>
  !query || n.title.toLowerCase().includes(query) || !!hits?.has(n.id);

/** Newest first; ties break on title then id. */
const newestFirst = (a: TreeNote, b: TreeNote) =>
  b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

/** Flat, newest first. */
export function buildRecentRows(notes: TreeNote[], domain: NoteDomain): Row[] {
  return [...notes]
    .sort(newestFirst)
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

  // "For review" leads both layouts. It mirrors the badge, so only the text search narrows it.
  const review = tree.review.filter((n) => matchesQuery(n, query, hits));
  const listed = new Set(review.map((n) => n.id));
  const counted = new Set(tree.notes.filter(match).map((n) => n.id));
  const reviewOnly = review.filter((n) => !counted.has(n.id)).length;
  const hiddenConflicts = [...tree.notes, ...(showArchive ? tree.archived : [])]
    .filter((n) => n.conflict && !match(n) && !listed.has(n.id)).length;
  if (review.length) {
    const open = isOpen('review');
    rows.push({ type: 'group', key: 'review', level: 0, label: 'For review', count: review.length, open });
    if (open) rows.push(...review.map((note): Row => ({ type: 'note', key: `review/note:${note.id}`, level: 1, note, review: true })));
  }

  function append(notes: TreeNote[], archived: boolean, domain: NoteDomain, level: number) {
    const root = new Branch();
    if (!archived && !narrowed) {
      const folders = tree.sections.get(domain)?.folders ?? [];
      if (scope === 'all') {
        // Proposals is only the inbox for unfiled proposals, so it shows only while it holds one.
        for (const folder of folders) if (folder !== 'Proposals') root.ensure(folder);
      } else if (folders.includes('Notes')) {
        root.ensure('Notes');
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
      const count = view.group === 'recent' ? notes.filter((n) => !listed.has(n.id)).length : notes.length;
      if (!count && notes.length) continue;
      rows.push({ type: 'group', key: domain, label: domain, level: 0, count, open });
      if (!open) continue;
    }
    // Recent moves pending proposals to the top; folders keep them in place as well.
    if (view.group === 'recent') rows.push(...buildRecentRows(notes.filter((n) => !listed.has(n.id)), domain));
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
  return { rows, counts, reviewOnly, hiddenConflicts };
}
