import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { HubDatabase } from '../db.js';
import { checkFilePathGuard, isMcpAllowedInDomain, redactSecrets } from '../guard.js';
import { vaultBuiltin } from '../mcp/builtins.js';
import type { MemoryType } from '../types.js';
import { isDomain } from '../vaultfs.js';
import type { MemorySearchInput, VaultRetrievalService } from './retrieval.js';
import { AGENT_AUTHOR, WIKI_WRITE_PROTECTED, VaultError, type SessionInfo, type VaultService } from './service.js';

const string = { type: 'string' };
const tool = (name: string, properties: Record<string, object>, required = Object.keys(properties)) =>
  ({ name, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
const noteTools = [
  tool('list_notes', {}),
  tool('search_notes', { query: string }),
  tool('read_note', { id: string }),
  tool('create_note', { title: string, markdown: string, folder: string, isProposal: { type: 'boolean' } }, ['title', 'markdown']),
  tool('save_note', { id: string, markdown: string, baseVersion: { type: 'integer' }, baseHash: string }),
];

const memoryTypes: MemoryType[] = ['adr', 'module', 'gotcha', 'invariant', 'spec'];
const memoryTools = [
  tool('vault_search', {
    query: string,
    active_paths: { type: 'array', items: string },
    types: { type: 'array', items: { ...string, enum: memoryTypes } },
    scope: { ...string, enum: ['project', 'domain'] },
    limit: { type: 'number' },
  }, []),
  tool('vault_read', { id: string, heading: string }, ['id']),
  tool('vault_links', { id: string }),
];

const candidateTypes = ['gotcha', 'module', 'invariant', 'adr'];
const rememberTool = tool('vault_remember', {
  memory_type: { ...string, enum: candidateTypes, default: 'gotcha' },
  title: { ...string, minLength: 1, maxLength: 120 },
  summary: { ...string, minLength: 1, maxLength: 240 },
  paths: { type: 'array', maxItems: 15, items: { ...string, maxLength: 120 } },
  detail: { ...string, maxLength: 1000 },
}, ['title', 'summary']);

class CandidateError extends VaultError {}

export function rememberMemory(db: HubDatabase, session: SessionInfo, args: Record<string, unknown>) {
  if (session.archived) throw new CandidateError(403, 'Session is archived');
  if (!session.projectId) throw new CandidateError(400, 'Session has no project');
  if (db.countSessionMemoryCandidates(session.id) >= 10)
    throw new CandidateError(429, 'Session memory candidate limit (10) reached');

  const { memory_type = 'gotcha', title, summary, paths = [], detail = '' } = args;
  if (typeof memory_type !== 'string' || !candidateTypes.includes(memory_type))
    throw new CandidateError(400, 'Invalid memory_type');
  if (typeof title !== 'string' || !title.trim() || title.length > 120)
    throw new CandidateError(400, 'Title must be non-empty and at most 120 characters');
  if (typeof summary !== 'string' || !summary.trim() || summary.length > 240)
    throw new CandidateError(400, 'Summary must be non-empty and at most 240 characters');
  if (typeof detail !== 'string' || detail.length > 1000)
    throw new CandidateError(400, 'Detail must be a string of at most 1000 characters');
  if (!Array.isArray(paths) || paths.length > 15 || paths.some(path =>
    typeof path !== 'string' || !path.trim() || path.length > 120 || !checkFilePathGuard(path).allowed))
    throw new CandidateError(400, 'Invalid or protected memory paths');

  const id = db.addMemoryCandidate({
    domain: session.domain, project_id: session.projectId, session_id: session.id, memory_type,
    title: redactSecrets(title.trim()), summary: redactSecrets(summary.trim()),
    paths_json: JSON.stringify(paths), detail: redactSecrets(detail),
  });
  return { ok: true, id, queued: true };
}

// Both transports accept the same filters. Domain and project come from the caller separately.
export function memorySearchFilters(args: Record<string, unknown>): Omit<MemorySearchInput, 'domain' | 'projectId'> {
  const { scope, query, active_paths, types, limit } = args;
  const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(item => typeof item === 'string');
  const validTypes = (value: unknown): value is MemoryType[] =>
    strings(value) && value.every(item => memoryTypes.some(type => type === item));
  if ((scope !== undefined && scope !== 'project' && scope !== 'domain') ||
      (query !== undefined && typeof query !== 'string') ||
      (active_paths !== undefined && !strings(active_paths)) ||
      (types !== undefined && !validTypes(types)) ||
      (limit !== undefined && typeof limit !== 'number'))
    throw new VaultError(400, 'Invalid memory search filters');
  return { scope, query, active_paths, types, limit };
}

function call(vault: VaultService, session: SessionInfo, name: string, args: Record<string, unknown>,
  tools: typeof noteTools, retrieval?: VaultRetrievalService, db?: HubDatabase) {
  const { domain } = session;
  const schema = tools.find(t => t.name === name)?.inputSchema;
  if (!schema || Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) ||
      schema.required.some(k => !Object.hasOwn(args, k))) throw Error();
  const text = (key: string) => {
    const value = args[key];
    if (typeof value !== 'string') throw Error();
    return value;
  };
  if (db && name === 'vault_remember') return rememberMemory(db, session, args);
  if (retrieval && name === 'vault_search')
    return retrieval.search({ domain, projectId: session.projectId, ...memorySearchFilters(args) });
  if (retrieval && name === 'vault_read')
    return retrieval.read({ domain, id: text('id'), heading: args.heading === undefined ? undefined : text('heading') });
  if (retrieval && name === 'vault_links') return retrieval.links({ domain, id: text('id') });
  if (name === 'create_note') {
    const folder = args.folder === undefined ? '' : text('folder');
    const row = vault.create({ domain, sessionId: session.id, title: text('title'), markdown: text('markdown'),
      isProposal: args.isProposal === true, folder, author: AGENT_AUTHOR });
    return vault.detail(row.id);
  }
  // Resolve former paths through the index and keep the session's active-note scope.
  const notes = vault.tree(domain).notes.filter(n => n.domain === domain);
  if (name === 'list_notes') return notes;
  if (name === 'search_notes') {
    const ids = new Set(vault.search(domain, text('query')));
    return notes.filter(n => ids.has(n.id));
  }
  const id = text('id');
  const oldId = (vault.noteAtPath(id) ?? vault.noteAtPath(`${domain}/${id}`))?.id;
  const note = notes.find(n => n.id === id) ?? notes.find(n => n.id === oldId);
  if (!note) throw Error();
  if (name === 'read_note') return vault.detail(note.id);
  if (name !== 'save_note' || typeof args.baseVersion !== 'number' || !vault.store.exists(note.relPath)) throw Error();
  return vault.save(note.id, args.baseVersion, text('markdown'), { baseHash: text('baseHash'), agent: true });
}

interface Request {
  id?: number | string;
  method: string;
  params?: { name: string; arguments?: Record<string, unknown> };
}

export function registerSessionMcps(app: FastifyInstance, vault: VaultService,
  lookup: (id: string) => SessionInfo | undefined, origin: string,
  retrieval?: VaultRetrievalService, db?: HubDatabase) {
  const tools = [...noteTools, ...(retrieval ? memoryTools : []), ...(db ? [rememberTool] : [])];
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');
  // Standalone vault consumers can register without a hub agent database.
  const bindings = new Map<string, SessionInfo>();
  function scoped(sessionId: string, launchId?: string) {
    const session = lookup(sessionId);
    if (!session || !isDomain(session.domain) || session.archived ||
        !isMcpAllowedInDomain(vaultBuiltin, session.domain)) return null;
    const token = randomUUID();
    if (db) {
      if (!launchId || !db.db.prepare(`UPDATE mcp_launches SET vault_hash=?
        WHERE id=? AND session_id=? AND domain=?`).run(hash(token), launchId, session.id, session.domain).changes)
        return null;
    } else bindings.set(hash(token), { ...session });
    return vaultBuiltin.resolve({ domain: session.domain, vaultUrl: origin + '/api/mcp/vault/' + token });
  }
  app.route({
    method: ['GET', 'HEAD', 'DELETE'], url: '/api/mcp/vault/:token', logLevel: 'silent',
    exposeHeadRoute: false,
    handler: async (_req, reply) => reply.header('Allow', 'POST').code(405).send(),
  });
  app.post<{ Params: { token: string }; Body: Request }>('/api/mcp/vault/:token', { logLevel: 'silent' }, async ({ params, body }, reply) => {
    const digest = hash(params.token);
    const bound = db ? db.db.prepare(`SELECT l.session_id AS id, l.domain, l.run_id FROM mcp_launches l
      LEFT JOIN agent_runs a ON a.id=l.run_id AND a.session_id=l.session_id
      WHERE l.vault_hash=? AND (l.run_id IS NULL OR a.role <> 'orchestrator-parked')`).get(digest) as
      (Pick<SessionInfo, 'id' | 'domain'> & { run_id: string | null }) | undefined : bindings.get(digest);
    if (bound && 'run_id' in bound && typeof bound.run_id === 'string' && db?.unverifiedMcpRuns.has(bound.run_id))
      return reply.code(503).send();
    const session = bound && lookup(bound.id);
    if (!bound || !session || session.archived || session.domain !== bound.domain ||
        !isMcpAllowedInDomain(vaultBuiltin, session.domain))
      return reply.code(404).send();
    if (body?.id === undefined) return reply.code(202).send();
    const rpc = { jsonrpc: '2.0', id: body.id };
    if (body.method === 'initialize') return { ...rpc, result: { protocolVersion: '2025-03-26',
      capabilities: { tools: {} }, serverInfo: { name: 'niu-vault', version: '1' } } };
    if (body.method === 'ping') return { ...rpc, result: {} };
    if (body.method === 'tools/list') return { ...rpc, result: { tools } };
    if (body.method !== 'tools/call' || !body.params)
      return { ...rpc, error: { code: -32601, message: 'Unknown method' } };
    try {
      const value = await call(vault, session, body.params.name, body.params.arguments ?? {}, tools, retrieval, db);
      return { ...rpc, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } };
    } catch (err) {
      const text = err instanceof CandidateError || (err instanceof Error && err.message === WIKI_WRITE_PROTECTED)
        ? err.message : 'Invalid request, unavailable note or stale edit';
      return { ...rpc, result: { isError: true, content: [{ type: 'text', text }] } };
    }
  });
  return scoped;
}
