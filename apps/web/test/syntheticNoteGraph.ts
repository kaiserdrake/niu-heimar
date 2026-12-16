import { mergeTrees } from '../src/components/notes/noteRows';
import { defaultView } from '../src/lib/notesView';
import type { NoteGraphEntry, TreeNote } from '../src/lib/vaultApi';

export const graphSizes = [[500, 1500], [2000, 8000], [5000, 20000]] as const;

/** Repeatable vault with topic clusters, project hubs, cross-topic links and 8% isolated notes. */
export function syntheticNoteGraph(noteCount: number, linkCount: number) {
  const connected = Math.floor(noteCount * 0.92);
  const clusterCount = Math.round(Math.sqrt(connected) / 2);
  const domain = 'PERSONAL' as const;
  let seed = 42;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const clusterOf = (index: number) => index % clusterCount;
  const notes = Array.from({ length: noteCount }, (_, index): TreeNote => {
    const id = `synthetic-${index}`;
    const folder = index < clusterCount ? `Wiki/Projects/${id}` : `Notes/Topic-${clusterOf(index)}`;
    return {
      id, title: `Topic ${clusterOf(index)} note ${index}`, domain, folder,
      relPath: `${domain}/${folder}/${index < clusterCount ? 'index' : id}.md`, aliases: [`Reference ${index}`],
      archived: false, hasSession: false, isProposal: false, status: 'evergreen',
      version: 1, author: 'synthetic', updatedAt: '', conflict: false, inProject: false, inSession: false,
    };
  });
  const links = Array.from({ length: noteCount }, () => new Set<number>());
  // Give every non-orphan a link within its topic, including each topic's hub.
  for (let i = 0; i < connected; i++) {
    links[i].add(i < clusterCount ? i + clusterCount : i - clusterCount);
  }
  for (let count = connected; count < linkCount;) {
    const source = Math.floor(random() * connected);
    const cluster = clusterOf(source);
    const kind = random();
    const topicSize = Math.ceil((connected - cluster) / clusterCount);
    const target = kind < 0.18 ? cluster : kind < 0.91
      ? cluster + clusterCount * Math.floor(random() * topicSize)
      : Math.floor(random() * connected);
    if (source === target || links[source].has(target)) continue;
    links[source].add(target);
    count++;
  }
  const entries: NoteGraphEntry[] = notes.map((note, index) => ({
    id: note.id, version: 1, tags: [`topic-${clusterOf(index)}`],
    links: [...links[index]].map(target => [notes[target].title, notes[target].id, notes[target].aliases![0]][target % 3]),
  }));
  return {
    tree: mergeTrees(domain, new Map([[domain, { notes, archived: [], folders: [] }]])),
    entries: new Map([[domain, entries]]),
    view: defaultView('full'),
  };
}
