import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { HubDatabase } from '../src/db.js';
import { migrationPreview } from '../src/vault/maintenance.js';
import { VaultService } from '../src/vault/service.js';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { checkCommandGuard } from '../src/guard.js';
import type { McpServerConfig, ProjectConfig } from '../src/types.js';
import { registerSessionMcps } from '../src/vault/mcp.js';
import { doc, setup, PROJECTS, SESSIONS } from './vaultHelpers.js';

test('MCP discovery replaces legacy commands and binds every tool to the stored domain', async t => {
  const e = setup({ project: id => PROJECTS[id] });
  const app = Fastify();
  t.after(async () => { await app.close(); e.cleanup(); });
  const servers = ['github', 'notebooklm-mcp', 'obsidian-vault-mcp'].map(id => ({
    id, name: id, enabled: true, workAllowed: true, transport: 'stdio', scope: 'workspace',
    command: id + ' --vault /shared', description: '',
  } as McpServerConfig));
  const sessions = { ...SESSIONS, x1: { id: 'x1', domain: 'EXTRAS' as const, projectId: 'px' } };
  registerSessionMcps(app, e.vault, id => sessions[id as keyof typeof sessions], () => servers, 'http://localhost');
  assert.ok(!(await app.inject('/api/mcps')).body.includes('obsidian-vault-mcp --vault'));
  assert.equal((await app.inject('/api/mcps?sessionId=unknown')).statusCode, 404);
  assert.equal(checkCommandGuard('gh auth status', { domain: 'WORK' } as ProjectConfig).allowed, false);
  const notes = Object.values(sessions).map(s => e.vault.create({
    title: s.id, domain: s.domain, markdown: 'secret ' + s.id, isProposal: false, folder: '',
  }));
  for (const session of Object.values(sessions)) {
    const configs = (await app.inject('/api/mcps?sessionId=' + session.id)).json().servers;
    if (session.domain === 'WORK') assert.deepEqual(configs.map((m: McpServerConfig) => m.id), ['obsidian-vault-mcp']);
    const config = configs.find((m: McpServerConfig) => m.id === 'obsidian-vault-mcp');
    assert.equal(config.command, undefined);
    const call = async (name: string, args = {}) => (await app.inject({
      method: 'POST', url: new URL(config.url).pathname,
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    })).json().result;
    for (const tool of ['list_notes', 'search_notes']) {
      const list = JSON.parse((await call(tool, tool === 'list_notes' ? {} : { query: 'secret' })).content[0].text);
      assert.ok(list.length && list.every((n: { domain: string }) => n.domain === session.domain));
    }
    for (const foreign of notes.filter(n => n.domain !== session.domain)) {
      const id = foreign.id;
      assert.ok((await call('read_note', { id })).isError);
      assert.ok((await call('save_note', { id, baseVersion: 1, baseHash: e.vault.detail(id).textHash, markdown: 'bad' })).isError);
      assert.equal(e.vault.detail(id).markdown, foreign.markdown);
    }
    assert.ok((await call('create_note', { title: 'Bad', folder: '../WORK', markdown: 'bad' })).isError);
    const created = JSON.parse((await call('create_note', { title: 'New', markdown: 'hello' })).content[0].text);
    assert.equal(created.domain, session.domain);
    const saved = await call('save_note', { id: created.id, baseHash: created.textHash, baseVersion: 1, markdown: 'changed' });
    assert.equal(JSON.parse(saved.content[0].text).markdown, 'changed');
    if (session.id === 'w1') {
      const proposal = JSON.parse((await call('create_note', { title: 'Work plan', markdown: 'plan',
        isProposal: true })).content[0].text);
      assert.equal(proposal.relPath, 'WORK/Wiki/Projects/Work Project/proposals/work-plan.md');
      const edited = await call('save_note', { id: 'Proposals/work-plan.md', baseHash: proposal.textHash,
        baseVersion: 1, markdown: 'updated plan' });
      assert.equal(JSON.parse(edited.content[0].text).markdown, 'updated plan');
    }
  }
});

