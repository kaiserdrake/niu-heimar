/** `/api/sessions/:id/vcs/{status,stage,unstage}` — Git staging & unstaging routes. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ProjectConfig, SessionRecord } from './types.js';
import { VcsError, type WorkspaceService } from './workspace.js';

export interface VcsRouteDeps {
  getSession(id: string): SessionRecord | undefined;
  readyDirectory?(session: SessionRecord): Promise<unknown>;
  projectForSession?(session: SessionRecord): ProjectConfig | undefined;
  getProject(id: string): ProjectConfig | undefined;
  workspace: WorkspaceService;
}

function isValidPathList(paths: unknown): paths is string[] {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.every((p) => typeof p === 'string' && p.length > 0 && !p.includes('\0'))
  );
}

export function registerVcsRoutes(app: FastifyInstance, deps: VcsRouteDeps): void {
  const { workspace } = deps;

  async function resolveSession(
    id: string,
    reply: FastifyReply,
    mutation: boolean
  ): Promise<{ sess: SessionRecord; project: ProjectConfig } | null> {
    const sess = deps.getSession(id);
    if (!sess) {
      reply.code(404).send({ error: 'Session not found' });
      return null;
    }
    const project = deps.projectForSession ? deps.projectForSession(sess) : deps.getProject(sess.project_id);
    if (!project && sess.workspace_mode === 'directory') {
      reply.code(409).send({ error: 'Session machine unavailable' });
      return null;
    }
    if (!project) {
      reply.code(404).send({ error: 'Project not found' });
      return null;
    }
    if (mutation && sess.status === 'archived') {
      const reason = 'Session is archived; git index is read-only';
      reply.code(403).send({ error: reason, reason });
      return null;
    }
    if (mutation && sess.workspace_mode === 'directory') await deps.readyDirectory!(sess);
    return { sess, project };
  }

  app.get<{ Params: { id: string } }>('/api/sessions/:id/vcs/status', async (req, reply) => {
    const ctx = await resolveSession(req.params.id, reply, false);
    if (!ctx) return;
    return workspace.getVcsOverview(ctx.project, ctx.sess.worktree_path || undefined, ctx.sess.workspace_mode === 'directory');
  });

  app.post<{ Params: { id: string }; Body: { paths?: unknown } }>(
    '/api/sessions/:id/vcs/stage',
    async (req, reply) => {
      const ctx = await resolveSession(req.params.id, reply, true);
      if (!ctx) return;
      const paths = req.body?.paths;
      if (!isValidPathList(paths)) {
        return reply.code(400).send({ error: 'No files to stage' });
      }
      try {
        const res = await workspace.stageFiles(ctx.project, paths, ctx.sess.worktree_path || undefined);
        if (res.exitCode !== 0) return reply.code(502).send({ error: res.stderr.trim() || 'git add failed' });
        return { staged: paths.length };
      } catch (err) {
        const status = err instanceof VcsError ? err.statusCode : 400;
        return reply.code(status).send({ error: (err as Error).message });
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { paths?: unknown; all?: unknown } }>(
    '/api/sessions/:id/vcs/unstage',
    async (req, reply) => {
      const ctx = await resolveSession(req.params.id, reply, true);
      if (!ctx) return;
      const all = req.body?.all === true;
      const paths = req.body?.paths;
      if (all && paths !== undefined) {
        return reply.code(400).send({ error: 'Specify either paths or all, not both' });
      }
      if (!all && !isValidPathList(paths)) {
        return reply.code(400).send({ error: 'No files to unstage' });
      }
      try {
        const cwd = ctx.sess.worktree_path || undefined;
        const res = all
          ? await workspace.unstageAll(ctx.project, cwd)
          : await workspace.unstageFiles(ctx.project, paths as string[], cwd);
        if (res.exitCode !== 0) return reply.code(502).send({ error: res.stderr.trim() || 'git reset failed' });
        return all ? { all: true } : { unstaged: (paths as string[]).length };
      } catch (err) {
        const status = err instanceof VcsError ? err.statusCode : 400;
        return reply.code(status).send({ error: (err as Error).message });
      }
    }
  );
}
