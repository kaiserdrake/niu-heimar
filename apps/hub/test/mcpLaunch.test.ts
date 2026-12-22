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

test('interactive recipes follow selections, pending delegation, grants and the saved Claude config', async t => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { setup, SESSIONS } = await import('./vaultHelpers.js');
  const { McpAccess } = await import('../src/mcp/access.js');
  const { McpLaunchManager } = await import('../src/mcp/launch.js');
  const { db, cleanup } = setup();
  t.after(cleanup);
  db.createSession({ id: 's1', title: 'MCP', projectId: 'p1', projectDomain: 'PERSONAL',
    worktreeEnabled: false, worktreeBranch: null, worktreePath: null });
  const connections = [{ id: 'faq', name: 'FAQ', description: 'Search', transport: 'stdio' as const,
    command: 'faq', enabled: true, workAllowed: false, createdAt: '' }];
  const access = new McpAccess(db, connections, id => SESSIONS[id], () => {});
  const manager = new McpLaunchManager(db, access, () => null, connections, 'http://localhost', 'relay', () => {});
  const ctx = { sessionId: 's1', provider: 'claude' as const, role: 'orchestrator' };
  const lead = db.upsertAgentRun({ ...ctx, id: 's1:t1', herdrId: 't1', parentAgentId: null,
    name: 'Lead', model: 'default', status: 'idle', summary: '' });
  const launch = buildMcpLaunch(ctx, manager);
  launch.bind(lead);
  assert.equal(launch.recipe, '');
  assert.equal(manager.usage(lead), '');
  assert.match(manager.brief('s1', launch.header), /^[^\n]*-H @.*agent\.header.*\/mcps\/requests[^\n]*$/);
  assert.doesNotMatch(manager.brief('s1'), /agent\.header/);
  const file = launch.args[launch.args.indexOf('--mcp-config') + 1];
  const dir = path.dirname(file);
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(config.mcpServers.niu, { type: 'stdio', command: process.execPath,
    args: ['relay', dir, 'http://localhost/api/mcp/gateway'] });
  const token = fs.readFileSync(path.join(dir, 'agent.header'), 'utf8').trim().split(' ')[1];
  const request = access.request('s1', 'faq', 'lead', 't1', 'Search');
  access.decide('s1', String(request?.id), 'confirm');
  const note = manager.notice(lead, 'faq');
  assert.match(note, /call\(\{connection,tool,arguments\}\).*\n.*agent\.header/);
  assert.ok(note.endsWith(manager.usage(lead)));
  assert.ok(!note.includes(token));

  const headless = buildMcpLaunch({ ...ctx, headless: true }, manager);
  assert.equal(headless.recipe, '');
  assert.equal(JSON.parse(fs.readFileSync(headless.args[2], 'utf8')).mcpServers.niu, undefined);
  headless.cleanup();
  const worker = { ...ctx, role: 'worker', parentHerdrId: 't1' };
  for (const provider of ['claude', 'codex', 'gemini-neon', 'opencode', 'ollama'] as const) {
    const bare = buildMcpLaunch({ ...worker, provider }, manager);
    assert.equal(bare.recipe, '');
    bare.cleanup();
    const delegated = buildMcpLaunch({ ...worker, provider, pendingMcps: ['faq'] }, manager);
    const run = db.upsertAgentRun({ ...worker, provider, id: 's1:' + provider, herdrId: provider,
      parentAgentId: lead.id, name: 'Worker', model: 'default', status: 'idle', summary: '' });
    delegated.bind(run);
    assert.equal(manager.usage(run), '');
    access.grant(token, 's1', provider, ['faq']);
    assert.equal(manager.usage(run), delegated.recipe);
    const notice = manager.notice(run, 'faq');
    if (provider === 'ollama') assert.equal(notice, '');
    else {
      assert.ok(notice.endsWith(delegated.recipe));
      if (provider === 'claude' || provider === 'codex') {
        assert.match(notice, /call\(\{connection,tool,arguments\}\)/);
        assert.doesNotMatch(notice, /agent\.header/);
      } else assert.match(notice, /\/api\/mcp\/call/);
    }
  }
  delete config.mcpServers.niu;
  fs.writeFileSync(file, JSON.stringify(config));
  assert.match(manager.notice(lead, 'faq'), /\/api\/mcp\/call/);
  assert.doesNotMatch(manager.usage(lead), /niu MCP gateway/);
  access.remove('s1', 'faq');
  assert.equal(manager.usage(lead), '');
  assert.equal(manager.notice(lead, 'faq'), '');
});
