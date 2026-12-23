import type { ProjectConfig, SessionRecord, WorkspaceMachine } from '../types';

export function sessionMachine(session: SessionRecord, machines: WorkspaceMachine[]) {
  return machines.find(m => m.id === session.machine_id &&
    (m.type === 'local' ? 'local' : m.sshAlias || m.host) === session.machine_target);
}

export function directoryLabel(session: SessionRecord, machines: WorkspaceMachine[]) {
  const name = session.worktree_path?.split('/').pop() || session.title;
  const machine = sessionMachine(session, machines);
  return session.machine_target === 'local' ? name : name + ' · ' + (machine?.name || session.machine_target || session.machine_id);
}

// Only for session views. Never register a directory as a Spaces or wiki project.
export function projectForSession(session: SessionRecord | undefined, projects: ProjectConfig[], machines: WorkspaceMachine[]): ProjectConfig | undefined {
  if (!session) return;
  if (session.workspace_mode !== 'directory') return projects.find(p => p.id === session.project_id);
  const machine = sessionMachine(session, machines);
  const { project_domain: domain, worktree_path: path } = session;
  if (!machine || !domain || !path?.startsWith('/')) return;
  return {
    id: session.project_id, name: path.split('/').pop() || path, path, domain,
    machineId: machine.id, host: machine.host, type: machine.type,
    vcs: domain === 'WORK' ? 'gitlab' : domain === 'PERSONAL' ? 'github' : 'other',
    allowPersonalMcps: domain !== 'WORK',
  };
}
