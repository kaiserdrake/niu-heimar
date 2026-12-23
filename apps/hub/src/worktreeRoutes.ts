import type { FastifyInstance } from 'fastify';
import { posix } from 'node:path';
import type { ProjectConfig, SessionRecord } from './types.js';
import { shellQuotePath, type WorkspaceService } from './workspace.js';

interface Dependencies {
  projects(): ProjectConfig[];
  sessions(): SessionRecord[];
  projectForSession?(session: SessionRecord): ProjectConfig | undefined;
  workspace: WorkspaceService;
}

async function scan(project: ProjectConfig, sessions: SessionRecord[], { workspace, projectForSession }: Dependencies) {
  const directory = posix.join(posix.dirname(project.path), '.worktrees', project.name);
  const listing = await workspace.runCommand(project, [
    'printf "%s\\0" "$HOME" "$PWD"',
    `for folder in ${shellQuotePath(directory)}/*(ND/); do printf "%s\\0" "$folder"; done`,
    'printf "\\0"',
    'git worktree list --porcelain -z',
  ].join('\n'), undefined, { rawStdout: true, timeout: 30000 });

  const [home, cwd, ...fields] = listing.stdout.split('\0');
  const split = fields.indexOf('');
  if (!cwd || split < 0) throw new Error(listing.stderr || 'Cannot list worktrees');
  const paths = new Map<string, { branch: string | null; sessions: SessionRecord[] }>();
  function include(raw: string) {
    const path = posix.resolve(cwd, raw.startsWith('~/') ? posix.join(home, raw.slice(2)) : raw);
    if (path === cwd || !path.includes('/.worktrees/')) return;
    if (!paths.has(path)) paths.set(path, { branch: null, sessions: [] });
    return paths.get(path);
  }

  for (const session of sessions) {
    if (session.project_id === project.id && session.worktree_path) {
      include(session.worktree_path)?.sessions.push(session);
    }
  }
  for (const folder of fields.slice(0, split)) include(folder);
  let current: ReturnType<typeof include>;
  for (const field of fields.slice(split + 1)) {
    if (field.startsWith('worktree ')) current = include(field.slice(9));
    if (current && field.startsWith('branch ')) current.branch = field.slice(7).replace(/^refs\/heads\//, '');
  }

  // Directory sessions can occupy an existing worktree without owning it.
  for (const session of sessions) {
    if (session.workspace_mode !== 'directory' || !session.worktree_path) continue;
    const entry = paths.get(session.worktree_path);
    if (entry && projectForSession?.(session)?.machineId === project.machineId) entry.sessions.push(session);
  }

  // Send filenames as NUL-separated data in one round trip per project.
  const sizes = paths.size ? await workspace.runCommand(project, `
    while IFS= read -r -d '' folder; do
      if [[ ! -d "$folder" ]]; then
        echo missing
      elif usage=$(du -sk "$folder"); then
        echo "\${usage%%[[:space:]]*}"
      else
        echo failed
      fi
    done
  `, undefined, { input: [...paths.keys()].join('\0') + '\0', timeout: 120000 }) : null;
  if (sizes?.exitCode) throw new Error(sizes.stderr || 'Cannot measure worktrees');
  const values = sizes?.stdout.trim().split('\n') ?? [];
  let totalBytes = 0;
  let error = listing.exitCode ? listing.stderr.trim() || 'Cannot list Git worktrees' : null;
  const worktrees = [...paths].flatMap(([path, entry], i) => {
    const exists = values[i] !== 'missing';
    const sizeBytes = !exists ? 0 : /^\d+$/.test(values[i]) ? Number(values[i]) * 1024 : null;
    if (sizeBytes === null) error = sizes?.stderr.trim() || 'Some sizes could not be measured';
    totalBytes += sizeBytes ?? 0;
    return (entry.sessions.length ? entry.sessions : [null]).map(session => ({
      sessionId: session?.id ?? null,
      directorySession: session?.workspace_mode === 'directory',
      title: session?.title ?? null,
      status: session?.status ?? 'orphaned',
      archivedAt: session?.archived_at ?? null,
      createdAt: session?.created_at ?? null,
      branch: entry.branch ?? session?.worktree_branch ?? null,
      path, exists, sizeBytes,
    }));
  });
  return { worktrees, totalBytes, error };
}

export function registerWorktreeRoutes(app: FastifyInstance, deps: Dependencies) {
  app.get('/api/worktrees/usage', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    const sessions = deps.sessions();
    const projects = await Promise.all(deps.projects().map(async project => {
      const { id, name, domain } = project;
      try {
        return { id, name, domain, ...await scan(project, sessions, deps) };
      } catch (err) {
        return { id, name, domain, worktrees: [], totalBytes: 0, error: (err as Error).message };
      }
    }));
    return { projects, totalBytes: projects.reduce((sum, p) => sum + p.totalBytes, 0) };
  });
}
