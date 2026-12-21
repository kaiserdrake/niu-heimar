import type { FastifyInstance } from 'fastify';
import { McpAccess, McpError } from './access.js';
import { McpProxy, UpstreamRpcError } from './proxy.js';
import { agentToken } from './sessionRoutes.js';

const string = { type: 'string' };
const tools = [
  { name: 'list', description: 'List allowed MCP tools. Supply connection and tool to fetch one schema.',
    inputSchema: { type: 'object', properties: { connection: string, tool: string }, additionalProperties: false } },
  { name: 'call', description: 'Run an allowed tool by connection and tool name.',
    inputSchema: { type: 'object', properties: { connection: string, tool: string, arguments: { type: 'object' } },
      required: ['connection', 'tool'], additionalProperties: false } },
];

type Packet = {
  id?: string | number;
  method: string;
  params?: { name?: string; arguments?: { connection?: string; tool?: string; arguments?: unknown } };
};

export function registerMcpGateway(app: FastifyInstance, access: Pick<McpAccess, 'authenticate'>, proxy: Pick<McpProxy, 'tools' | 'call'>) {
  app.route({
    method: ['GET', 'HEAD', 'DELETE'], url: '/api/mcp/gateway', logLevel: 'silent',
    exposeHeadRoute: false,
    handler: async (_req, reply) => reply.header('Allow', 'POST').code(405).send(),
  });
  app.post<{ Body: Packet }>('/api/mcp/gateway', { logLevel: 'silent', bodyLimit: 256 * 1024 }, async (req, reply) => {
    const token = agentToken(req);
    access.authenticate(token);
    const { id, method, params } = req.body;
    if (id === undefined) return reply.code(202).send();
    const rpc = { jsonrpc: '2.0', id };
    if (method === 'initialize') return { ...rpc, result: { protocolVersion: '2025-03-26',
      capabilities: { tools: {} }, serverInfo: { name: 'niu', version: '1' } } };
    if (method === 'ping') return { ...rpc, result: {} };
    if (method === 'tools/list') return { ...rpc, result: { tools } };
    if (method !== 'tools/call') return { ...rpc, error: { code: -32601, message: 'Unknown method' } };
    if (params?.name !== 'list' && params?.name !== 'call')
      return { ...rpc, error: { code: -32602, message: 'Unknown tool' } };
    const args = params.arguments ?? {};
    try {
      const result = params.name === 'list'
        ? await proxy.tools(token, args.connection, args.tool)
        : await proxy.call(token, args.connection, args.tool, args.arguments);
      return { ...rpc, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } };
    } catch (error) {
      const text = error instanceof UpstreamRpcError ? JSON.stringify(error.detail)
        : error instanceof McpError ? error.message : 'MCP request failed';
      return { ...rpc, result: { isError: true, content: [{ type: 'text', text }] } };
    }
  });
}
