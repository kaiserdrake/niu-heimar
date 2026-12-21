import { redactSecrets } from '../guard.js';
import type { McpConnection } from '../types.js';
import { McpAccess, McpError } from './access.js';
import { RpcFailure, type McpPool } from './transport.js';

type Tool = { name: string; description?: string; inputSchema?: unknown; outputSchema?: unknown };
type Audit = { session: string; agent: string; connection: string; tool: string; ok: boolean };

export class UpstreamRpcError extends McpError {
  constructor(readonly detail: unknown) { super(422, 'MCP server rejected the request'); }
}

function capped<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value)) > 256 * 1024) throw new McpError(502, 'MCP result too large');
  return value;
}

type Redaction = { secret: string; standalone?: RegExp };

function redactions(env: Record<string, string>, headers: Record<string, string>, token: string): Redaction[] {
  const values = new Map<string, boolean>();
  for (const [name, raw] of [...Object.entries(env), ...Object.entries(headers), ['token', token]]) {
    for (const secret of [raw, raw.replace(/^Bearer\s+/i, '')]) {
      if (!secret) continue;
      const sensitive = Object.hasOwn(headers, name) || /token|key|secret|pass|auth|credential/i.test(name);
      values.set(secret, sensitive || !!values.get(secret));
    }
  }
  return [...values].sort(([a], [b]) => b.length - a.length).map(([secret, sensitive]) => {
    if (secret.length >= 8 || !sensitive) return { secret };
    const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return { secret, standalone: new RegExp('(?<![\\w])' + escaped + '(?![\\w])', 'g') };
  });
}

function scrub(value: unknown, secrets: Redaction[], keyName = false): unknown {
  if (typeof value === 'string') {
    let clean = value;
    // Common env flags (1, en, dev) must not replace substrings of tool
    // names, schemas or prose. Still redact an exact echo of a short value.
    for (const { secret, standalone } of secrets) {
      if (secret.length >= 8) clean = clean.replaceAll(secret, '[REDACTED]');
      else if (!keyName && standalone) clean = clean.replace(standalone, '[REDACTED]');
      else if (!keyName && clean === secret) return '[REDACTED]';
    }
    return redactSecrets(clean);
  }
  if (Array.isArray(value)) return value.map(item => scrub(item, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [scrub(key, secrets, true), scrub(item, secrets)]));
  return value;
}

// Independent of Fastify. Future gateway calls must pass the same agent token.
export class McpProxy {
  constructor(private access: McpAccess, private pool: McpPool, private audit: (event: Audit) => void) {}

  private async invoke(token: string, connection: McpConnection, method: string, params: object) {
    const agent = this.access.authenticate(token);
    const check = () => {
      const current = this.access.authenticate(token, agent.session_id);
      if (!this.access.allowed(current).includes(connection)) throw new McpError(403, 'MCP access denied');
    };
    let ok = false;
    try {
      check();
      const client = this.pool.get(agent.session_id, connection);
      const { env, headers } = client.credentials;
      const patterns = redactions(env, headers, token);
      let result;
      try {
        result = await client.request(method, params, check);
      } catch (error) {
        check();
        if (!(error instanceof RpcFailure)) throw error;
        const { code, message, data } = error.payload;
        throw new UpstreamRpcError(capped(scrub({ code, message, data }, patterns)));
      }
      check();
      const clean = scrub(result, patterns);
      ok = true;
      return clean;
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError(502, 'MCP connection unavailable');
    } finally {
      this.audit({ session: agent.session_id, agent: agent.herdr_id, connection: connection.id,
        tool: method, ok });
    }
  }

  async tools(token: string, connection?: string, tool?: string) {
    const agent = this.access.authenticate(token);
    if (tool !== undefined && (!connection || !tool || typeof tool !== 'string'))
      throw new McpError(400, 'Specify a connection and tool');
    const allowed = this.access.allowed(agent).filter(c => connection === undefined || c.id === connection);
    if (connection !== undefined && !allowed.length) throw new McpError(403, 'MCP access denied');
    const tools: object[] = [];
    const unavailable: string[] = [];
    for (const c of allowed) {
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 32; page++) {
          const result = await this.invoke(token, c, 'tools/list', { cursor }) as
            { tools: Tool[]; nextCursor?: string };
          if (!Array.isArray(result.tools)) throw new McpError(502, 'Invalid MCP tools');
          for (const entry of result.tools) {
            if (typeof entry?.name !== 'string') continue;
            if (tool === entry.name) return capped({ connection: c.id, tool: entry });
            if (!tool) tools.push({ connection: c.id, name: entry.name,
              description: String(entry.description ?? '').split('\n')[0].slice(0, 240) });
          }
          capped(tools);
          cursor = result.nextCursor;
          if (!cursor) break;
          if (typeof cursor !== 'string' || page === 31) throw new McpError(502, 'Invalid MCP pagination');
        }
      } catch (error) {
        if (connection || !(error instanceof McpError) || error.statusCode !== 502) throw error;
        unavailable.push(c.id);
      }
    }
    if (tool) throw new McpError(404, 'Tool not found');
    const current = this.access.allowed(this.access.authenticate(token));
    if (allowed.some(c => !current.includes(c))) throw new McpError(403, 'MCP access changed');
    return capped({ tools, unavailable });
  }

  async call(token: string, id: unknown, tool: unknown, args: unknown = {}) {
    const agent = this.access.authenticate(token);
    if (typeof id !== 'string' || typeof tool !== 'string' || !tool || tool.length > 256 ||
        !args || typeof args !== 'object' || Array.isArray(args)) throw new McpError(400, 'Invalid MCP call');
    const connection = this.access.allowed(agent).find(c => c.id === id);
    if (!connection) {
      this.audit({ session: agent.session_id, agent: agent.herdr_id, connection: '[denied]', tool: '[denied]', ok: false });
      throw new McpError(403, 'MCP access denied');
    }
    const result = await this.invoke(token, connection, 'tools/call', { name: tool, arguments: args });
    return capped({ result });
  }
}
