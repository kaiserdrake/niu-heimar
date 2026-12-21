import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePairedBrowser } from '../pairing.js';
import { McpAccess, McpError } from './access.js';
import { fields } from './connections.js';
import { UpstreamRpcError, type McpProxy } from './proxy.js';

export function agentToken(req: FastifyRequest) {
  const token = req.headers['x-niu-agent-token'] ?? req.headers['x-agent-token'] ?? req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  return typeof token === 'string' ? token : '';
}

export function registerSessionMcpRoutes(app: FastifyInstance, access: McpAccess, proxy: McpProxy,
    changed: (sessionId: string) => void,
    agents: (sessionId: string) => unknown[] = () => [],
    notify: (sessionId: string, worker: string | undefined, id: string, declined?: boolean) => void = () => {}) {
  const path = '/api/sessions/:id/mcps';
  function errorHandler(error: Error, _req: FastifyRequest, reply: FastifyReply) {
    if (error instanceof UpstreamRpcError) return reply.code(error.statusCode).send({ error: error.detail });
    return reply.send(error);
  }
  type Session = { Params: { id: string } };
  app.get<{ Querystring: { connection?: string; tool?: string } }>('/api/mcp/tools',
    { logLevel: 'silent', errorHandler }, req => proxy.tools(agentToken(req), req.query.connection, req.query.tool));
  app.post('/api/mcp/call', { logLevel: 'silent', errorHandler, bodyLimit: 256 * 1024 }, async req => {
    const body = fields(req.body, ['connection', 'tool', 'arguments']);
    return proxy.call(agentToken(req), body.connection, body.tool, body.arguments);
  });

  app.get<Session>(path, async req => ({ ...access.state(req.params.id), agents: agents(req.params.id) }));
  app.post<Session>(path + '/requests', async (req, reply) => {
    const { id } = req.params;
    const body = fields(req.body, ['connectionId', 'source', 'reason', 'skill']);
    const token = agentToken(req);
    let source: 'user' | 'skill' | 'lead';
    let by: string;
    if (token) {
      source = 'lead';
      by = access.authenticate(token, id, true).herdr_id;
    } else {
      await requirePairedBrowser(req, reply);
      if (reply.sent) return reply;
      if (body.source === 'skill' && typeof body.skill === 'string' && body.skill.length <= 128) {
        source = 'skill';
        by = body.skill;
      } else if (body.source === undefined || body.source === 'user') {
        source = 'user';
        by = 'user';
      } else throw new McpError(400, 'Invalid request source');
    }
    const request = access.request(id, body.connectionId, source, by, body.reason ?? '');
    changed(id);
    return { request };
  });
  app.post<{ Params: { id: string; rid: string } }>(path + '/requests/:rid',
    { onRequest: requirePairedBrowser }, async req => {
      const body = fields(req.body, ['decision']);
      const pending = access.state(req.params.id).pending.find(r => r.id === req.params.rid);
      const state = access.decide(req.params.id, req.params.rid, body.decision);
      changed(req.params.id);
      if (pending && (body.decision === 'confirm' || pending.source === 'lead'))
        notify(req.params.id, undefined, String(pending.connection_id), body.decision === 'decline');
      return state;
    });
  app.delete<{ Params: { id: string; connectionId: string } }>(path + '/:connectionId',
    { onRequest: requirePairedBrowser }, async req => {
      const state = access.remove(req.params.id, req.params.connectionId);
      changed(req.params.id);
      return state;
    });
  app.post<{ Params: { id: string; herdrId: string } }>('/api/sessions/:id/agents/:herdrId/mcps', async req => {
    const { id, herdrId } = req.params;
    const { mcps } = fields(req.body, ['mcps']);
    const previous = access.grants(id, herdrId);
    const grants = access.grant(agentToken(req), id, herdrId, mcps);
    changed(id);
    for (const connection of grants) if (!previous.includes(connection)) notify(id, herdrId, connection);
    return { grants };
  });
}
