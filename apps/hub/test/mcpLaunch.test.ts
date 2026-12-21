import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerToCliBinary, providerToHeadlessArgs, withPickedSkill } from '../src/herdr.js';
import { buildMcpLaunch } from '../src/mcp/launch.js';

test('Claude variadic MCP config ends before a task in interactive and print mode', () => {
  const mcp = { args: ['--strict-mcp-config', '--mcp-config', '/tmp/example config.json'] };
  for (const task of ['', '--do not parse this as a flag']) {
    const suffix = [...mcp.args, ...(task ? ['--', task] : [])];
    const interactive = providerToCliBinary('claude', 'default', { task, mcp });
    assert.deepEqual(interactive.slice(-suffix.length), suffix);
    const print = providerToHeadlessArgs('claude', 'default', task, false, [], undefined, undefined, mcp);
    assert.ok(print.args.includes('-p'));
    assert.deepEqual(print.args.slice(-suffix.length), suffix);
  }
  const automation = buildMcpLaunch({ provider: 'claude', automation: true });
  assert.deepEqual(automation.args, ['--strict-mcp-config']);
  assert.equal(automation.recipe, '');
});

test('gateway authenticates discovery and uses the same proxy for both tools', async t => {
  const { default: Fastify } = await import('fastify');
  const { registerMcpGateway } = await import('../src/mcp/gateway.js');
  const { McpError } = await import('../src/mcp/access.js');
  const app = Fastify();
  t.after(() => app.close());
  const calls: unknown[][] = [];
  const access = {
    authenticate(token: string) {
      if (token !== 'fixture') throw new McpError(401, 'Invalid token');
      return { session_id: 'session', herdr_id: 'agent', domain: 'PERSONAL', role: 'worker', run_id: 'run' } as const;
    },
  };
  const proxy = {
    async tools(...args: unknown[]) { calls.push(args); return { tools: [], unavailable: [] }; },
    async call(...args: unknown[]) { calls.push(args); return { result: {} }; },
  };
  registerMcpGateway(app, access, proxy);
  for (const method of ['GET', 'HEAD', 'DELETE'] as const) {
    const response = await app.inject({ method, url: '/api/mcp/gateway' });
    assert.equal(response.statusCode, 405);
    assert.equal(response.headers.allow, 'POST');
  }
  const request = (method: string, params?: object, token = 'fixture') => app.inject({
    method: 'POST', url: '/api/mcp/gateway', headers: { 'x-niu-agent-token': token },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
  assert.equal((await request('tools/list', undefined, 'bad')).statusCode, 401);
  const discovery = (await request('tools/list')).json();
  assert.deepEqual(discovery.result.tools.map((tool: { name: string }) => tool.name), ['list', 'call']);
  const args = { connection: 'faq', tool: 'search' };
  await request('tools/call', { name: 'list', arguments: args });
  await request('tools/call', { name: 'call', arguments: { ...args, arguments: { q: 'help' } } });
  assert.deepEqual(calls, [['fixture', 'faq', 'search'], ['fixture', 'faq', 'search', { q: 'help' }]]);
});

test('headless automation accepts built-in requirements and rejects user connections', () => {
  const skill = { slug: '/demo', enabled: 1, domains_json: '["PERSONAL"]', required_mcps_json: '["herdr-core"]',
    name: 'Demo', prompt_template: 'demo' } as Parameters<typeof withPickedSkill>[3][number];
  const pick = (s: typeof skill) => withPickedSkill('', s.slug, 'PERSONAL', [s],
    [{ id: 'faq', name: 'faq', description: '', transport: 'stdio', command: 'faq', enabled: true,
      workAllowed: false, createdAt: '2026-01-01T00:00:00Z' }], undefined, true);
  assert.ok(pick(skill));
  assert.equal(pick({ ...skill, required_mcps_json: '["faq"]' }), null);
});
