import { requirePairedBrowser } from '../pairing.js';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { HubDatabase } from '../db.js';
import type { DomainName, McpConnection } from '../types.js';
import { isDomain } from '../vaultfs.js';
import { isMcpAllowedInDomain } from '../guard.js';
import { builtins } from './builtins.js';
import { connection, createFields, fields, InvalidConnection, newId, patchFields, preservedEntries, writeJson } from './connections.js';
import { McpSecrets } from './secrets.js';

export function registerMcpRoutes(app: FastifyInstance, dir: string, connections: McpConnection[],
    db: Pick<HubDatabase, 'removeMcpConnection' | 'revokeMcpGrants'>, secrets: McpSecrets,
    invalidate: (id: string) => void) {
  function list(domain?: DomainName) {
    const visible = connections.filter(c => !domain || isMcpAllowedInDomain(c, domain));
    return {
      connections: secrets.describe(visible),
      builtins: builtins.map(b => {
        const reason = domain && !isMcpAllowedInDomain(b, domain) ? 'Blocked in this domain' : b.unavailableReason();
        return { id: b.id, kind: b.kind, domains: b.domains, available: !reason, reason };
      }),
    };
  }

  function persist(servers: McpConnection[], skipped: unknown[]) {
    writeJson(path.join(dir, 'mcps.json'), { servers: [...servers, ...skipped] });
    connections.splice(0, connections.length, ...servers);
    return list();
  }

  app.get<{ Querystring: { domain?: string } }>('/api/mcps', async ({ query }) => {
    if (query.domain !== undefined && !isDomain(query.domain)) throw new InvalidConnection('Invalid domain');
    return list(query.domain);
  });

  app.post('/api/mcps', { onRequest: requirePairedBrowser }, async ({ body }) => {
    const data = fields(body, createFields);
    if ('workAllowed' in data && typeof data.workAllowed !== 'boolean') throw new InvalidConnection('Invalid workAllowed');
    const { skipped, reserved } = preservedEntries(dir);
    const item = connection({ ...data, id: newId(data.name, connections, reserved), enabled: true,
      workAllowed: false, createdAt: new Date().toISOString() });
    // An id may have disappeared from the file outside the API. Never inherit
    // a former connection's credentials, session approvals or pending requests.
    invalidate(item.id);
    db.removeMcpConnection(item.id);
    secrets.prune(item.id);
    return persist([...connections, item], skipped);
  });

  type ById = { Params: { id: string } };
  const missing = { error: 'MCP connection not found' };
  app.patch<ById>('/api/mcps/:id', { onRequest: requirePairedBrowser }, async ({ params, body }, reply) => {
    const current = connections.find(c => c.id === params.id);
    if (!current) return reply.code(404).send(missing);
    const patch = fields(body, patchFields);
    const next = connection({ ...current, ...patch });
    const retarget = current.command !== next.command || current.url !== next.url ||
      JSON.stringify(current.args) !== JSON.stringify(next.args);
    const { skipped } = preservedEntries(dir);
    invalidate(current.id);
    if (retarget) {
      // Consent for a previous destination must not transfer to its replacement.
      db.removeMcpConnection(current.id);
      secrets.prune(current.id);
    } else {
      if (!next.enabled) db.revokeMcpGrants(current.id);
      if ('envKeys' in patch || 'headerKeys' in patch) secrets.prune(current.id, next);
    }
    return persist(connections.map(c => c === current ? next : c), skipped);
  });

  app.put<ById>('/api/mcps/:id/secrets', {
    onRequest: requirePairedBrowser, logLevel: 'silent',
    // Even parser errors can contain fragments of the request body.
    errorHandler(error, _req, reply) {
      const status = error.statusCode ?? 500;
      return reply.code(status).send({ error: status >= 500 ? 'Cannot update MCP secrets' : 'Invalid MCP secrets' });
    },
  }, async ({ params, body }, reply) => {
    const current = connections.find(c => c.id === params.id);
    if (!current) return reply.code(404).send(missing);
    const update = secrets.update(current, body);
    const next = connection({ ...update.next });
    const { skipped } = preservedEntries(dir);
    invalidate(current.id);
    update.save();
    return persist(connections.map(c => c === current ? next : c), skipped);
  });

  app.delete<ById>('/api/mcps/:id', { onRequest: requirePairedBrowser }, async ({ params }, reply) => {
    const current = connections.find(c => c.id === params.id);
    if (!current) return reply.code(404).send(missing);
    const { skipped } = preservedEntries(dir);
    invalidate(current.id);
    db.removeMcpConnection(current.id);
    secrets.prune(current.id);
    return persist(connections.filter(c => c !== current), skipped);
  });
}
