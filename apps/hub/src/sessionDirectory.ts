import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DomainName, ProjectConfig, SessionRecord, WorkspaceConfigFile } from './types.js';
import { expandHome, isDomain, sha256 } from './vaultfs.js';
import { shellQuotePath, inspectDirectory, isValidSshTarget, type WorkspaceService } from './workspace.js';

const statuses = {
  provider_unavailable: 422, directory_changed: 409, directory_invalid: 400, directory_blocked: 403, directory_missing: 404, machine_unknown: 404,
  domain_changed: 409, machine_changed: 409, domain_uncertain: 422, machine_unreachable: 503,
};

const messages: Record<keyof typeof statuses, string> = {
  provider_unavailable: 'Choose a provider available on this machine.',
  directory_changed: 'The directory changed. Check its path and try again.',
  directory_invalid: 'Enter an accessible directory using an absolute path or ~/.',
  directory_blocked: 'This directory is protected. Choose another folder.',
  directory_missing: 'Directory not found. Check the path.',
  machine_unknown: 'Select a machine registered in Spaces.',
  machine_changed: 'The machine was removed or its SSH target changed.',
  domain_changed: 'The directory domain changed. Check the folder again.',
  domain_uncertain: 'Could not verify the directory domain. Check Git access and the configured WORK folders.',
  machine_unreachable: 'Could not reach the machine. Check the connection and SSH access, then retry.',
};

export class DirectoryError extends Error {
  readonly statusCode: number;
  constructor(readonly code: keyof typeof statuses, message: string = messages[code]) {
    super(message);
    this.statusCode = statuses[code];
  }
}

type Machine = WorkspaceConfigFile['machines'][number];
type Root = {
  path: string;
  kind: 'workspace' | 'protected' | 'domain' | 'hidden' | 'project';
  domain?: DomainName;
  project?: { id: string; name: string };
  work?: boolean;
};

const defaultState = '~/.local/state/niu-heimar-ide';
const defaultVault = '~/WORKSPACE/.vault';
const within = (p: string, root: string) => p === root || p.startsWith(root === '/' ? '/' : root + '/');
const validPath = (p: string) => typeof p === 'string' && p.length <= 4096 &&
  !/\p{Cc}/u.test(p) && (p === '~' || p.startsWith('~/') || p.startsWith('/'));

function inspectionRoots(machine: Machine): Root[] {
  const local = machine.type === 'local';
  const roots: Root[] = [];
  const workspace = machine.workspaceRoot || (local && process.env.NIU_WORKSPACE_ROOT);
  const bases = new Set([workspace || '~/WORKSPACE']);
  if (!machine.workspaceRoot) bases.add('~/WORKSPACE');
  function addProject(p: string, domain?: DomainName, project?: Root['project']) {
    // A relative entry names no folder; it must not fail every check on this machine.
    if (!validPath(p)) return;
    roots.push({ path: p, domain, project, kind: project ? 'project' : 'hidden', work: domain === 'WORK' });
    const parent = path.posix.dirname(p);
    if (!machine.workspaceRoot && isDomain(path.posix.basename(parent))) bases.add(path.posix.dirname(parent));
  }
  for (const d of machine.domains) {
    if (!isDomain(d.name)) throw new DirectoryError('domain_uncertain');
    for (const p of d.projects) addProject(p.path, d.name, { id: p.id, name: p.name });
  }
  for (const p of machine.hiddenProjects ?? []) {
    const domain = machine.hiddenProjectDomains?.[p];
    addProject(p, isDomain(domain) ? domain : undefined);
  }
  for (const base of bases) {
    for (const domain of ['WORK', 'PERSONAL', 'EXTRAS'] as const) {
      roots.push({ path: base + '/' + domain, kind: 'domain', domain });
    }
  }
  for (const p of new Set(['/', '~', '~/WORKSPACE', ...bases])) roots.push({ path: p, kind: 'workspace' });
  const protectedPaths = [
    '/proc', '/sys', '/dev', '~/.ssh', '~/.gnupg', '~/.aws', '~/.claude', '~/.codex', '~/.gemini',
    '~/.config/gh', '~/.config/glab-cli', '~/.kube', '~/.docker', '~/.local/share/niu-heimar-ide/remote-sessions',
    local ? path.resolve(expandHome(process.env.NIU_STATE_DIR || defaultState)) : defaultState,
    local ? path.resolve(expandHome(process.env.NIU_VAULT_DIR || defaultVault)) : defaultVault,
  ];
  for (const p of protectedPaths) roots.push({ path: p, kind: 'protected' });
  if (roots.some(r => !validPath(r.path))) throw new DirectoryError('domain_uncertain');
  return roots;
}

