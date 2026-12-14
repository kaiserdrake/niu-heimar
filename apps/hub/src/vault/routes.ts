import type { FastifyInstance, FastifyReply } from 'fastify';
import type { CouchVaultSync } from '../couchdb.js';
import type { HubDatabase } from '../db.js';
import type { DomainName, ProposalStatus } from '../types.js';
import { isArchivedPath, isDomain } from '../vaultfs.js';
import { buildVaultBrief } from './brief.js';
import { VaultConflictError, VaultError, type SessionInfo, type VaultService } from './service.js';

/** The `vault:updated` / `vault:deleted` WebSocket messages for one vault event. */
export function forwardVaultEvents(vault: VaultService, emit: (event: string, payload: unknown) => void): void {
  vault.subscribe((e) => {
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

  app.get<{ Querystring: { domain?: string; q?: string; archived?: string } }>('/api/vault/search', async (req, reply) =>
    run(reply, () => ({
      ids: vault.search(domainOf(req.query.domain), String(req.query.q ?? ''), req.query.archived === '1'),
    }))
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