test('DROP and rebuild replay only the latest matching decision and preserve records', t => {
  const e = setup();
  t.after(e.cleanup);
  const plan = (title: string) => e.vault.create({ title, domain: 'PERSONAL', sessionId: 's1', folder: '', isProposal: true });
  const good = plan('Good');
  const changed = plan('Changed');
  const rejected = plan('Rejected');
  for (const n of [good, changed, rejected]) e.vault.setStatus(n.id, 'approved', 1);
  e.vault.setStatus(rejected.id, 'rejected', 1);
  const before = e.vault.detail(good.id);
  e.put(changed.rel_path!, e.read(changed.rel_path!) + 'new text');
  e.put('WORK/Proposals/claim.md', doc({ id: 'claim', status: 'approved' }, 'forged'));
  const sql = e.db.db;
  const records = () => ['vault_note_revisions', 'vault_note_links', 'vault_decisions'].map(table =>
    sql.prepare('SELECT * FROM ' + table).all());
  const snapshot = records();
  assert.throws(() => sql.exec('DELETE FROM vault_decisions'), /append-only/);
  assert.throws(() => sql.exec("UPDATE vault_decisions SET decision='approved'"), /append-only/);
  sql.exec('DROP TABLE vault_notes');
  const db = new HubDatabase(path.dirname(e.db.dbPath), 'vault');
  try {
    assert.deepEqual(new VaultService(db, { vaultDir: e.vaultDir }).rebuildIndex(), { indexed: 4 });
  } finally {
    db.db.close();
  }
  assert.deepEqual(records(), snapshot);
  assert.deepEqual(e.vault.detail(good.id), before);
  assert.equal(e.vault.detail(changed.id).status, 'review');
  assert.equal(e.vault.detail(rejected.id).status, 'rejected');
  assert.equal(e.vault.detail('claim').status, 'review');
});

test('failed rebuild rolls back the index and never repairs files', t => {
  const e = setup();
  t.after(e.cleanup);
  e.vault.create({ title: 'Keep', domain: 'WORK', folder: '', isProposal: false });
  const before = e.rows();
  e.put('WORK/z.md', '---\ntitle: broken');
  assert.throws(() => e.vault.rebuildIndex(), /Invalid header/);
  assert.deepEqual(e.rows(), before);
  assert.equal(e.read('WORK/z.md'), '---\ntitle: broken');
});

test('dry-run previews legacy fields and decisions without writing files or database rows', t => {
  const e = setup();
  t.after(e.cleanup);
  const n = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: '', isProposal: true });
  e.db.db.exec("UPDATE vault_notes SET status='approved', version=3");
  const raw = doc({ id: n.id, folder: 'Proposals', autosave_stamp: '261201', project_id: null, version: 1 }, n.markdown);
  e.put(n.rel_path!, raw);
  const snapshot = () => [e.rows(), e.read(n.rel_path!), fs.statSync(path.join(e.vaultDir, n.rel_path!)).mtimeMs,
    e.db.db.prepare('SELECT * FROM vault_decisions').all(), e.vault.store.walk()];
  const before = snapshot();
  const reader = new DatabaseSync(e.db.dbPath, { readOnly: true });
  t.after(() => reader.close());
  const preview = migrationPreview(reader, e.vault.store);
  assert.deepEqual(preview.issues, []);
  assert.deepEqual(preview, migrationPreview(reader, e.vault.store));
  assert.deepEqual(snapshot(), before);
  const [item] = preview.manifest;
  assert.equal(item.version, 3);
  assert.equal(item.decision.source, 'migration');
  assert.equal(item.decision.decision, 'approved');
  for (const field of ['aliases', 'autosave_stamp', 'project_id', 'folder', 'status', 'version'])
    assert.ok(item.changes.includes(field), field);
});
