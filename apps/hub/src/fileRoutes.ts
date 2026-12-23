/** `/api/sessions/:id/files*` — the session file manager. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { FileMgrError, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_REQUEST_BYTES } from './filemgr.js';
import type { ProjectConfig, SessionRecord } from './types.js';
import type { ConflictMode, UploadFile, WorkspaceService } from './workspace.js';

export interface FileRouteDeps {
  getSession(id: string): SessionRecord | undefined;
  readyDirectory?(session: SessionRecord): Promise<unknown>;
  projectForSession?(session: SessionRecord): ProjectConfig | undefined;
  getProject(id: string): ProjectConfig | undefined;
  workspace: WorkspaceService;
}

interface SpaceContext {
  project: ProjectConfig;
  root: string;
}

type IdRoute = { Params: { id: string } };

/** Decodes and size-checks an upload batch; limits apply to decoded bytes. */
function decodeFiles(input: unknown): UploadFile[] {
  if (!Array.isArray(input) || input.length === 0) throw new FileMgrError(400, 'files is required');
  let total = 0;
  return input.map((f: { name?: unknown; dataBase64?: unknown }) => {
    if (typeof f?.name !== 'string' || typeof f.dataBase64 !== 'string') {
      throw new FileMgrError(400, 'Each file needs a name and dataBase64');
    }
    const b64 = f.dataBase64.replace(/^data:[^,]*;base64,/, '').trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new FileMgrError(400, `Invalid base64 data for ${f.name}`);
    const size = Buffer.byteLength(b64, 'base64');
    total += size;
    if (size > MAX_UPLOAD_FILE_BYTES) throw new FileMgrError(413, `File "${f.name}" exceeds the 25 MB limit`);
    if (total > MAX_UPLOAD_REQUEST_BYTES) throw new FileMgrError(413, 'Upload exceeds 48 MB per request');
    return { name: f.name, data: Buffer.from(b64, 'base64') };
  });
}

export function registerFileRoutes(app: FastifyInstance, deps: FileRouteDeps): void {
  const { workspace } = deps;

  async function handle(
    req: FastifyRequest<IdRoute>,
    reply: FastifyReply,
    mutation: { op: string; path: unknown } | null,
    run: (ctx: SpaceContext) => Promise<object>,
    status = 200
  ) {
    // `project:<id>` browses a workspace's own folder when no session is selected.
    const sess = req.params.id.startsWith('project:')
      ? ({ id: req.params.id, project_id: req.params.id.slice(8), status: 'active' } as SessionRecord)
      : deps.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = deps.projectForSession ? deps.projectForSession(sess) : deps.getProject(sess.project_id);
    if (!project && sess.workspace_mode === 'directory') {
      reply.code(409).send({ error: 'Session machine unavailable' });
      return null;
    }
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (mutation && sess.status === 'archived') {
      const reason = 'Session is archived; its files are read-only';
      return reply.code(403).send({ error: reason, reason });
    }
    if (mutation && sess.workspace_mode === 'directory') await deps.readyDirectory!(sess);
    const audit = mutation && { sessionId: sess.id, domain: project.domain, op: mutation.op, path: mutation.path };
    try {
      const result = await run({ project, root: sess.worktree_path || project.path });
      if (audit) app.log.info({ ...audit, result: 'ok' }, 'file mutation');
      return reply.code(status).send(result);
    } catch (err) {
      if (!(err instanceof FileMgrError)) throw err;
      if (audit) app.log.info({ ...audit, result: err.statusCode }, 'file mutation refused');
      return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
    }
  }

  app.get<IdRoute & { Querystring: { path?: string } }>('/api/sessions/:id/files', (req, reply) =>
    handle(req, reply, null, async ({ project, root }) => ({
      root,
      ...(await workspace.listDir(project, root, req.query.path ?? '')),
    }))
  );

  app.get<IdRoute & { Querystring: { path?: string } }>('/api/sessions/:id/files/download', (req, reply) =>
    handle(req, reply, null, async ({ project, root }) => {
      const file = await workspace.readFile(project, root, req.query.path as string);
      // Always an attachment, so a file from a repo is never rendered as a page on this origin.
      const name = encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
      reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${name}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store');
      return file.data;
    })
  );

  app.get<IdRoute>('/api/sessions/:id/files/status', (req, reply) =>
    handle(req, reply, null, ({ project, root }) => workspace.getFileStatus(project, root))
  );

  app.post<IdRoute & { Body: { path?: string } }>('/api/sessions/:id/files/mkdir', (req, reply) => {
    const rel = req.body?.path as string;
    return handle(req, reply, { op: 'mkdir', path: rel }, ({ project, root }) => workspace.makeDir(project, root, rel), 201);
  });

  app.post<IdRoute & { Body: { dir?: string; files?: unknown; onConflict?: string } }>(
    '/api/sessions/:id/files/upload',
    (req, reply) => {
      const dir = req.body?.dir ?? '';
      const onConflict = (req.body?.onConflict ?? 'fail') as ConflictMode;
      const names = Array.isArray(req.body?.files) ? req.body.files.map((f) => f?.name) : [];
      return handle(
        req,
        reply,
        { op: `upload:${onConflict}`, path: { dir, names } },
        async ({ project, root }) => {
          if (!['fail', 'replace', 'rename'].includes(onConflict)) throw new FileMgrError(400, 'Invalid onConflict');
          return workspace.writeFiles(project, root, dir, decodeFiles(req.body?.files), onConflict);
        },
        201
      );
    }
  );

  app.post<IdRoute & { Body: { path?: string; name?: string } }>('/api/sessions/:id/files/rename', (req, reply) => {
    const rel = req.body?.path as string;
    const name = req.body?.name;
    return handle(req, reply, { op: 'rename', path: { path: rel, name } }, ({ project, root }) =>
      workspace.renamePath(project, root, rel, name)
    );
  });

  app.delete<IdRoute & { Querystring: { path?: string; recursive?: string } }>(
    '/api/sessions/:id/files',
    (req, reply) => {
      const rel = req.query.path as string;
      const recursive = req.query.recursive === '1' || req.query.recursive === 'true';
      return handle(req, reply, { op: 'delete', path: rel }, ({ project, root }) =>
        workspace.deletePath(project, root, rel, recursive)
      );
    }
  );
}
