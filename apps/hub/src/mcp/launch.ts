import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HubDatabase } from '../db.js';
import { blockedInWork, isMcpAllowedInDomain, redactSecrets } from '../guard.js';
import type { AgentRunRecord, DomainName, McpConnection, ProviderId } from '../types.js';
import type { registerSessionMcps } from '../vault/mcp.js';
import type { McpAccess } from './access.js';
import { builtins, vaultBuiltin } from './builtins.js';
import { writeJson } from './connections.js';

type Context = { provider: ProviderId; sessionId?: string; role?: string; parentHerdrId?: string; pendingMcps?: string[]; headless?: boolean; automation?: boolean };
export type McpLaunch = { args: string[]; header?: string; recipe: string; cleanup(): void; bind(run: AgentRunRecord): void };
type LaunchRow = { id: string; builtins_json: string; warnings_json: string };
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const line = (value: string) => redactSecrets(value.replace(/[\r\n]+/g, ' ').slice(0, 300));

/** The global Codex servers that WORK never allows. Codex loads them unless each is turned off by name. */
function codexBlockedServers() {
  let config: string;
  try {
    config = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8');
  } catch { return []; }
  const names = [...config.matchAll(/^[ \t]*\[?[ \t]*mcp_servers[ \t]*\.[ \t]*["']?([A-Za-z0-9_-]+)/gm)].map(m => m[1]);
  return [...new Set(names)].filter(name => blockedInWork({ id: name, name }));
}

function isolation(provider: ProviderId, domain: DomainName) {
  if (domain !== 'WORK' || provider === 'ollama') return [];
  return [provider === 'claude'
    ? 'Strict MCP mode enabled - connectors via claude.ai unverified'
    : 'MCP isolation not enforced. This CLI may load global servers, plugins or connectors.'];
}

export function buildMcpLaunch(ctx: Context, manager?: McpLaunchManager): McpLaunch {
  // Automations remain isolated and toolless. A standalone CLI has no session authority.
  if (ctx.automation || !ctx.sessionId || !manager) {
    return { args: ctx.provider === 'claude' ? ['--strict-mcp-config'] : [],
      recipe: '', cleanup() {}, bind() {} };
  }
  return manager.prepare(ctx, ctx.sessionId);
}

export class McpLaunchManager {
  private dir: string;
  constructor(private hub: HubDatabase, private access: McpAccess, private scoped: ReturnType<typeof registerSessionMcps>,
      private connections: McpConnection[], private origin: string, private relay: string,
      private warn: (reason: string) => void) {
    this.dir = path.join(path.dirname(hub.dbPath), 'mcp-launch');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    hub.onMcpCleanup = (session, run) => {
      const rows = hub.db.prepare('SELECT id FROM mcp_launches WHERE session_id=? AND (? IS NULL OR run_id=?)')
        .all(session, run ?? null, run ?? null);
      for (const row of rows) this.remove(String(row.id));
    };
  }

  // Run only once the hub owns the listening socket. A failed second
  // startup must never revoke the live hub's in-flight launches.
  cleanupUnbound() {
    // Only completed interactive launches survive the hub process.
    this.hub.db.exec('DELETE FROM mcp_launches WHERE run_id IS NULL');
    for (const row of this.hub.db.prepare('SELECT run_id FROM mcp_launches').all())
      this.hub.unverifiedMcpRuns.add(String(row.run_id));
    for (const id of fs.readdirSync(this.dir)) {
      if (/^[a-f0-9-]{36}$/.test(id) && !this.hub.db.prepare('SELECT 1 FROM mcp_launches WHERE id=?').get(id))
        this.remove(id);
    }
  }

  async reconcile(snapshot: () => Promise<{ address: string; state: string; labels?: Record<string, string> }[]>) {
    // Snapshot the launch generation first so a concurrent replacement survives.
    const launches = this.hub.db.prepare(`SELECT l.id,l.run_id,l.session_id,a.herdr_id
      FROM mcp_launches l JOIN agent_runs a ON a.id=l.run_id`).all();
    if (!launches.length) {
      this.hub.unverifiedMcpRuns.clear();
      return;
    }
    const terminals = await snapshot();
    if (terminals.some(t => !t?.address || !t.state)) throw new Error('Incomplete terminal snapshot');
    const live = new Map(terminals.filter(t => t.state === 'live').map(t => [t.address, t.labels?.session]));
    for (const launch of launches) {
      const run = String(launch.run_id);
      if (live.get(String(launch.herdr_id)) !== launch.session_id && this.row(run)?.id === launch.id)
        this.access.revoke(run, String(launch.session_id));
    }
    this.hub.unverifiedMcpRuns.clear();
  }

  private remove(id: string) {
    this.hub.db.prepare('DELETE FROM mcp_launches WHERE id=?').run(id);
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    try { fs.rmSync(path.join(this.dir, id), { recursive: true, force: true }); }
    catch { this.warn('Could not remove revoked MCP launch files'); }
  }

  parentSession(address?: string) {
    return address ? this.hub.findAgentByHerdrId(address)?.session_id : undefined;
  }

  recordWorker(sessionId: string, herdrId: string, params: { provider: ProviderId; model: string; reportTo?: string },
      launch?: McpLaunch) {
    const run = this.hub.upsertAgentRun({
      id: sessionId + ':' + herdrId, sessionId, herdrId, role: 'worker', name: 'Worker',
      parentAgentId: params.reportTo ? sessionId + ':' + params.reportTo : null,
      provider: params.provider, model: params.model, status: 'working', summary: 'Worker launched',
    });
    launch?.bind(run);
  }

  private row(runId: string) {
    return this.hub.db.prepare('SELECT id,builtins_json,warnings_json FROM mcp_launches WHERE run_id=?')
      .get(runId) as LaunchRow | undefined;
  }

  status(run: AgentRunRecord) {
    const row = this.row(run.id);
    const work = !row && this.hub.getSession(run.session_id)?.project_domain === 'WORK';
    return {
      mcpBuiltins: row ? JSON.parse(row.builtins_json) as string[] : [],
      mcpGrants: this.access.grants(run.session_id, run.herdr_id),
      mcpWarnings: row ? JSON.parse(row.warnings_json) as string[] :
        work && run.provider !== 'ollama' ? ['MCP isolation not verified for this terminal.'] : [],
    };
  }

  private header(id: string) {
    return quote(path.join(this.dir, id, 'agent.header'));
  }

  leadHeader(run: AgentRunRecord) {
    const launch = this.row(run.id);
    return launch && run.provider !== 'ollama' ? this.header(launch.id) : undefined;
  }

  // A running Claude CLI cannot pick up a new server on hub restart.
  private hasGateway(provider: ProviderId, id: string) {
    if (provider !== 'claude') return provider === 'codex';
    try {
      return Boolean(JSON.parse(fs.readFileSync(path.join(this.dir, id, 'builtins.json'), 'utf8')).mcpServers.niu);
    } catch { return false; }
  }

  private recipe(provider: ProviderId, id: string, lead: boolean) {
    if (provider === 'ollama') return '';
    const curl = 'curl -fsS -H @' + this.header(id);
    if (this.hasGateway(provider, id)) return [
      'Use the niu MCP gateway. list({}) lists allowed tools. list({connection,tool}) returns one schema. call({connection,tool,arguments}) runs a tool.',
      ...(lead ? ['For connection requests, worker grants and delegation with mcps, use ' + curl +
        ' with the hub route. Never print or share the header file.'] : []),
    ].join('\n');
    return [
      'Use only your hub MCP access. Never print or share the header file.',
      curl + ' ' + this.origin + '/api/mcp/tools',
      'For a schema append ?connection=ID&tool=NAME and quote the URL.',
      'Write {"connection":"ID","tool":"NAME","arguments":{}} to args.json, then run ' +
        curl + " -H 'Content-Type: application/json' --data @args.json " + this.origin + '/api/mcp/call',
      ...(lead ? ['Use the same header for connection requests, worker grants and delegation with mcps.'] : []),
    ].join('\n');
  }

  usage(run: AgentRunRecord, connection?: string) {
    const launch = this.row(run.id);
    if (!launch || run.role === 'orchestrator-parked') return '';
    const role = run.parent_agent_id ? 'worker' : run.role;
    const { domain } = this.access.session(run.session_id);
    const allowed = this.access.allowed({ run_id: run.id, session_id: run.session_id, herdr_id: run.herdr_id, role, domain });
    if (!allowed.some(c => connection === undefined || c.id === connection)) return '';
    return this.recipe(run.provider, launch.id, role === 'orchestrator');
  }

  brief(session: string, header?: string) {
    const { selected, domain } = this.access.session(session);
    const rows = this.connections.filter(c => selected.includes(c.id) && isMcpAllowedInDomain(c, domain));
    if (!rows.length) return header
      ? `Request a connection from the user (keep the header private) with curl -fsS -H @${header} -H 'Content-Type: application/json' -d '{"connectionId":"ID","reason":"WHY"}' ${this.origin}/api/sessions/${session}/mcps/requests`
      : 'Ask the user to select a connection in the session.';
    return [
      ...rows.map(c => 'MCP ' + c.id + ' (' + line(c.name) + ') — ' + line(c.description)),
      'Delegate only selected connections using mcps: ["connection-id"]. Workers get no connections by default.',
      'POST /api/sessions/' + session + '/mcps/requests with {connectionId,reason} to request user confirmation.',
      'POST /api/sessions/' + session + '/agents/<worker>/mcps with {mcps:[id]} to grant selected connections.',
    ].filter(Boolean).join('\n');
  }

  notice(run: AgentRunRecord, id: string, declined = false) {
    const c = this.connections.find(item => item.id === id);
    if (!c) return '';
    if (run.provider === 'ollama') return '';
    if (declined && !this.row(run.id)) return '';
    if (declined) return 'MCP request declined for ' + line(c.name) + '.';
    const usage = this.usage(run, id);
    return usage ? 'MCP available ' + id + ' (' + line(c.name) + ') — ' + line(c.description) + '\n' + usage : '';
  }

  rotate(run: AgentRunRecord) {
    const row = this.row(run.id);
    if (!row || run.provider === 'ollama') return;
    const file = path.join(this.dir, row.id, 'agent.header');
    try {
      const token = this.access.issue(run.session_id, run.herdr_id);
      fs.writeFileSync(file + '.new', 'x-niu-agent-token: ' + token + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(file + '.new', file);
    } catch {
      this.access.revoke(run.id, run.session_id);
      this.warn('Failed to install MCP agent credential. Access revoked.');
    }
  }

  prepare(ctx: Context, sessionId: string): McpLaunch {
    const { domain, selected } = this.access.session(sessionId);
    const lead = ctx.role === 'orchestrator' && !ctx.parentHerdrId;
    // Delegation validates pending grants before spawn and again after binding.
    const includeUsage = !ctx.headless && this.connections.some(c => selected.includes(c.id) &&
      (lead || ctx.pendingMcps?.includes(c.id)) && isMcpAllowedInDomain(c, domain));
    const id = randomUUID();
    const dir = path.join(this.dir, id);
    const cleanup = () => this.remove(id);
    const { provider } = ctx;
    const args: string[] = [];
    const warnings = isolation(provider, domain);
    const attached: string[] = [];
    const servers: Record<string, object> = {};
    const config = path.join(dir, 'builtins.json');
    const codexServer = (name: string, command: string, argv: string[]) => {
      args.push('-c', 'mcp_servers.' + name + '={command=' + JSON.stringify(command) +
        ',args=' + JSON.stringify(argv) + ',enabled=true}');
    };
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      this.hub.db.prepare('INSERT INTO mcp_launches(id,session_id,domain) VALUES (?,?,?)').run(id, sessionId, domain);
      for (const builtin of builtins) {
        if (!isMcpAllowedInDomain(builtin, domain)) continue;
        const reason = builtin.unavailableReason();
        if (reason) { this.warn(reason); continue; }
        if (builtin.kind === 'tool') {
          if (provider !== 'ollama') attached.push(builtin.id);
          continue;
        }
        if (provider !== 'claude' && provider !== 'codex') continue;
        const server = builtin === vaultBuiltin ? this.scoped(sessionId, id) : builtin.resolve({ domain });
        if (!server) continue;
        const { transport, ...settings } = server;
        servers[builtin.id] = { type: transport, ...settings };
        if (provider === 'codex') {
          if (server.transport === 'stdio') codexServer(builtin.id, server.command, server.args);
          else codexServer(builtin.id, process.execPath, [this.relay, dir, 'vault']);
        }
        attached.push(builtin.id);
      }
      if (!ctx.headless) {
        const argv = [this.relay, dir, this.origin + '/api/mcp/gateway'];
        if (provider === 'claude') servers.niu = { type: 'stdio', command: process.execPath, args: argv };
        if (provider === 'codex') codexServer('niu', process.execPath, argv);
      }
      if (provider === 'claude' || provider === 'codex') writeJson(config, { mcpServers: servers });
      if (provider === 'claude') args.push('--strict-mcp-config', '--mcp-config', config);
      if (provider === 'codex' && domain === 'WORK') {
        for (const name of codexBlockedServers()) args.push('-c', 'mcp_servers.' + name + '.enabled=false');
      }
      this.hub.db.prepare('UPDATE mcp_launches SET builtins_json=?,warnings_json=? WHERE id=?')
        .run(JSON.stringify(attached), JSON.stringify(warnings), id);
      // If hc returns but recording the run fails, do not leave an unbound
      // credential active indefinitely. Headless launches clean up on exit.
      const expiry = ctx.headless ? undefined : setTimeout(cleanup, 60_000).unref();
      return {
        args,
        cleanup: () => { clearTimeout(expiry); cleanup(); },
        header: lead && !ctx.headless && provider !== 'ollama' ? this.header(id) : undefined,
        recipe: includeUsage ? this.recipe(provider, id, lead) : '',
        bind: run => {
          if (run.session_id !== sessionId || run.provider !== provider) { cleanup(); return; }
          const old = this.row(run.id);
          if (old && old.id !== id) this.remove(old.id);
          if (this.hub.db.prepare('UPDATE mcp_launches SET run_id=? WHERE id=?').run(run.id, id).changes) {
            clearTimeout(expiry);
            this.hub.unverifiedMcpRuns.delete(run.id);
            this.rotate(run);
          }
        },
      };
    } catch (error) {
      cleanup();
      throw error;
    }
  }
}
