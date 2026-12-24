// The API behind the Plugins page. Reading needs the usual pairing; every change needs a paired
// browser, because agents on the hub machine can call the API without one.
//
// Base /api/plugins/installed. `InstalledPlugin` and `PermissionChanges` are declared in store.ts.
//   GET    ''            -> { plugins, purged: {id, at}[], management: {available, reason?} }
//   GET    /:id          -> { plugin }
//   POST   ''            {url} | {path, link?}                   -> 201 { plugin }   (added switched off)
//   PATCH  /:id          {enabled?, domains?, allowedInWork?, fingerprint?}  -> { plugin }
//                        fingerprint (the reviewed one) is required to enable. 'WORK' in domains
//                        needs allowedInWork. `domains` is the full list of switches.
//   POST   /:id/update   {} (same source) | {url} | {path}       -> { plugin, applied, unchanged }
//                        applied false and not unchanged: plugin.pending waits for approval.
//   POST   /:id/approve  {fingerprint: plugin.pending.fingerprint} -> { plugin }
//   DELETE /:id/pending                                          -> { plugin }
//   POST   /:id/rollback {}                                      -> { plugin }
//   DELETE /:id          {deletePreferences?}                    -> { ok: true }
// Errors: { error, code }. Codes: pairing_required (401), pairing_disabled (403), not_found (404),
// bad_request, invalid_package, too_large, url_refused, network_refused, domain_not_declared,
// work_not_allowed (400), duplicate_id, builtin_id, fingerprint_mismatch, broken, other_source,
// id_mismatch, linked, nothing_pending, no_previous (409), download_failed (502), registry, failed (500).
// Every change sends the event `plugins:changed` {id}.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DOMAINS, type DomainName } from '@9hub/plugin-sdk/v2';
import { hasPairedBrowser, pairingMode } from '../pairing.js';
import { PluginError } from './errors.js';
import type { PluginStore, SourceInput, StatePatch } from './store.js';

const BASE = '/api/plugins/installed';
const badRequest = () => new PluginError(400, 'bad_request', 'Invalid request');

function management(req: FastifyRequest) {
  if (pairingMode() === 'off') return { available: false as const, reason: 'pairing_disabled' as const };
  return hasPairedBrowser(req)
    ? { available: true as const }
    : { available: false as const, reason: 'pairing_required' as const };
}

async function requireManager(req: FastifyRequest, reply: FastifyReply) {
  const { reason } = management(req);
  if (reason === 'pairing_disabled') return reply.code(403).send({
    error: 'Managing plugins needs browser pairing. Enable pairing and pair this browser first.', code: reason,
  });
  if (reason) return reply.code(401).send({ error: 'Pair this browser to manage plugins.', code: reason });
}

/** A JSON object with only these keys. A plain form post from another page can never produce one. */
function fields(body: unknown, keys: string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key)))
    throw badRequest();
  return body as Record<string, unknown>;
}

const text = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value);
const optional = (value: unknown, type: 'boolean' | 'string') => value === undefined || typeof value === type;

function source(body: Record<string, unknown>): SourceInput {
  const { url, path, link } = body;
  if (text(url) && path === undefined && link === undefined) return { url };
  if (text(path) && url === undefined && optional(link, 'boolean')) return { path, link: link === true };
  throw new PluginError(400, 'bad_request', 'Enter either a release link or a folder');
}

function statePatch(body: unknown): StatePatch {
  const patch = fields(body, ['enabled', 'domains', 'allowedInWork', 'fingerprint']);
  const { enabled, domains, allowedInWork, fingerprint } = patch;
  if (!optional(enabled, 'boolean') || !optional(allowedInWork, 'boolean') || !optional(fingerprint, 'string'))
    throw badRequest();
  if (domains !== undefined && !(Array.isArray(domains) && domains.every(d => DOMAINS.includes(d as DomainName))
    && new Set(domains).size === domains.length)) throw badRequest();
  if (enabled === undefined && domains === undefined && allowedInWork === undefined) throw badRequest();
  return patch as StatePatch;
}

export function registerPluginApi(app: FastifyInstance, store: PluginStore) {
  app.register(async scope => {
    scope.setErrorHandler((error, req, reply) => {
      if (error instanceof PluginError)
        return reply.code(error.statusCode).send({ error: error.message, code: error.code, details: error.details });
      const { statusCode = 500 } = error as { statusCode?: number };
      if (statusCode < 500) return reply.code(statusCode).send({ error: (error as Error).message, code: 'bad_request' });
      req.log.error(error);
      return reply.code(500).send({ error: 'The plugin operation failed. See the hub log.', code: 'failed' });
    });
    const manage = { preHandler: requireManager, bodyLimit: 16 * 1024 };
    type Id = { Params: { id: string } };

    scope.get(BASE, async req => ({ ...await store.list(), management: management(req) }));
    scope.get<Id>(BASE + '/:id', async req => ({ plugin: await store.get(req.params.id) }));

    scope.post(BASE, manage, async (req, reply) => {
      const plugin = await store.install(source(fields(req.body, ['url', 'path', 'link'])), req.headers.host);
      return reply.code(201).send({ plugin });
    });
    scope.patch<Id>(BASE + '/:id', manage, async req =>
      ({ plugin: await store.setState(req.params.id, statePatch(req.body), req.headers.host) }));
    scope.post<Id>(BASE + '/:id/update', manage, async req => {
      const body = fields(req.body, ['url', 'path']);
      return store.update(req.params.id, Object.keys(body).length ? source(body) : undefined, req.headers.host);
    });
    scope.post<Id>(BASE + '/:id/approve', manage, async req => {
      const { fingerprint } = fields(req.body, ['fingerprint']);
      if (!text(fingerprint)) throw badRequest();
      return { plugin: await store.approve(req.params.id, fingerprint, req.headers.host) };
    });
    scope.delete<Id>(BASE + '/:id/pending', manage, async req => ({ plugin: await store.discard(req.params.id) }));
    scope.post<Id>(BASE + '/:id/rollback', manage, async req => {
      fields(req.body, []);
      return { plugin: await store.rollback(req.params.id) };
    });
    scope.delete<Id>(BASE + '/:id', manage, async req => {
      const { deletePreferences = false } = req.body === undefined ? {} : fields(req.body, ['deletePreferences']);
      if (typeof deletePreferences !== 'boolean') throw badRequest();
      await store.remove(req.params.id, deletePreferences);
      return { ok: true };
    });
  });
}