function location(directory: string, roots: Root[]) {
  // Refused outright, before an unrelated hidden root below it can report an uncertain domain.
  if (roots.some(r => r.kind === 'workspace' && r.path === directory)) {
    throw new DirectoryError('directory_blocked', 'Choose a more specific directory');
  }
  const known: Root[] = [];
  for (const r of roots) {
    if (r.kind === 'workspace') continue;
    if (r.kind === 'protected') {
      if (within(directory, r.path) || within(r.path, directory)) throw new DirectoryError('directory_blocked');
    } else {
      if (!r.domain && (within(directory, r.path) || within(r.path, directory))) {
        throw new DirectoryError('domain_uncertain', 'Show the hidden project in Spaces to confirm its domain');
      }
      known.push(r);
    }
  }
  const matches = known.filter(r => within(directory, r.path)).sort((a, b) => b.path.length - a.path.length);
  const deepest = matches[0];
  if (matches.some(r => r.path === deepest.path && r.domain !== deepest.domain)) {
    throw new DirectoryError('domain_uncertain', 'Conflicting domain roots');
  }
  if (known.some(r => within(r.path, directory) && r.domain !== deepest?.domain)) {
    throw new DirectoryError('directory_blocked', 'Directory contains a different domain');
  }
  return { domain: deepest?.domain, project: matches.find(r => r.project && r.domain === deepest.domain)?.project };
}

// Public forges host unrelated repositories. Store only hashes, never credentials or raw URLs.
const publicHosts = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org', 'dev.azure.com', 'ssh.dev.azure.com']);
function remoteKey(remote: string) {
  if (/^(?:file:|\/|\.\.?\/|~\/)/i.test(remote)) return;
  const scp = /^(?:[^@/]+@)?(\[[^\]]+\]|[^/:]+):(.+)$/.exec(remote);
  if (!remote.includes('://') && !scp) return;
  try {
    const url = new URL(remote.includes('://') ? remote : 'ssh://' + scp![1] + '/' + scp![2]);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!host) throw Error();
    const repo = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (publicHosts.has(host) && !repo) throw Error();
    return { host, key: sha256(publicHosts.has(host) ? host + '/' + repo.toLowerCase() : host) };
  } catch {
    throw new DirectoryError('domain_uncertain', 'Cannot identify Git remote');
  }
}

function rememberWorkRemotes(file: string, urls: string[]) {
  try {
    const keys = new Set<string>();
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(saved) || saved.some(k => typeof k !== 'string' || !/^[a-f0-9]{64}$/.test(k))) throw Error();
      for (const key of saved) keys.add(key);
    }
    const previous = keys.size;
    let incomplete = false;
    for (const url of urls) {
      try {
        const remote = remoteKey(url);
        if (remote) keys.add(remote.key);
      } catch (err) {
        if (!(err instanceof DirectoryError)) throw err;
        incomplete = true;
      }
    }
    if (keys.size !== previous) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...keys]), { mode: 0o600 });
      fs.renameSync(tmp, file);
    }
    return { keys, incomplete };
  } catch {
    throw new DirectoryError('domain_uncertain', 'Cannot verify known WORK remotes');
  }
}

export function remoteLaunchFolder(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new DirectoryError('directory_invalid');
  return path.join(os.homedir(), '.local/share/niu-heimar-ide/remote-sessions', id);
}

