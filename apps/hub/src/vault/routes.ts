import { assetMarkdown, decodeImage, imageType, readAsset, writeAsset } from './assets.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { CouchVaultSync } from '../couchdb.js';
import type { HubDatabase } from '../db.js';
import type { DomainName, ProposalStatus } from '../types.js';
import { isArchivedPath, isDomain, VaultPathError } from '../vaultfs.js';
import { buildVaultBrief } from './brief.js';
import { VaultConflictError, VaultError, type SessionInfo, type VaultService } from './service.js';

/** Forward vault changes without broadcasting note bodies. */
export function forwardVaultEvents(vault: VaultService, emit: (event: string, payload: unknown) => void): void {
  vault.subscribe((e) => {
    if (e.type === 'folders') {
      emit('vault:folders', { domain: e.domain });
      return;
    }
    if (e.type === 'deleted') {
      emit('vault:deleted', { id: e.id });
      return;
    }
    const { markdown: _markdown, ...meta } = e.note;
    emit('vault:updated', {
      ...meta,
      sessionIds: e.sessionIds,
      archived: isArchivedPath(e.note.rel_path),
      restored: Boolean(e.restored),
    });
  });
}

export function registerVaultRoutes(
  app: FastifyInstance,
  deps: {
    db: HubDatabase;
    vault: VaultService;
    couch: CouchVaultSync;
    sessionInfo: (id: string) => SessionInfo | undefined;
  }
): void {
  const { db, vault, couch } = deps;

  const run = <T>(reply: FastifyReply, task: () => T) => {
    try {
      return task();
    } catch (err) {
      if (err instanceof VaultConflictError) {
        return reply.code(409).send({ error: err.message, current: err.current });
      }
      if (err instanceof VaultError) return reply.code(err.statusCode).send({ error: err.message });
      if (err instanceof VaultPathError) return reply.code(403).send({ error: err.message });
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return reply.code(404).send({ error: 'Path not found' });
      if (code === 'ENAMETOOLONG') return reply.code(400).send({ error: 'Path too long' });
      if (code === 'EPERM' || code === 'EACCES') return reply.code(403).send({ error: 'Access denied' });
      if (code === 'EEXIST' || code === 'ENOTEMPTY') return reply.code(409).send({ error: 'Path occupied' });
      throw err;
    }
  };
  const domainOf = (value: unknown): DomainName => {
    if (!isDomain(value)) throw new VaultError(400, 'domain must be PERSONAL, WORK or EXTRAS');
    return value;
  };
  const str = (value: unknown, name: string): string => {
    if (typeof value !== 'string') throw new VaultError(400, `${name} is required`);
    return value;
  };

  /** Listings leave archived notes out; the tree returns them as their own group. */
  const activeNotes = () => db.listVaultNotes().filter((n) => !isArchivedPath(n.rel_path));

  app.get('/api/vault/notes', async () => ({ notes: activeNotes(), sync: couch.getStatus() }));
  app.get('/api/vault/sync', async () => ({ status: couch.getStatus() }));
  app.post('/api/vault/sync', async () => {
    const result = await couch.syncAll();
    return { ...result, status: couch.getStatus(), notes: activeNotes() };
  });

  app.get<{ Querystring: { domain?: string; sessionId?: string } }>('/api/vault/tree', async (req, reply) =>
    run(reply, () => vault.tree(domainOf(req.query.domain), req.query.sessionId))
  );

  type FolderRequest = { Body: Record<string, unknown> | undefined };
  app.post<FolderRequest>('/api/vault/assets', async ({ body }, reply) =>
    run(reply, () => {
      const domain = domainOf(body?.domain);
      const note = vault.detail(str(body?.noteId, 'noteId'));
      if (note.domain !== domain || !note.relPath.startsWith(domain + '/')) {
        throw new VaultError(403, 'Note belongs to another domain');
      }
      if (note.archived) throw new VaultError(409, 'Restore the note before uploading');
      const name = str(body?.name, 'name');
      const file = writeAsset(vault.store, domain, decodeImage(body?.dataBase64));
      void couch.pushAsset(domain, file);
      return { file, url: `/api/vault/assets/${domain}/${file}`, markdown: assetMarkdown(note.relPath, file, name) };
    })
  );
  app.get<{ Params: { domain: string; file: string } }>('/api/vault/assets/:domain/:file', async ({ params }, reply) =>
    run(reply, () => {
      const bytes = readAsset(vault.store, domainOf(params.domain), params.file);
      return reply.type(imageType(params.file))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', 'sandbox')
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .send(bytes);
    })
  );

  app.post<FolderRequest>('/api/vault/folders', async ({ body }, reply) =>
    run(reply, () => vault.createFolder(domainOf(body?.domain), str(body?.folder, 'folder')))
  );
  app.patch<FolderRequest>('/api/vault/folders', async ({ body }, reply) =>
    run(reply, () => vault.renameFolder(domainOf(body?.domain), str(body?.from, 'from'), str(body?.to, 'to')))
  );
  app.delete<FolderRequest>('/api/vault/folders', async ({ body }, reply) =>
    run(reply, () => vault.deleteFolder(domainOf(body?.domain), str(body?.folder, 'folder')))
  );
  app.patch<FolderRequest & { Params: { id: string } }>('/api/vault/notes/:id/move', async ({ params, body }, reply) =>
    run(reply, () => {
      const { folder, domain, baseVersion } = body ?? {};
      if (baseVersion !== undefined && typeof baseVersion !== 'number') throw new VaultError(400, 'Invalid baseVersion');
      return vault.moveNote(params.id, str(folder, 'folder'), domain === undefined ? undefined : domainOf(domain), baseVersion);
    })
  );

  app.get<{ Querystring: { domain?: string; q?: string; archived?: string; mode?: string } }>('/api/vault/search', async (req, reply) =>
    run(reply, () => {
      const domain = domainOf(req.query.domain);
      const q = String(req.query.q ?? '');
      const archived = req.query.archived === '1';
      if (req.query.mode === 'lines') {
        return { hits: vault.searchLines(domain, q, archived) };
      }
      return { ids: vault.search(domain, q, archived) };
    })
  );

  app.get<{ Params: { id: string } }>('/api/vault/notes/:id', async (req, reply) =>
    run(reply, () => ({ note: vault.detail(req.params.id) }))
  );

  app.post<{ Body: Record<string, unknown> | undefined }>('/api/vault/notes', async (req, reply) =>
    run(reply, () => {
      const body = req.body ?? {};
      const title = str(body.title, 'title');
      // The old view sends its own id and the text; it gets the old record shape back.
      if (typeof body.id === 'string') {
        return { note: vault.legacySave(body as unknown as Parameters<VaultService['legacySave']>[0]) };
      }
      const note = vault.create({
        title,
        folder: typeof body.folder === 'string' ? body.folder : '',
        domain: domainOf(body.domain),
        isProposal: Boolean(body.isProposal),
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
      });
      return { note: vault.detail(note.id) };
    })
  );

  app.put<{ Params: { id: string }; Body: { baseVersion?: unknown; markdown?: unknown } | undefined }>(
    '/api/vault/notes/:id',
    async (req, reply) =>
      run(reply, () => {
        const { baseVersion, markdown } = req.body ?? {};
        if (typeof baseVersion !== 'number') throw new VaultError(400, 'baseVersion is required');
        return { note: vault.save(req.params.id, baseVersion, str(markdown, 'markdown')) };
      })
  );

  app.patch<{ Params: { id: string }; Body: { status?: ProposalStatus; baseVersion?: number } | undefined }>(
    '/api/vault/notes/:id/status',
    async (req, reply) =>
      run(reply, () => ({
        note: vault.setStatus(req.params.id, req.body?.status as ProposalStatus, req.body?.baseVersion),
      }))
  );

  app.post<{ Params: { id: string }; Body: { baseVersion?: number } | undefined }>(
    '/api/vault/notes/:id/archive',
    async (req, reply) => run(reply, () => ({ note: vault.archive(req.params.id, req.body?.baseVersion) }))
  );

  app.post<{ Params: { id: string }; Body: { sessionId?: unknown } | undefined }>(
    '/api/vault/notes/:id/restore',
    async (req, reply) =>
      run(reply, () => {
        const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
        return { note: vault.restore(req.params.id, sessionId) };
      })
  );

  app.get<{ Params: { id: string } }>('/api/vault/notes/:id/revisions', async (req, reply) =>
    run(reply, () => ({ revisions: vault.revisions(req.params.id) }))
  );

  app.get<{ Params: { id: string; version: string } }>(
    '/api/vault/notes/:id/revisions/:version',
    async (req, reply) => run(reply, () => vault.revision(req.params.id, Number(req.params.version)))
  );

  app.get<{ Querystring: { sessionId?: string } }>('/api/vault/contract', async (req, reply) =>
    run(reply, () => {
      const session = req.query.sessionId ? deps.sessionInfo(req.query.sessionId) : undefined;
      if (!session) throw new VaultError(404, 'Session not found');
      const vaultDir = vault.store.getVaultDir();
      return {
        domain: session.domain,
        vaultDir,
        contract: buildVaultBrief({
          vaultDir,
          domain: session.domain,
          sessionId: session.id,
          projectId: session.projectId,
        }),
      };
    })
  );

  app.post('/api/vault/rescan', async () => {
    vault.reconcile();
    return { ok: true };
  });
}
