import { decodeImage, imageType, readAttachment, uploadAttachment } from './assets.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { HubDatabase } from '../db.js';
import type { DomainName, ProposalStatus } from '../types.js';
import { isArchivedPath, isDomain, VaultPathError } from '../vaultfs.js';
import { cleanFeedback } from './approval.js';
import { auditProjectDrift } from './driftAudit.js';
import type { GitStalenessCache } from './staleness.js';
import { memorySearchFilters, rememberMemory } from './mcp.js';
import type { VaultRetrievalService } from './retrieval.js';
import { saveVaultSyncConfig, type VaultGitSync } from './gitSync.js';
import { hasPairedBrowser, pairingMode } from '../pairing.js';
import { buildVaultBrief } from './brief.js';
import { domainsCompatible, VaultConflictError, VaultError, type SessionInfo, type VaultService, type NoteDetail } from './service.js';
import type { WikiJobs } from './wikiJobs.js';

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
    retrieval?: VaultRetrievalService;
    sync?: VaultGitSync;
    /** Where the dashboard saves the sync settings. */
    syncConfigFile?: string;
    staleness?: GitStalenessCache;
    projectName?: (projectId: string) => string | undefined;
    sessionInfo: (id: string) => SessionInfo | undefined;
    wiki?: {
      jobs: WikiJobs;
      past: Parameters<WikiJobs['queueProject']>[2];
    };
    /** Called after a proposal becomes approved; returns what to tell the user. */
    onApproved?: (note: NoteDetail, targetSessionId?: string) => Promise<string>;
    /** Called when the user rejects or asks for changes, with their typed details (may be empty). */
    onFeedback?: (note: NoteDetail, verdict: 'rejected' | 'changes_requested', feedback: string, targetSessionId?: string) => Promise<string>;
  }
): void {
  const { db, vault } = deps;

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

  // The dashboard has an unscoped view. A session request is always restricted
  // by its stored project, including legacy endpoints and id-only mutations.
  app.addHook('preHandler', async (req, reply) => {
    if (!req.routeOptions.url?.startsWith('/api/vault/')) return;
    const query = req.query as Record<string, unknown>;
    const body = req.body as Record<string, unknown> | undefined;
    const params = req.params as Record<string, string>;
    const sid = query.sessionId ?? body?.sessionId;
    if (sid === undefined) return;
    const session = typeof sid === 'string' && deps.sessionInfo(sid);
    if (!session || (body?.sessionId !== undefined && body.sessionId !== sid))
      return reply.code(404).send({ error: 'Session not found' });
    if ([query.domain, body?.domain, params.domain].some(d => d !== undefined && d !== session.domain))
      return reply.code(session.domain === 'WORK' ? 403 : 400).send({ error: 'Session domain mismatch' });
    const id = params.id ?? (typeof body?.id === 'string' ? body.id : undefined);
    const note = id && (db.getVaultNote(id) ?? (req.method === 'GET' ? vault.noteAtPath(id) : undefined));
    // WORK sessions get an explicit 403 for cross-domain reads; other denials stay 404.
    if (note && !domainsCompatible(note.domain, session.domain) && session.domain === 'WORK' && req.method === 'GET')
      return reply.code(403).send({ error: 'Note belongs to another domain' });
    if ((note && !domainsCompatible(note.domain, session.domain)) ||
        req.routeOptions.url === '/api/vault/rescan')
      return reply.code(404).send({ error: 'Not found' });
  });

  const runAsync = async <T>(reply: FastifyReply, task: () => Promise<T>) => {
    try {
      return await task();
    } catch (err) {
      return run(reply, () => { throw err; });
    }
  };
  const requireRetrieval = () => {
    if (!deps.retrieval) throw new VaultError(503, 'Memory retrieval unavailable');
    return deps.retrieval;
  };
  type MemoryQuery = { Querystring: Record<string, unknown> };
  type MemoryPost = MemoryQuery & { Body: Record<string, unknown> };
  const memorySession = (id: unknown) => {
    if (id === undefined) return undefined;
    const session = typeof id === 'string' && deps.sessionInfo(id);
    if (!session) throw new VaultError(404, 'Session not found');
    return session;
  };

  app.post<MemoryPost>('/api/vault/memory/remember', async ({ body }, reply) =>
    run(reply, () => {
      const session = memorySession(body?.sessionId);
      if (!session) throw new VaultError(400, 'sessionId is required');
      return rememberMemory(db, session, body);
    })
  );
  app.post<MemoryPost>('/api/vault/memory/audit', async ({ body, query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(body?.sessionId ?? query.sessionId);
      const domain = session ? session.domain : domainOf(body?.domain);
      const projectId = session ? session.projectId : str(body?.projectId, 'projectId');
      if (!projectId?.trim()) throw new VaultError(400, 'projectId is required');
      const commitThreshold = body?.commitThreshold;
      if (commitThreshold !== undefined && (typeof commitThreshold !== 'number' ||
          !Number.isSafeInteger(commitThreshold) || commitThreshold < 0))
        throw new VaultError(400, 'commitThreshold must be a non-negative integer');
      if (!deps.staleness) throw new VaultError(503, 'Memory audit unavailable');
      return auditProjectDrift({ db, vault, staleness: deps.staleness, domain, projectId, commitThreshold });
    })
  );
  app.post<MemoryPost>('/api/vault/memory/search', async ({ body, query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(body?.sessionId ?? query.sessionId);
      const domain = session ? session.domain : domainOf(body?.domain);
      const projectId = session ? session.projectId : typeof body?.projectId === 'string' ? body.projectId : undefined;
      return requireRetrieval().search({ domain, projectId, ...memorySearchFilters(body ?? {}) });
    })
  );
  app.post<MemoryPost>('/api/vault/memory/read', async ({ body, query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(body?.sessionId ?? query.sessionId);
      const domain = session ? session.domain : domainOf(body?.domain);
      return requireRetrieval().read({
        domain, id: str(body?.id, 'id'), heading: typeof body?.heading === 'string' ? body.heading : undefined,
      });
    })
  );
  app.post<MemoryPost>('/api/vault/memory/links', async ({ body, query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(body?.sessionId ?? query.sessionId);
      const domain = session ? session.domain : domainOf(body?.domain);
      return requireRetrieval().links({ domain, id: str(body?.id, 'id') });
    })
  );
  app.get<MemoryQuery>('/api/vault/memory/boot', async ({ query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(query.sessionId);
      if (!session) throw new VaultError(404, 'Session not found');
      const activePaths = typeof query.paths === 'string'
        ? query.paths.split(',').map(path => path.trim()).filter(Boolean) : undefined;
      const retrieval = requireRetrieval();
      const { buildMemoryBootBrief } = await import('./memoryBrief.js');
      return buildMemoryBootBrief({
        vault, retrieval, domain: session.domain, projectId: session.projectId,
        projectName: session.projectId ? deps.projectName?.(session.projectId) : undefined,
        sessionId: session.id, role: typeof query.role === 'string' ? query.role : 'orchestrator', activePaths,
      });
    })
  );
  app.get<MemoryQuery>('/api/vault/memory/staleness', async ({ query }, reply) =>
    runAsync(reply, async () => {
      const session = memorySession(query.sessionId);
      const domain = session ? session.domain : domainOf(query.domain);
      const projectId = typeof query.projectId === 'string' ? query.projectId : session?.projectId;
      if (!projectId || !deps.retrieval) return { staleness: {} };
      return { staleness: await deps.retrieval.projectStaleness(domain, projectId) };
    })
  );

  /** Listings leave archived notes out; the tree returns them as their own group. */
  const activeNotes = () => db.listVaultNotes().filter((n) => !isArchivedPath(n.rel_path));

  app.get<{ Querystring: { domain?: string; sessionId?: string } }>('/api/vault/notes', async ({ query }) => {
    const domain = query.sessionId ? deps.sessionInfo(query.sessionId)?.domain : query.domain;
    return { notes: activeNotes().filter(n => domain === undefined || n.domain === domain) };
  });
  app.post<{ Body: { domain: DomainName; ids: string[] } }>(
    '/api/vault/confirm-deletes', async ({ body }, reply) =>
      run(reply, () => vault.confirmDeletes(domainOf(body?.domain), body.ids))
  );
  app.post<{ Params: { id: string }; Body: { domain: DomainName } }>(
    '/api/vault/notes/:id/dismiss-return', async ({ params, body }, reply) =>
      run(reply, () => vault.dismissReturn(params.id, domainOf(body?.domain)))
  );

  // Files loose agent-written project notes. GET previews; POST moves only the previewed
  // entries it is sent. A session sees and moves only its own domain.
  const migrationScope = (sessionId: unknown, domain: unknown) => typeof sessionId === 'string'
    ? deps.sessionInfo(sessionId)!.domain : domain === undefined ? undefined : domainOf(domain);
  app.get<{ Querystring: { domain?: string; sessionId?: string } }>(
    '/api/vault/migrations/project-notes', async ({ query }, reply) =>
      run(reply, () => vault.previewProjectNotes(migrationScope(query.sessionId, query.domain))));
  app.post<{ Querystring: { domain?: string; sessionId?: string };
    Body: { moves?: unknown; domain?: unknown; sessionId?: unknown } | undefined }>(
    '/api/vault/migrations/project-notes', async ({ query, body }, reply) =>
      run(reply, () => vault.migrateProjectNotes(body?.moves,
        migrationScope(query.sessionId ?? body?.sessionId, query.domain ?? body?.domain))));

  app.post<{ Body: Record<string, unknown> }>('/api/vault/notes/upload', async (req, reply) =>
    run(reply, () => {
      const body = req.body ?? {};
      const note = vault.uploadFile({
        domain: domainOf(body.domain),
        folder: typeof body.folder === 'string' ? body.folder : '',
        fileName: str(body.fileName, 'fileName'),
        content: str(body.content, 'content'),
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
      });
      return { note: vault.detail(note.id) };
    })
  );

  app.get<{ Querystring: { domain?: string; sessionId?: string } }>('/api/vault/tree', async (req, reply) =>
    run(reply, () => vault.tree(domainOf(req.query.domain), req.query.sessionId))
  );

  app.get<{ Querystring: { domain?: string; sessionId?: string } }>('/api/vault/graph', async ({ query }, reply) => {
    reply.header('Cache-Control', 'no-store');
    return run(reply, () => vault.graph(domainOf(query.domain)));
  });

  const wiki = deps.wiki;
  if (wiki) {
    app.post<{ Params: { projectId: string }; Body: { domain?: unknown } }>(
      '/api/vault/wiki/projects/:projectId/bootstrap', async ({ params, body }, reply) =>
        runAsync(reply, async () => {
          await wiki.jobs.queueBootstrap(domainOf(body?.domain), params.projectId);
          return reply.code(202).send({ ok: true });
        })
    );
    app.get<{ Querystring: { domain?: string; sessionId?: string; projectId?: string } }>(
      '/api/vault/wiki/jobs', async ({ query }, reply) => {
        reply.header('Cache-Control', 'no-store');
        return run(reply, () => {
          // Projectless legacy sessions have no known domain and are visible only in an unscoped listing.
          const domain = query.domain === undefined && query.sessionId === undefined ? 'UNASSIGNED' : domainOf(query.domain);
          return { jobs: wiki.jobs.list(domain, query.projectId === undefined ? undefined : str(query.projectId, 'projectId')) };
        });
      }
    );
    app.get<{ Querystring: { domain?: string; sessionId?: string; projectId?: string } }>(
      '/api/vault/wiki/jobs/log', async ({ query }, reply) => {
        reply.header('Cache-Control', 'no-store');
        return run(reply, () => ({ lines: wiki.jobs.logs(domainOf(query.domain), str(query.projectId, 'projectId')) }));
      }
    );
    app.patch<{ Params: { jobId: string }; Body: Record<string, unknown> | undefined }>(
      '/api/vault/wiki/jobs/:jobId', async ({ params, body }, reply) => run(reply, () => {
        const domain = domainOf(body?.domain);
        const action = body?.action;
        if (action !== 'retry' && action !== 'dismiss') throw new VaultError(400, 'Invalid wiki job action');
        if (!/^[1-9]\d{0,18}$/.test(params.jobId)) throw new VaultError(400, 'Invalid wiki job id');
        wiki.jobs.change(domain, params.jobId, action);
        return { ok: true };
      })
    );
    app.post<{ Params: { projectId: string }; Body: Record<string, unknown> | undefined }>(
      '/api/vault/wiki/projects/:projectId/update', async ({ params, body }, reply) => {
        try {
          await wiki.jobs.queueProject(domainOf(body?.domain), params.projectId, wiki.past);
          return reply.code(202).send({ ok: true });
        } catch (err) {
          return run(reply, () => { throw err; });
        }
      }
    );
  }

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
      const file = uploadAttachment(vault.store, domain, note.relPath, name, decodeImage(body?.dataBase64));
      return { file, url: `/api/vault/assets/${domain}/${encodeURIComponent(file)}`, markdown: `![[${file}]]` };
    })
  );
  app.get<{ Params: { domain: string; file: string }; Querystring: { folder?: string; source?: string } }>('/api/vault/assets/:domain/:file', async ({ params, query }, reply) =>
    run(reply, () => {
      const bytes = readAttachment(vault.store, domainOf(params.domain), params.file,
        typeof query.folder === 'string' ? query.folder : '', typeof query.source === 'string' ? query.source : '');
      return reply.type(imageType(params.file))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', 'sandbox')
        .header('Cache-Control', 'private, no-store')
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
    run(reply, () => {
      const { id } = req.params;
      return { note: vault.detail(vault.row(id)?.id ?? vault.noteAtPath(id)?.id ?? id) };
    })
  );

  app.post<{ Body: Record<string, unknown> | undefined; Querystring: { sessionId?: string } }>('/api/vault/notes', async (req, reply) =>
    run(reply, () => {
      const body = req.body ?? {};
      const title = str(body.title, 'title');
      // The old view sends its own id and the text; it gets the old record shape back.
      if (typeof body.id === 'string') {
        const sessionId = req.query.sessionId ?? body.sessionId;
        const sessionDomain = typeof sessionId === 'string' ? deps.sessionInfo(sessionId)?.domain : undefined;
        return { note: vault.legacySave(body as unknown as Parameters<VaultService['legacySave']>[0],
          sessionDomain) };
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

  app.put<{
    Params: { id: string };
    Querystring: { sessionId?: string };
    Body: { baseVersion?: unknown; markdown?: unknown; baseText?: unknown; baseHash?: string;
      autosave?: unknown; sessionId?: string } | undefined;
  }>(
    '/api/vault/notes/:id',
    async (req, reply) =>
      run(reply, () => {
        const { baseVersion, markdown, baseText, baseHash, autosave } = req.body ?? {};
        if (typeof baseVersion !== 'number') throw new VaultError(400, 'baseVersion is required');
        return { note: vault.save(req.params.id, baseVersion, str(markdown, 'markdown'), {
          baseText: baseText === undefined ? undefined : str(baseText, 'baseText'),
          baseHash,
          autosave: autosave === true,
          agent: (req.query.sessionId ?? req.body?.sessionId) !== undefined,
        }) };
      })
  );

  app.patch<{ Params: { id: string }; Body: { status?: ProposalStatus; baseVersion?: number; baseHash?: string } | undefined }>(
    '/api/vault/notes/:id/status',
    async ({ params, body }, reply) => run(reply, () => {
      if (vault.detail(params.id).isProposal) throw new VaultError(400, 'Use POST /decision with baseVersion for proposals');
      return { note: vault.setStatus(params.id, body?.status as ProposalStatus, body?.baseVersion, body?.baseHash) };
    })
  );

  app.post<{ Params: { id: string }; Body: {
    sessionId?: unknown; decision?: unknown; baseVersion?: number; baseHash?: string; status?: ProposalStatus; feedback?: unknown;
    targetSessionId?: unknown;
  } | undefined }>(
    '/api/vault/notes/:id/decision',
    async (req, reply) => {
      let approved: NoteDetail | undefined;
      let validatedTargetSessionId: string | undefined;
      let verdict: { note: NoteDetail; status: 'rejected' | 'changes_requested' } | undefined;
      const result = await run(reply, () => {
        const current = vault.detail(req.params.id);
        const { sessionId, decision, baseVersion, baseHash } = req.body ?? {};
        if (!Number.isSafeInteger(baseVersion)) throw new VaultError(400, 'Invalid baseVersion');
        // Chat decisions come from the lead and must not message the lead back.
        if (decision !== undefined || sessionId !== undefined) {
          if (decision !== 'approved' && decision !== 'rejected') throw new VaultError(400, 'decision must be approved or rejected');
          const session = deps.sessionInfo?.(str(sessionId, 'sessionId'));
          if (!session) throw new VaultError(404, 'Session not found');
          if (!domainsCompatible(current.domain, session.domain)) throw new VaultError(404, 'Note not found');
          if (!current.isProposal) throw new VaultError(409, 'Not a proposal');
          return { note: vault.setStatus(req.params.id, decision, baseVersion, baseHash) };
        }
        if (!current.isProposal) throw new VaultError(409, 'Not a proposal');
        const approving = req.body?.status === 'approved' && current.status !== 'approved';
        const requestingChanges = req.body?.status === 'changes_requested' && current.status !== 'changes_requested';
        if (approving || requestingChanges) {
          const targetSid = req.body?.targetSessionId;
          if (typeof targetSid === 'string' && targetSid) {
            const session = deps.sessionInfo?.(targetSid);
            if (!session) throw new VaultError(404, 'Session not found');
            if (db.getSession(targetSid)?.status === 'archived') throw new VaultError(409, 'Session is archived');
            if (!domainsCompatible(current.domain, session.domain)) throw new VaultError(403, 'Domain mismatch');
            validatedTargetSessionId = targetSid;
          }
          if (approving && !current.hasSession && !validatedTargetSessionId) throw new VaultError(409, 'No active session to approve for');
        }
        const note = vault.setStatus(req.params.id, req.body?.status as ProposalStatus, baseVersion, baseHash);
        if (approving) approved = note;
        const status = req.body?.status;
        if ((status === 'rejected' || status === 'changes_requested') && current.status !== status) {
          verdict = { note, status };
        }
        return { note };
      });
      if (verdict && deps.onFeedback) {
        const feedback = cleanFeedback(req.body?.feedback);
        const targetSessionId = verdict.status === 'changes_requested'
          ? validatedTargetSessionId ?? vault.activeSessions(verdict.note.id)[0]
          : undefined;
        const notice = await deps.onFeedback(verdict.note, verdict.status, feedback, targetSessionId)
          .catch(() => 'The session could not be told. Tell its lead yourself.');
        return { note: verdict.note, notice, targetSessionId };
      }
      if (!approved || !deps.onApproved) return result;
      // The approval is already saved, so a failed notice must not turn into a failed request.
      const notice = await deps.onApproved(approved, validatedTargetSessionId)
        .catch(() => 'The session could not be told. Tell it to continue.');
      return { note: approved, notice, targetSessionId: validatedTargetSessionId };
    }
  );

  app.delete<{ Params: { id: string }; Body: { domain?: unknown; baseVersion?: number; baseHash?: string } }>(
    '/api/vault/notes/:id',
    async ({ params, body }, reply) => run(reply, () => {
      const { domain, baseVersion, baseHash } = body ?? {};
      if (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) throw new VaultError(400, 'Invalid baseVersion');
      return vault.deleteNote(params.id, domainOf(domain), baseVersion, baseHash);
    })
  );

  app.post<{ Params: { id: string }; Body: { baseVersion?: number } | undefined }>(
    '/api/vault/notes/:id/archive',
    async (req, reply) => run(reply, () => ({ note: vault.archive(req.params.id, req.body?.baseVersion) }))
  );

  app.get<{ Params: { id: string }; Querystring: { domain?: string } }>(
    '/api/vault/notes/:id/restore-preview',
    async (req, reply) => run(reply, () => vault.restorePreview(req.params.id, domainOf(req.query.domain)))
  );

  app.post<{ Params: { id: string }; Body: { sessionId?: unknown; domain?: unknown } | undefined }>(
    '/api/vault/notes/:id/restore',
    async (req, reply) =>
      run(reply, () => {
        const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
        const domain = req.body?.domain === undefined ? undefined : domainOf(req.body.domain);
        return { note: vault.restore(req.params.id, sessionId, domain) };
      })
  );

  app.post<{ Params: { id: string }; Body: { domain?: unknown } | undefined }>(
    '/api/vault/notes/:id/purge',
    async (req, reply) => run(reply, () => vault.purge(req.params.id, domainOf(req.body?.domain)))
  );

  app.get<{ Params: { id: string } }>('/api/vault/notes/:id/revisions', async (req, reply) =>
    run(reply, () => ({ revisions: vault.revisions(req.params.id) }))
  );

  app.get<{ Params: { id: string; version: string } }>(
    '/api/vault/notes/:id/revisions/:version',
    async (req, reply) => run(reply, () => vault.revision(req.params.id, req.params.version))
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

  const sync = deps.sync;
  if (sync) {
    // Sync and the confirmation of held deletes belong to the person at the dashboard, not to a session.
    const dashboardOnly = (body: Record<string, unknown> | undefined, query: Record<string, unknown>) => {
      if (body?.sessionId !== undefined || query.sessionId !== undefined) throw new VaultError(403, 'Not available to sessions');
    };
    app.get<MemoryQuery>('/api/vault/sync', async ({ query }, reply) => run(reply, () => {
      dashboardOnly(undefined, query);
      reply.header('Cache-Control', 'no-store');
      return sync.status();
    }));
    app.post<MemoryPost>('/api/vault/sync', async ({ body, query }, reply) =>
      runAsync(reply, async () => {
        dashboardOnly(body, query);
        return sync.syncNow();
      })
    );
    const configFile = deps.syncConfigFile;
    if (configFile) {
      app.get<MemoryQuery>('/api/vault/sync/config', async ({ query }, reply) => run(reply, () => {
        dashboardOnly(undefined, query);
        reply.header('Cache-Control', 'no-store');
        return sync.settings();
      }));
      app.put<MemoryPost>('/api/vault/sync/config', async (req, reply) =>
        runAsync(reply, async () => {
          const { body, query } = req;
          // The remote decides where every note is sent, so this is a person's action.
          if (pairingMode() === 'off') {
            return reply.code(403).send({ error: 'Changing vault sync here needs browser pairing. Edit config/vault-sync.json instead.' });
          }
          if (!hasPairedBrowser(req)) {
            return reply.code(401).send({ error: 'Pair this browser to change vault sync.', code: 'pairing_required' });
          }
          dashboardOnly(body, query);
          let config;
          try {
            config = saveVaultSyncConfig(configFile, body ?? {}, vault.store.getVaultDir());
          } catch (err) {
            throw new VaultError(400, (err as Error).message);
          }
          await sync.reconfigure(config);
          return sync.status();
        })
      );
    }
    app.post<MemoryPost>('/api/vault/sync/confirm-deletes', async (req, reply) =>
      runAsync(reply, async () => {
        const { body, query } = req;
        // A paired browser stands for the person, as for other user-only actions. A local program can
        // only be told apart while pairing is on.
        if (pairingMode() !== 'off' && !hasPairedBrowser(req)) {
          return reply.code(401).send({ error: 'Pair this browser to confirm held deletes.', code: 'pairing_required' });
        }
        dashboardOnly(body, query);
        const token = str(body?.token, 'token');
        return sync.confirmDeletes(token).catch((err: Error) => { throw new VaultError(409, err.message); });
      })
    );
  }

  app.post('/api/vault/rescan', async () => {
    // Reconcile also files proposals whose project is now known, even when their text is unchanged.
    vault.reconcile();
    return { ok: true };
  });
}