function verifyLaunchFolder(folder: string) {
  if (!fs.lstatSync(folder).isDirectory() || fs.realpathSync(folder) !== folder) {
    throw new DirectoryError('directory_blocked', 'Unsafe SSH launch folder');
  }
}

export function createRemoteLaunchFolder(id: string, reuse = false) {
  const folder = remoteLaunchFolder(id);
  fs.mkdirSync(path.dirname(folder), { recursive: true, mode: 0o700 });
  verifyLaunchFolder(path.dirname(folder));
  try {
    fs.mkdirSync(folder, { mode: 0o700 });
  } catch (err) {
    if (!reuse || (err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  verifyLaunchFolder(folder);
  return folder;
}

export function removeRemoteLaunchFolder(id: string) {
  const folder = remoteLaunchFolder(id);
  try {
    verifyLaunchFolder(folder);
    fs.rmdirSync(folder);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTEMPTY' || code === 'EEXIST') console.warn('Keeping non-empty SSH launch folder', folder);
    else if (code !== 'ENOENT') throw err;
  }
}

export function createSessionDirectory(
  workspace: Pick<WorkspaceService, 'runCommand'>,
  config: () => WorkspaceConfigFile,
  cacheFile = path.join(expandHome(process.env.NIU_STATE_DIR || defaultState), 'work-remotes.json'),
) {
  async function inspect(machineId: string, directory: string, expectedTarget?: string, showHidden?: boolean, project?: ProjectConfig) {
    const spaces = config();
    const machine = spaces.machines.find(m => m.id === machineId);
    if (!machine) throw new DirectoryError('machine_unknown');
    const machineTarget = machine.type === 'local' ? 'local' : machine.sshAlias || machine.host;
    if (expectedTarget !== undefined && expectedTarget !== machineTarget) throw new DirectoryError('machine_changed');
    if (machine.type !== 'local' && (machine.type !== 'ssh' || !machineTarget || machineTarget === 'local' ||
        machineTarget.trim() !== machineTarget || !isValidSshTarget(machineTarget))) {
      throw new DirectoryError('machine_unreachable');
    }
    if (project) {
      const domain = machine.domains.find(d => d.projects.some(p => p.id === project.id));
      if (machine.type !== 'ssh' || !domain) throw new DirectoryError('machine_changed', 'SSH project registration changed');
      if (domain.name !== project.domain) throw new DirectoryError('domain_changed');
    }
    if (!validPath(directory)) throw new DirectoryError('directory_invalid');
    const roots = inspectionRoots(machine);
    const facts = await inspectDirectory(workspace, machine, directory, roots, showHidden, !!project)
      .catch(() => { throw new DirectoryError('machine_unreachable'); });
    if (typeof facts === 'string') throw new DirectoryError(facts);
    roots.forEach((r, i) => { r.path = facts.roots[i]; });
    return { spaces, machine, machineId, machineTarget, facts, roots };
  }

  function classify({ spaces, machine, machineId, machineTarget, facts, roots }: Awaited<ReturnType<typeof inspect>>, expectedDomain?: DomainName) {
    const here = location(facts.path, roots);
    const main = facts.mainRepository ? location(facts.mainRepository, roots).domain : undefined;
    if (here.domain && main && here.domain !== main) {
      throw new DirectoryError('domain_uncertain', 'Linked worktree and main repository have different domains');
    }
    const knownWork = here.domain === 'WORK' || main === 'WORK';
    const { keys, incomplete } = rememberWorkRemotes(cacheFile, knownWork ? [...facts.workRemotes, ...facts.remotes] : facts.workRemotes);
    const hosts = new Set(spaces.workGitHosts?.map(h => h.trim().toLowerCase()));
    let needsWorkScan = false;
    const work = facts.remotes.some(url => {
      // The probe resolves local remotes on the selected machine.
      if (url.startsWith('/')) return location(url, roots).domain === 'WORK';
      const remote = remoteKey(url);
      if (!remote) throw new DirectoryError('domain_uncertain', 'Cannot resolve the local Git remote.');
      needsWorkScan = true;
      return keys.has(remote.key) || hosts.has(remote.host);
    });
    if (!here.domain && !main && !work && needsWorkScan && (incomplete || facts.incompleteWorkScan)) {
      throw new DirectoryError('domain_uncertain');
    }
    const domain: DomainName = here.domain || main || (work ? 'WORK' : 'EXTRAS');
    if (expectedDomain !== undefined && expectedDomain !== domain) throw new DirectoryError('domain_changed');
    const reason = here.domain ? 'Inside a known ' + domain + ' folder' : main ? 'Linked ' + main + ' repository'
      : work ? 'Matches a WORK Git remote' : 'Outside the known domain folders';
    return { machineId, machineTarget, machineType: machine.type, path: facts.path, domain, reason, project: here.project,
      readOnly: facts.readOnly, warning: facts.readOnly ? 'Directory is read-only' : undefined };
  }

  async function checkDirectory(machineId: string, directory: string, expectedDomain?: DomainName, expectedTarget?: string) {
    return classify(await inspect(machineId, directory, expectedTarget), expectedDomain);
  }

  async function listDirectory(machineId: string, directory: string, showHidden: boolean) {
    const result = await inspect(machineId, directory, undefined, showHidden);
    const { path: current, folders = [] } = result.facts;
    if (result.roots.some(r => r.kind === 'protected' && within(current, r.path))) throw new DirectoryError('directory_blocked');
    const listing = {
      path: current, parent: current === '/' ? null : path.posix.dirname(current),
      folders: folders.slice(0, 500).sort(), truncated: folders.length > 500,
    };
    try {
      return { ...listing, ...classify(result), selectable: true };
    } catch (error) {
      if (!(error instanceof DirectoryError)) throw error;
      return { ...listing, selectable: false, domain: null, code: error.code, reason: error.message };
    }
  }

  async function assertDirectoryReady(session: SessionRecord) {
    if (session.workspace_mode !== 'directory') return;
    if (!session.machine_id || !session.machine_target) throw new DirectoryError('machine_changed');
    if (!session.worktree_path || !session.project_domain) throw new DirectoryError('directory_invalid');
    const checked = await checkDirectory(session.machine_id, session.worktree_path, session.project_domain, session.machine_target);
    if (checked.path !== session.worktree_path) throw new DirectoryError('directory_blocked', 'Directory target changed');
    if (checked.machineType === 'local') return checked.path;
    const folder = remoteLaunchFolder(session.id);
    try {
      verifyLaunchFolder(folder);
    } catch (err) {
      if (err instanceof DirectoryError) throw err;
      throw new DirectoryError('directory_missing', 'SSH launch folder unavailable');
    }
    return folder;
  }

  async function assertProjectReady(session: SessionRecord, project: ProjectConfig, folder: string) {
    if (project.domain !== session.project_domain) throw new DirectoryError('domain_changed');
    const target = project.sshAlias || project.host;
    const { facts, roots } = await inspect(project.machineId, folder, target, undefined, project).catch(err => {
      if (err instanceof DirectoryError && err.code === 'directory_missing' && session.worktree_branch) {
        const restore = 'git worktree prune && git worktree add ' + shellQuotePath(folder) + ' ' + shellQuotePath(session.worktree_branch);
        throw new DirectoryError('directory_missing', `Missing worktree on ${target}. From ${project.path} on ${target}, run ${restore}`);
      }
      throw err;
    });
    for (const dir of [facts.path, facts.mainRepository]) {
      if (!dir) continue;
      if (roots.some(r => r.domain && r.domain !== project.domain && within(dir, r.path))) {
        throw new DirectoryError('domain_changed');
      }
      location(dir, roots);
    }
    return { readOnly: facts.readOnly };
  }

  return { checkDirectory, listDirectory, assertDirectoryReady, assertProjectReady };
}
