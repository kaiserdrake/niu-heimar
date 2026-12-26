export const WIKI_FOLDER = 'Wiki/Projects';
export const isWikiFolder = (folder: string) => /^wiki(?:\/|$)/i.test(folder);
/** `Wiki/Projects/<project>/notes` holds ordinary notes, not wiki pages. */
export const isProjectNotesFolder = (folder: string) => /^Wiki\/Projects\/[^/]+\/notes(?:\/|$)/i.test(folder);
export const isProtectedWikiFolder = (folder: string) =>
  /^wiki(?:\/projects(?:\/|$)|$)/i.test(folder) && !isProjectNotesFolder(folder);
export const isProjectProposalFolder = (folder: string) => /^Wiki\/Projects\/[^/]+\/proposals$/i.test(folder);
export const isProposalFolder = (folder: string) => /^Proposals(?:\/|$)/i.test(folder) || isProjectProposalFolder(folder);
/** Folders under a project that the hub files into and the wiki never owns. */
export const isProjectFiledFolder = (folder: string) => isProjectProposalFolder(folder) || isProjectNotesFolder(folder);

export type WikiSpecPath = `specs/${string}`;
export type WikiModulePath = `modules/${string}`;
export type WikiGotchaPath = `gotchas/${string}`;
export type WikiPath =
  | 'index' | 'instructions' | '_index' | 'architecture' | 'runbook' | 'log'
  | WikiSpecPath | WikiModulePath | WikiGotchaPath | `decisions/${string}`;

export const isWikiSpec = (page: string): page is WikiSpecPath => page.startsWith('specs/');

export function validWikiSlug(slug: string): boolean {
  return slug.length >= 3 && slug.length <= 50 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

export function validWikiSpecPath(page: string): page is WikiSpecPath {
  return isWikiSpec(page) && validWikiSlug(page.slice(6));
}

export function validWikiModulePath(path: string): path is WikiModulePath {
  return path.startsWith('modules/') && validWikiSlug(path.slice(8));
}

export function validWikiGotchaPath(path: string): path is WikiGotchaPath {
  return path.startsWith('gotchas/') && validWikiSlug(path.slice(8));
}

export function wikiPageId(projectId: string, page: WikiPath = 'index', scope = ''): string {
  return `wiki-${projectId}${scope ? '/' + scope : ''}${page === 'index' ? '' : '/' + page}`;
}

export function wikiIdentity(id: string, projectId: string, domain: string):
  { page: WikiPath; generation: number; scoped: boolean } | undefined {
  const root = wikiPageId(projectId);
  if (id !== root && !id.startsWith(root + '/')) return;
  const parts = id === root ? [] : id.slice(root.length + 1).split('/');
  let generation = 1;
  let scoped = false;
  if (parts[0] === domain || parts[0]?.startsWith(domain + '-')) {
    const scope = parts.shift()!;
    const suffix = scope.slice(domain.length + 1);
    if (scope !== domain) {
      if (!/^[1-9]\d*$/.test(suffix) || !Number.isSafeInteger(Number(suffix))) return;
      generation = Number(suffix);
    }
    scoped = true;
  }
  const page = parts.join('/');
  if (parts.length && !/^(?:_index|instructions|architecture|runbook|log|(?:specs|modules|gotchas)\/[a-z0-9-]+|decisions\/\d{3,}-[a-z0-9-]+)$/.test(page)) return;
  return { page: (page || 'index') as WikiPath, generation, scoped };
}

export function wikiPageGeneration(id: string, projectId: string, domain: string, page: WikiPath = 'index'): number {
  const identity = wikiIdentity(id, projectId, domain);
  return identity?.page === page ? identity.generation : 0;
}

export function wikiProjectFolder(rel: string, domain: string): string | undefined {
  return new RegExp(`^${domain}/${WIKI_FOLDER}/([^/]+)/`).exec(rel)?.[1];
}

export function wikiPaths(page: WikiPath): { dir: string; file: string; tag: string } {
  if (page === '_index') return { dir: '', file: page, tag: 'memory-index' };
  if (page.startsWith('modules/')) return { dir: '/modules', file: page.slice(8), tag: 'module' };
  if (page.startsWith('gotchas/')) return { dir: '/gotchas', file: page.slice(8), tag: 'gotcha' };
  if (page.startsWith('decisions/')) return { dir: '/decisions', file: page.slice(10), tag: 'adr' };
  if (page.startsWith('specs/')) return { dir: '/specs', file: page.slice(6), tag: 'spec' };
  return { dir: '', file: page, tag: page === 'index' ? 'project' : page };
}

export function wikiAdrPath(number: number, title: string): `decisions/${string}` {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return `decisions/${String(number).padStart(3, '0')}-${slug || 'decision'}`;
}

export const wikiAdrNumber = (page: string) => Number(/^decisions\/(\d+)-/.exec(page)?.[1] ?? 0);

export function wikiMigrationMarker(from: string, folder: string): string {
  return `<!-- wiki-migration: ${Buffer.from(JSON.stringify([from, folder])).toString('base64url')} -->`;
}

export function wikiMigrationMove(markdown: string): { from: string; folder: string } | undefined {
  const match = /^<!-- wiki-migration: ([A-Za-z0-9_-]+) -->\r?$/m.exec(markdown.split(/^##[ \t]/m, 1)[0]);
  if (!match) return;
  try {
    const value: unknown = JSON.parse(Buffer.from(match[1], 'base64url').toString());
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' &&
        typeof value[1] === 'string' && /^Wiki\/Projects\/[^/]+$/.test(value[1])) {
      return { from: value[0], folder: value[1] };
    }
  } catch {
    return;
  }
}
