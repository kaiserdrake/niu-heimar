import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { HubDatabase } from '../db.js';
import { isMcpAllowedInDomain, redactSecrets } from '../guard.js';
import type { DomainName, McpConnection } from '../types.js';

export class McpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

type Session = { domain: DomainName; archived?: boolean };
type Identity = { session_id: string; herdr_id: string; run_id: string; domain: DomainName; role: string };
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export class McpAccess {
  constructor(private hub: HubDatabase, private connections: McpConnection[],
      private lookup: (id: string) => Session | undefined,
      private stop: (session: string, connection: string) => void) {}

  private get sql() { return this.hub.db; }

  session(id: string) {
    const info = this.lookup(id);
    const row = this.hub.getSession(id);
    if (!info || info.archived || !row || row.status !== 'active' ||
        (row.project_domain && row.project_domain !== info.domain)) throw new McpError(404, 'No active MCP session');
    const selected: string[] = JSON.parse(row.mcp_connections_json ?? '[]');
    return { selected, domain: info.domain };
  }

  private agent(session: string, herdrId: string) {
    const run = this.hub.listSessionAgents(session).nodes.find(n => n.herdr_id === herdrId);
    if (!run) throw new McpError(404, 'Agent not found');
    return run;
  }

  // Called by the launch adapter once the run exists. No API exposes raw tokens.
  issue(session: string, herdrId: string) {
    const { domain } = this.session(session);
    const run = this.agent(session, herdrId);
    const token = randomBytes(32).toString('base64url');
    this.sql.prepare(`INSERT OR REPLACE INTO agent_tokens(token_hash,run_id,herdr_id,session_id,domain)
      VALUES (?,?,?,?,?)`).run(digest(token), run.id, herdrId, session, domain);
    return token;
  }

  revoke(runId: string, session: string) {
    this.hub.onMcpCleanup?.(session, runId);
    this.sql.prepare('DELETE FROM agent_tokens WHERE run_id=?').run(runId);
    this.sql.prepare('DELETE FROM agent_mcp_grants WHERE run_id=?').run(runId);
    this.hub.stopUnusedMcpPool(session);
  }

  authenticate(token: string, session?: string, leadOnly = false) {
    const agent = token && this.sql.prepare(`SELECT t.run_id,t.herdr_id,t.session_id,t.domain,
      CASE WHEN a.parent_agent_id IS NULL THEN a.role ELSE 'worker' END AS role
      FROM agent_tokens t JOIN agent_runs a
      ON t.run_id=a.id AND t.session_id=a.session_id AND t.herdr_id=a.herdr_id
      WHERE token_hash=? AND a.role <> 'orchestrator-parked'`).get(digest(token)) as Identity | undefined;
    if (!agent || this.hub.unverifiedMcpRuns.has(agent.run_id)) throw new McpError(401, 'Invalid MCP agent token');
    if ((session !== undefined && agent.session_id !== session) ||
        this.session(agent.session_id).domain !== agent.domain || (leadOnly && agent.role !== 'orchestrator'))
      throw new McpError(403, 'MCP access denied');
    return agent;
  }

  validate(ids: unknown, domain: DomainName, selected?: string[]) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || (selected && !selected.includes(id)) ||
        !this.connections.some(c => c.id === id && isMcpAllowedInDomain(c, domain))))
      throw new McpError(400, 'Unknown, disabled, unselected or domain-blocked connection');
    return [...new Set<string>(ids)];
  }

  grants(session: string, herdrId: string) {
    return this.sql.prepare('SELECT connection_id FROM agent_mcp_grants WHERE session_id=? AND herdr_id=?')
      .all(session, herdrId).map(row => String(row.connection_id));
  }

  allowed(agent: Identity) {
    const { selected, domain } = this.session(agent.session_id);
    const granted = agent.role === 'orchestrator' ? selected : this.grants(agent.session_id, agent.herdr_id);
    return this.connections.filter(c => agent.domain === domain && selected.includes(c.id) &&
      granted.includes(c.id) && isMcpAllowedInDomain(c, domain));
  }

  checkGrant(token: string, session: string, ids: unknown) {
    const lead = this.authenticate(token, session, true);
    return { lead, ids: this.validate(ids, lead.domain, this.session(session).selected) };
  }

  grant(token: string, session: string, worker: string, ids: unknown) {
    const checked = this.checkGrant(token, session, ids);
    return this.saveGrants(session, worker, checked.ids.map(id => ({ id, by: checked.lead.herdr_id })));
  }

  private saveGrants(session: string, worker: string, grants: { id: string; by: string }[]) {
    const target = this.agent(session, worker);
    if (target.role === 'orchestrator') throw new McpError(400, 'Only workers need grants');
    const insert = this.sql.prepare(`INSERT OR IGNORE INTO agent_mcp_grants
      (run_id,herdr_id,session_id,connection_id,granted_by) VALUES (?,?,?,?,?)`);
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      for (const { id, by } of grants) insert.run(target.id, worker, session, id, by);
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
    return this.grants(session, worker);
  }

  // Capture before terminal removal cascades through agent_runs. Re-check
  // selection, domain and connection identity after the asynchronous restart.
  captureRestartGrants(session: string, worker: string) {
    const grants = this.sql.prepare(`SELECT connection_id, granted_by FROM agent_mcp_grants
      WHERE session_id=? AND herdr_id=?`).all(session, worker).map(row => ({
        config: this.connections.find(c => c.id === row.connection_id), by: String(row.granted_by),
      }));
    return (replacement: string) => {
      if (!grants.length) return;
      const { domain, selected } = this.session(session);
      const valid = grants.flatMap(({ config, by }) => config && this.connections.includes(config)
        && selected.includes(config.id) && isMcpAllowedInDomain(config, domain)
        ? [{ id: config.id, by }] : []);
      if (valid.length) this.saveGrants(session, replacement, valid);
    };
  }

  state(session: string) {
    const { selected } = this.session(session);
    const pending = this.sql.prepare("SELECT * FROM session_mcp_requests WHERE session_id=? AND status='pending' ORDER BY created_at")
      .all(session);
    return { selected, pending };
  }

  request(session: string, id: unknown, source: 'lead' | 'user' | 'skill', by: string, reason: unknown) {
    const { selected, domain } = this.session(session);
    const [connection] = this.validate([id], domain);
    if (selected.includes(connection)) throw new McpError(409, 'Connection already selected');
    if (typeof reason !== 'string' || reason.length > 1000) throw new McpError(400, 'Invalid request reason');
    this.sql.prepare(`INSERT OR IGNORE INTO session_mcp_requests
      (id,session_id,connection_id,source,requested_by,reason) VALUES (?,?,?,?,?,?)`)
      .run(randomUUID(), session, connection, source, by, redactSecrets(reason));
    return this.state(session).pending.find(row => row.connection_id === connection);
  }

  private select(session: string, ids: string[]) {
    this.sql.prepare('UPDATE sessions SET mcp_connections_json=? WHERE id=?').run(JSON.stringify(ids), session);
  }

  decide(session: string, rid: string, decision: unknown) {
    if (decision !== 'confirm' && decision !== 'decline') throw new McpError(400, 'Invalid decision');
    const { selected, domain } = this.session(session);
    const row = this.state(session).pending.find(r => r.id === rid);
    if (!row) throw new McpError(404, 'No pending request');
    const confirm = decision === 'confirm';
    const id = String(row.connection_id);
    if (confirm) this.validate([id], domain);
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      const updated = this.sql.prepare(`UPDATE session_mcp_requests SET status=?, decided_at=datetime('now')
        WHERE id=? AND session_id=? AND status='pending'`).run(confirm ? 'confirmed' : 'declined', rid, session);
      if (!updated.changes) throw new McpError(409, 'Request already decided');
      if (confirm && !selected.includes(id)) this.select(session, [...selected, id]);
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
    return this.state(session);
  }

  remove(session: string, id: string) {
    const { selected } = this.session(session);
    if (!selected.includes(id)) throw new McpError(404, 'Connection not selected');
    this.select(session, selected.filter(c => c !== id));
    this.sql.prepare('DELETE FROM agent_mcp_grants WHERE session_id=? AND connection_id=?').run(session, id);
    this.stop(session, id);
    return this.state(session);
  }
}
