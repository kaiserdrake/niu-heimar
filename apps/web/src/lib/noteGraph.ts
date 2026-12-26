import { inScope, isLocal, matchesStatus, matchesType, type MergedTree } from '../components/notes/noteRows';
import { isProjectNotesFolder, isProjectProposalPath, isWikiNote } from './noteImages';
import type { GraphSettings } from './noteGraphSettings';
import type { DomainName } from '../types';
import { effectiveDomains, selectableDomains, type ViewState } from './notesView';
import type { NoteGraphEntry, NoteSummary, TreeNote } from './vaultApi';

function firstMatch<T>(map: Map<string, T>, key: string, note: T) {
  if (!map.has(key)) map.set(key, note);
}

/** Indexed equivalent of resolveWikilink. Preserve the first match within each priority. */
export function indexWikilinks<T extends NoteSummary>(notes: readonly T[]) {
  const ids = new Map<string, T>();
  const titles = new Map<string, T>();
  const paths = new Map<string, T>();
  const aliases = new Map<string, T>();
  for (const note of notes) {
    firstMatch(ids, note.id.toLowerCase(), note);
    firstMatch(titles, note.title.toLowerCase(), note);
    const path = note.relPath.replace(/\.md$/i, '').toLowerCase();
    for (const candidate of note.archived ? [path, path.replace('/archive/', '/')] : [path]) {
      firstMatch(paths, candidate, note);
      for (let slash = candidate.indexOf('/'); slash >= 0; slash = candidate.indexOf('/', slash + 1)) {
        firstMatch(paths, candidate.slice(slash + 1), note);
      }
    }
    for (const alias of note.aliases ?? []) firstMatch(aliases, alias.toLowerCase(), note);
  }
  return (target: string): T | undefined => {
    const key = target.trim().replace(/\.md$/i, '').toLowerCase();
    return key ? ids.get(key) ?? titles.get(key) ?? paths.get(key) ?? aliases.get(key) : undefined;
  };
}

interface GraphNodeBase {
  id: string;
  label: string;
  cluster: DomainName;
  radius: number;
  neighbours: Set<string>;
}

type WikiKind = 'project' | 'architecture' | 'runbook' | 'log' | 'spec' | 'adr';

export type GraphNode = GraphNodeBase & (
  | { kind: 'note' | 'proposal' | WikiKind; note: TreeNote }
  | { kind: 'tag'; group: 'WORK' | 'OTHER' }
  | { kind: 'missing'; domain: DomainName }
);

export interface GraphEdge {
  source: string;
  target: string;
}

export interface NoteGraphModel {
  nodes: Map<string, GraphNode>;
  /** Directed links, deduplicated by ordered pair. */
  edges: GraphEdge[];
  /** A single line and force for reciprocal links, plus tag connections. */
  lines: GraphEdge[];
}

interface ResolvedLink {
  target: string;
  note?: TreeNote;
}

export type ResolvedNote = {
  note: TreeNote;
  domain: DomainName;
  entry?: NoteGraphEntry;
  outgoing: ResolvedLink[];
  backlinks: TreeNote[];
};

