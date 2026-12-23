import { createRemoteLaunchFolder, type createSessionDirectory, DirectoryError, remoteLaunchFolder } from './sessionDirectory.js';
import path from 'node:path';
import type { AgentRunRecord, ProjectConfig, ProviderId, SessionRecord, WorkspaceConfigFile } from './types.js';
import type { SessionInfo } from './vault/service.js';
import { isValidSshTarget, shellQuotePath } from './workspace.js';

export function usesVault(session: SessionRecord): boolean {
  // Older in-memory records predate the column. SQLite migrates them to project.
  return session.workspace_mode === undefined || session.workspace_mode === 'project';
}

export function createSessionContext(
  projects: ReadonlyMap<string, ProjectConfig>,
  machines: () => WorkspaceConfigFile['machines'],
  getSession: (id: string) => SessionRecord | undefined,
) {
  function projectForSession(session: SessionRecord): ProjectConfig | undefined {
    if (usesVault(session)) return projects.get(session.project_id);
    const { project_domain: domain, worktree_path: directory } = session;
    if (session.workspace_mode !== 'directory' || !domain || !directory || !path.isAbsolute(directory)) return;
    const machine = machines().find(m => m.id === session.machine_id);
    if (!machine) return;
    const target = machine.type === 'local' ? 'local' : machine.sshAlias || machine.host;
    if (target !== session.machine_target || (machine.type === 'ssh' && !isValidSshTarget(target))) return;
    return {
      id: session.project_id, name: path.basename(directory), path: directory,
      machineId: machine.id, host: machine.host, type: machine.type, sshAlias: machine.sshAlias,
      domain, allowPersonalMcps: domain !== 'WORK',
      vcs: domain === 'WORK' ? 'gitlab' : domain === 'PERSONAL' ? 'github' : 'other',
    };
  }

  function sessionScope(session: SessionRecord | undefined) {
    if (!session) return;
    // The pinned domain also applies to history and policy when a machine disappears.
    const domain = session.workspace_mode === 'directory' ? session.project_domain : projectForSession(session)?.domain;
    if (!domain || (session.project_domain && session.project_domain !== domain)) return;
    return { id: session.id, domain, archived: session.status === 'archived' };
  }

  function vaultSessionInfo(id: string): SessionInfo | undefined {
    const session = getSession(id);
    if (!session || !usesVault(session)) return;
    const scope = sessionScope(session);
    return scope && { ...scope, projectId: session.project_id };
  }

  function isRemoteSession(session: SessionRecord) {
    // A missing registration cannot prove the old terminal belongs to a local project.
    return usesVault(session) ? projectForSession(session)?.type !== 'local' : session.machine_target !== 'local';
  }

  function workFolder(session: SessionRecord): string {
    const project = projectForSession(session);
    if (!project) throw new Error('Session project or machine unavailable');
    return session.worktree_path || project.path;
  }

  function agentCwd(session: SessionRecord) {
    const folder = workFolder(session);
    return isRemoteSession(session) ? remoteLaunchFolder(session.id) : folder;
  }

  async function projectLaunch(session: SessionRecord, directories: Pick<ReturnType<typeof createSessionDirectory>, 'assertProjectReady'>,
    blocked: () => boolean, provider?: ProviderId, purpose: 'agent' | 'shell' | 'commit' = 'agent') {
    const project = projectForSession(session);
    if (!project) throw new DirectoryError('machine_changed', 'Session project unavailable');
    if (!isRemoteSession(session)) return;
    const folder = workFolder(session);
    const { readOnly } = await directories.assertProjectReady(session, project, folder);
    const cwd = createRemoteLaunchFolder(session.id, true);
    const active = getSession(session.id);
    if (blocked() || !active || (active.status !== 'active' && !(purpose !== 'agent' && active.status === 'archived'))) {
      throw new Error('Session cannot start');
    }
    if (active.project_domain !== project.domain) throw new DirectoryError('domain_changed');
    if (active.project_id !== project.id || active.worktree_path !== session.worktree_path) throw new DirectoryError('directory_changed');
    const current = projectForSession(active);
    if (!current || current.machineId !== project.machineId || current.type !== project.type ||
        current.domain !== project.domain || current.path !== project.path ||
        (current.sshAlias || current.host) !== (project.sshAlias || project.host)) throw new DirectoryError('machine_changed');
    return { cwd, remoteProject: true, brief: sshProjectBrief(project, folder, readOnly, provider === 'codex') };
  }

  function wrongLaunchFolder(session: SessionRecord, terminal?: { state: string; cwd: string; labels?: { session?: string } } | null) {
    return terminal?.state === 'live' && terminal.labels?.session === session.id && isRemoteSession(session) && terminal.cwd !== remoteLaunchFolder(session.id);
  }

  function matchCodexRun(sessions: SessionRecord[], agents: AgentRunRecord[]) {
    const local = [...projects.values()].filter(p => p.type === 'local').sort((a, b) => b.path.length - a.path.length);
    const remote = new Map(sessions.flatMap(s => isRemoteSession(s) ? [[remoteLaunchFolder(s.id), s] as const] : []));
    return (run: { cwd: string; startedAt: number }) => {
      const exact = remote.get(run.cwd);
      const agent = agents.filter(a => {
        if (exact && a.session_id !== exact.id) return false;
        const lag = run.startedAt - Date.parse(a.created_at.replace(' ', 'T') + 'Z');
        return lag >= -5_000 && lag <= 180_000;
      }).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      const under = (base?: string | null) => !!base && (run.cwd === base || run.cwd.startsWith(base + '/'));
      const project = local.find(p => under(p.path));
      const session = exact ?? (agent ? sessions.find(s => s.id === agent.session_id)
        : sessions.find(s => projectForSession(s)?.type === 'local' && under(s.worktree_path) &&
            (!usesVault(s) || !project || s.project_id === project.id)));
      return { session, agent, project };
    };
  }

  return { projectForSession, sessionScope, vaultSessionInfo, agentCwd, workFolder, isRemoteSession, projectLaunch, wrongLaunchFolder, matchCodexRun };
}

export function sshProjectBrief(project: ProjectConfig, folder: string, readOnly: boolean, codex: boolean) {
  const target = project.sshAlias || project.host;
  const command = 'cd -- ' + shellQuotePath(folder) + ' && pwd';
  return [
    `Remote project ${JSON.stringify(project.name)} on ${project.machineId} in ${JSON.stringify(folder)}. You run on the hub (midgard).`,
    'Leave the hub launch folder empty. Access vault notes, attachments and the project instructions copy directly on the hub.',
    'Do all project work including git worktree commands over SSH. First read AGENTS.md and CLAUDE.md there if present.',
    'Replace pwd with each remote command, preserving quoting. If SSH fails, stop and report it. Never switch to a local copy.',
    'ssh -o BatchMode=yes -o ConnectTimeout=8 ' + shellQuotePath(target) + ' ' + shellQuotePath(command),
    project.domain === 'WORK' && 'Never run gh on the hub or over SSH.',
    codex && 'SSH commands may require approval.',
    readOnly && 'Warning: the remote work folder is read-only.',
  ].filter(Boolean).join('\n');
}

export async function replaceAgent<T extends { simulated: boolean }>(
  startFirst: boolean, retire: () => Promise<void>, start: () => Promise<T>,
) {
  if (!startFirst) await retire();
  const spawned = await start();
  if (startFirst && !spawned.simulated) await retire();
  return spawned;
}