/** Resolve saved links once for both graphs and the reader, before applying display filters. */
export function resolveNoteGraph(
  tree: MergedTree,
  entries: ReadonlyMap<DomainName, readonly NoteGraphEntry[]>,
  domains: DomainName[],
) {
  const selected = effectiveDomains(domains, tree.active);
  const candidates = [...tree.notes, ...tree.archived].filter(note =>
    selected.some(domain => isLocal(note.domain, domain))
  );
  const resolvers = new Map([...new Set([tree.active, ...selected])].map(domain => [
    domain, indexWikilinks(candidates.filter(note => isLocal(note.domain, domain))),
  ]));
  const dataByDomain = new Map(selected.map(domain => [
    domain, new Map(entries.get(domain)?.map(entry => [entry.id, entry])),
  ]));
  const notes = new Map<string, ResolvedNote>();
  for (const note of candidates) {
    // Unsorted notes link like PERSONAL or EXTRAS ones, also in a WORK session.
    const domain = note.domain !== 'UNASSIGNED' ? note.domain
      : tree.active !== 'WORK' ? tree.active : selected.find(other => other !== 'WORK') ?? tree.active;
    const sources = note.domain === 'UNASSIGNED' ? selected.filter(source => source !== 'WORK') : [domain];
    const entry = sources.map(source => dataByDomain.get(source)?.get(note.id)).find(Boolean);
    notes.set(note.id, { note, domain, entry, outgoing: [], backlinks: [] });
  }
  for (const source of notes.values()) {
    if (!source.entry) continue;
    const resolve = resolvers.get(source.domain)!;
    const seen = new Set<string>();
    for (const target of source.entry.links) {
      const match = resolve(target);
      if (match === source.note) continue;
      const key = match ? `note:${match.id}` : `missing:${missingKey(target)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      source.outgoing.push({ target, note: match });
      if (match) notes.get(match.id)?.backlinks.push(source.note);
    }
  }
  return notes;
}

const missingKey = (target: string) => target.trim().replace(/\.md$/i, '').toLowerCase();

const tagNode = (tag: string, domain: DomainName) => {
  const group = domain === 'WORK' ? 'WORK' as const : 'OTHER' as const;
  return { id: `tag:${group}:${tag.toLowerCase()}`, group, label: `#${tag}` };
};

export function graphTags(resolved: ReadonlyMap<string, ResolvedNote>) {
  const tags = new Map<string, ReturnType<typeof tagNode>>();
  for (const { domain, entry } of resolved.values()) {
    for (const tag of entry?.tags ?? []) {
      const item = tagNode(tag, domain);
      firstMatch(tags, item.id, item);
    }
  }
  return tags;
}

type GraphFilters = Partial<Pick<GraphSettings, 'showTags' | 'wikiPages' | 'showOrphans' |
  'showMissing' | 'showArchived' | 'tags'>> & {
    /** Legacy callers can still pass the old boolean. */
    showProjectPages?: boolean;
  };

function wikiKind(page: string): WikiKind | undefined {
  if (page === 'index') return 'project';
  if (page === 'architecture' || page === 'runbook' || page === 'log') return page;
  if (/^specs\/[^/]+$/.test(page)) return 'spec';
  if (/^decisions\/[^/]+$/.test(page)) return 'adr';
}

interface WikiPage {
  kind: WikiKind;
  folder?: string;
  project?: string;
}

function wikiPage(note: NoteSummary): WikiPage | undefined {
  if (note.isProposal || isProjectProposalPath(note.relPath) || note.domain === 'UNASSIGNED') return;
  const prefix = `${note.domain}/`;
  const relative = note.relPath.startsWith(prefix) ? note.relPath.slice(prefix.length).replace(/\.md$/i, '') : '';
  // A managed page moved into a notes folder is still that page.
  if (note.author !== 'wiki-curator' &&
      isProjectNotesFolder(relative.replace(/^Archive\//, '').split('/').slice(0, -1).join('/'))) return;
  const path = /^(?:Archive\/)?(Wiki\/Projects\/[^/]+)\/(.+)$/.exec(relative);
  const folder = path ? prefix + path[1] : undefined;
  // Managed pages keep their identity after a disk move, including scoped and replacement ids.
  if (note.author === 'wiki-curator') {
    const [project, ...parts] = note.id.split('/');
    if (project.startsWith('wiki-')) {
      const scope = new RegExp(`^${note.domain}(?:-[1-9]\\d*)?$`);
      if (scope.test(parts[0] ?? '')) parts.shift();
      const kind = wikiKind(parts.join('/') || 'index');
      if (kind === 'project' && path?.[2] !== 'index') return;
      if (kind) return { kind, folder, project: prefix + project };
    }
  }
  const kind = path && wikiKind(path[2]);
  if (kind && folder) return { kind, folder };
}

function connect(source: GraphNode, target: GraphNode, lines: GraphEdge[]) {
  const edge = { source: source.id, target: target.id };
  if (!source.neighbours.has(target.id)) lines.push(edge);
  source.neighbours.add(target.id);
  target.neighbours.add(source.id);
  return edge;
}

export function buildNoteGraph(
  tree: MergedTree,
  entries: ReadonlyMap<DomainName, readonly NoteGraphEntry[]>,
  view: ViewState,
  filters: GraphFilters = {},
  local?: { noteId: string; depth: number; openNote?: NoteSummary; nodeLimit?: number },
  resolved = resolveNoteGraph(tree, entries, view.domains),
): NoteGraphModel {
  const { showOrphans = true, showArchived, showMissing, showTags, tags = [] } = filters;
  const wikiPages = filters.wikiPages ?? (filters.showProjectPages === false ? 'hidden' : 'all');
  const root = local && `note:${local.noteId}`;
  const nodes = new Map<string, GraphNode>();
  const pages = new Map<string, WikiPage>();
  const indexes = new Map<string, string>();
  const foldable = new Set<string>();
  const tagFilter = new Set(tags);
  for (const { note, domain, entry } of resolved.values()) {
    const id = `note:${note.id}`;
    const page = wikiPage(note);
    if (page) pages.set(id, page);
    const kind = page?.kind ?? (note.isProposal ? 'proposal' : 'note');
    if (id !== root) {
      if (!entry || (note.archived && !showArchived) || !inScope(note, view.scope) ||
          !matchesType(note, view.type) || !matchesStatus(note, view.statuses)) continue;
      if (wikiPages === 'project' && page && kind !== 'project') {
        foldable.add(id);
        continue;
      }
      if (wikiPages !== 'all' && (wikiPages === 'hidden' || kind !== 'project') && (page || isWikiNote(note))) continue;
      if (tagFilter.size && !entry.tags.some(tag => tagFilter.has(tagNode(tag, domain).id))) continue;
    }
    const cluster = note.domain === 'UNASSIGNED' ? tree.home : note.domain;
    nodes.set(id, { id, note, kind, label: note.title, cluster, radius: 0, neighbours: new Set() });
    if (kind === 'project' && page) {
      if (page.project) firstMatch(indexes, page.project, id);
      if (page.folder) firstMatch(indexes, page.folder, id);
    }
  }

  // A managed sibling can still identify the project's folder if its index was moved on disk.
  for (const { project, folder } of pages.values()) {
    const index = project && indexes.get(project);
    if (index && folder) firstMatch(indexes, folder, index);
  }
  const indexFor = (page: WikiPage) => {
    const byProject = page.project && indexes.get(page.project);
    if (byProject) return byProject;
    const byFolder = page.folder && indexes.get(page.folder);
    if (byFolder && (!page.project || !pages.get(byFolder)?.project)) return byFolder;
  };
  const folded = new Map<string, string>();
  for (const id of foldable) {
    const index = indexFor(pages.get(id)!);
    if (index) folded.set(id, index);
  }

  // Keep the open reader's note as the centre when its domain is hidden in the tree.
  const openNote = local?.openNote;
  if (root && openNote && openNote.id === local?.noteId && !nodes.has(root) &&
    selectableDomains(tree.active).some(domain => isLocal(openNote.domain, domain)) &&
    !effectiveDomains(view.domains, tree.active).some(domain => isLocal(openNote.domain, domain))) {
    const note = { ...openNote, inSession: false, inProject: false };
    const cluster = note.domain === 'UNASSIGNED' ? tree.active : note.domain;
    const kind = wikiPage(note)?.kind ?? (note.isProposal ? 'proposal' : 'note');
    nodes.set(root, { id: root, note, cluster, kind, label: note.title, radius: 0, neighbours: new Set() });
  }

  let edges: GraphEdge[] = [];
  let lines: GraphEdge[] = [];
  const directed = folded.size ? new Map<string, Set<string>>() : undefined;
  const quietLog = (node: GraphNode, otherId: string) =>
    node.kind === 'log' && node.id !== root && indexFor(pages.get(node.id)!) !== otherId;
  for (const source of resolved.values()) {
    const sourceId = `note:${source.note.id}`;
    const node = nodes.get(folded.get(sourceId) ?? sourceId);
    if (!node) continue;
    for (const { target, note } of source.outgoing) {
      const targetId = note ? `note:${note.id}` : `missing:${source.domain}:${missingKey(target)}`;
      const id = folded.get(targetId) ?? targetId;
      if (node.id === id || quietLog(node, id)) continue;
      let destination = nodes.get(id);
      if (destination && quietLog(destination, node.id)) continue;
      if (!destination && !note && showMissing) {
        destination = {
          id, label: target, kind: 'missing', domain: source.domain, cluster: source.domain,
          radius: 0, neighbours: new Set(),
        };
        nodes.set(id, destination);
      }
      if (!destination) continue;
      if (directed) {
        let seen = directed.get(node.id);
        if (!seen) directed.set(node.id, seen = new Set());
        if (seen.has(id)) continue;
        seen.add(id);
      }
      edges.push(connect(node, destination, lines));
    }
  }
  if (!showOrphans) {
    for (const node of nodes.values()) {
      if (node.id !== root && !node.neighbours.size) nodes.delete(node.id);
    }
  }
  if (local && root) {
    const nodeLimit = local.nodeLimit ?? Infinity;
    const visited = new Set([root]);
    let frontier = [root];
    for (let depth = 0; depth < local.depth && frontier.length && visited.size < nodeLimit; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        const node = nodes.get(id);
        if (!node || ((node.kind === 'project' || node.kind === 'log') && id !== root) || node.kind === 'missing') continue;
        for (const neighbour of node.neighbours) {
          if (visited.size >= nodeLimit) break;
          if (visited.has(neighbour)) continue;
          visited.add(neighbour);
          next.push(neighbour);
        }
      }
      frontier = next;
    }
    for (const node of nodes.values()) {
      if (!visited.has(node.id)) nodes.delete(node.id);
      else for (const neighbour of node.neighbours) {
        if (!visited.has(neighbour)) node.neighbours.delete(neighbour);
      }
    }
    edges = edges.filter(edge => visited.has(edge.source) && visited.has(edge.target));
    lines = lines.filter(edge => visited.has(edge.source) && visited.has(edge.target));
  }
  if (showTags) {
    const labels = graphTags(resolved);
    for (const node of nodes.values()) {
      if (!('note' in node) || (node.kind === 'log' && node.id !== root)) continue;
      const source = resolved.get(node.note.id);
      if (!source?.entry) continue;
      for (const tag of source.entry.tags) {
        const id = tagNode(tag, source.domain).id;
        let target = nodes.get(id);
        if (!target) {
          if (nodes.size >= (local?.nodeLimit ?? Infinity)) continue;
          target = { ...labels.get(id)!, kind: 'tag', cluster: node.cluster, radius: 0, neighbours: new Set() };
          nodes.set(id, target);
        }
        connect(node, target, lines);
      }
    }
  }
  for (const node of nodes.values()) {
    if (node.kind === 'adr' || node.kind === 'architecture' || node.kind === 'runbook' || node.kind === 'log') {
      node.radius = 4;
      continue;
    }
    if (node.kind === 'spec') {
      node.radius = 7;
      continue;
    }
    const base = node.kind === 'project' ? 10 : node.kind === 'tag' ? 3 : 5;
    node.radius = base + Math.min(node.kind === 'tag' ? 4 : 12, 2 * Math.sqrt(node.neighbours.size));
  }
  return { nodes, edges, lines };
}
