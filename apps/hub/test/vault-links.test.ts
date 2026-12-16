/** P3: session links, the agent brief, the transcript fallback and the skill text. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { HubDatabase } from '../src/db.js';
import { buildVaultBrief } from '../src/vault/brief.js';
import { TranscriptLinker } from '../src/vault/transcriptLinks.js';
import { PROJECTS, doc, setup } from './vaultHelpers.js';

function env(t: TestContext) {
  const e = setup({ project: id => PROJECTS[id] });
  t.after(e.cleanup);
  return e;
}

test('frontmatter session_id links within the domain only, and fills project_id', (t) => {
  const e = env(t);
  e.put('PERSONAL/Notes/a.md', doc({ id: 'a', session_id: 's1' }, 'a'));
  e.put('PERSONAL/Notes/b.md', doc({ id: 'b', sessions: ['s1', 's2', 'w1', 'nope'] }, 'b'));
  e.put('WORK/Notes/c.md', doc({ id: 'c', session_id: 's1' }, 'c'));
  e.put('PERSONAL/Notes/d.md', doc({ id: 'd', project_id: 'p1' }, 'd'));
  e.vault.reconcile();
  assert.deepEqual(e.vault.sessionIds('a'), ['s1']);
  assert.deepEqual(e.vault.sessionIds('b').sort(), ['s1', 's2']);
  assert.deepEqual(e.vault.sessionIds('c'), []);
  assert.equal(e.vault.detail('a').projectId, 'p1');

  const tree = e.vault.tree('PERSONAL', 's1');
  assert.deepEqual(tree.notes.filter(n => n.inSession).map(n => n.id).sort(), ["a", "b"]);
  assert.deepEqual(tree.notes.filter(n => n.inProject).map(n => n.id).sort(), ["a", "b", "d"]);
  // Another domain's session never pulls notes into its groups.
  assert.throws(() => e.vault.tree('WORK', 's1'), { statusCode: 403 });
});

test('the brief points at the domain folder', () => {
  const brief = buildVaultBrief({ vaultDir: '/v', domain: 'WORK', sessionId: 'w1', projectId: 'pw' });
  assert.match(brief, /^<niu-vault>\nVault: \/v\/WORK\/ /);
  assert.match(brief, /domain: "WORK", project_id: "pw"/);
  assert.match(brief, /session_id: "w1"/);
  assert.doesNotMatch(brief, /PERSONAL|title, folder/);
  assert.match(brief, /aliases including the title/);
  assert.match(brief, /Only the user approves/);
  assert.match(brief, /hub files project proposals.*note id/);
});

test('a transcript Write into the vault links the session, subagents included', (t) => {
  const e = env(t);
  const home = path.join(e.tmp, 'home');
  const project = path.join(home, '.claude/projects', '/repo/one'.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(path.join(project, 'lead/subagents'), { recursive: true });
  const call = (name: string, file_path: string) =>
    `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: { file_path } }] } })}\n`;
  const target = path.join(e.vaultDir, 'PERSONAL/Proposals/agent.md');
  const linker = new TranscriptLinker(e.vault, home);
  const sessions = [{ id: 's1', cwd: '/repo/one', startedAt: 0, transcripts: [path.join(project, 'lead.jsonl')] }];

  fs.writeFileSync(path.join(project, 'lead.jsonl'), '{"type":"user"}\n');
  fs.writeFileSync(path.join(project, 'lead/subagents/agent-1.jsonl'), call('Write', target));
  linker.scan(sessions);
  assert.equal(e.rows().length, 0, 'logged before the file exists');
  e.put('PERSONAL/Proposals/agent.md', '# Agent proposal');
  linker.scan(sessions);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Proposals/agent'), ['s1']);
  assert.equal(e.vault.detail('PERSONAL/Proposals/agent').projectId, 'p1');
  assert.equal(e.vault.noteAtPath('PERSONAL/Proposals/agent.md')?.id, 'PERSONAL/Proposals/agent');
  assert.equal(e.vault.detail('PERSONAL/Proposals/agent').relPath, 'PERSONAL/Wiki/Projects/Project One/proposals/agent.md');

  // Only appended bytes are read; reads and writes outside the vault are ignored.
  e.put('PERSONAL/Notes/seen.md', 'x');
  fs.appendFileSync(
    path.join(project, 'lead.jsonl'),
    call('Read', path.join(e.vaultDir, 'PERSONAL/Notes/seen.md')) + call('Edit', '/repo/one/README.md')
  );
  linker.scan(sessions);
  e.vault.reconcile();
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/seen'), []);
});

test('unowned transcripts are told apart by the brief, else not linked', (t) => {
  const e = env(t);
  const home = path.join(e.tmp, 'home');
  const project = path.join(home, '.claude/projects', '-repo');
  fs.mkdirSync(project, { recursive: true });
  const write = (name: string, head: string, rel: string) => {
    e.put(rel, rel);
    const input = { file_path: path.join(e.vaultDir, rel) };
    fs.writeFileSync(
      path.join(project, name),
      `${JSON.stringify({ type: 'user', message: { content: head } })}\n` +
        `${JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Write', input }] } })}\n`
    );
  };
  write('named.jsonl', 'task\n<niu-vault>\nsession_id: "s2", author', 'PERSONAL/Notes/named.md');
  write('unknown.jsonl', 'hello', 'PERSONAL/Notes/unknown.md');
  const linker = new TranscriptLinker(e.vault, home);
  linker.scan([
    { id: 's1', cwd: '/repo', startedAt: 0, transcripts: [] },
    { id: 's2', cwd: '/repo', startedAt: 0, transcripts: [] },
  ]);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/named'), ['s2']);
  e.vault.reconcile();
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/unknown'), []);
});

test('two sessions in one folder: each terminal-owned transcript links to its own session only', (t) => {
  const e = env(t);
  const home = path.join(e.tmp, 'home');
  const project = path.join(home, '.claude/projects', '-repo');
  fs.mkdirSync(path.join(project, 'b/subagents'), { recursive: true });
  const write = (file: string, rel: string) => {
    e.put(rel, rel);
    const input = { file_path: path.join(e.vaultDir, rel) };
    fs.writeFileSync(file, `${JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Write', input }] } })}\n`);
    return file;
  };
  const a = write(path.join(project, 'a.jsonl'), 'PERSONAL/Notes/from-a.md');
  const b = write(path.join(project, 'b.jsonl'), 'PERSONAL/Notes/from-b.md');
  write(path.join(project, 'b/subagents/agent-1.jsonl'), 'PERSONAL/Notes/from-b-sub.md');
  const both = write(path.join(project, 'both.jsonl'), 'PERSONAL/Notes/from-both.md');
  // Not owned by any terminal and no brief: sharing the folder is not enough.
  write(path.join(project, 'stray.jsonl'), 'PERSONAL/Notes/stray.md');
  const linker = new TranscriptLinker(e.vault, home);
  linker.scan([
    { id: 's1', cwd: '/repo', startedAt: 0, transcripts: [a, both] },
    { id: 's2', cwd: '/repo', startedAt: 0, transcripts: [b, both] },
  ]);
  e.vault.reconcile();
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/from-a'), ['s1']);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/from-b'), ['s2']);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/from-b-sub'), ['s2']);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/from-both'), [], 'ambiguous');
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/stray'), []);
});

test('a transcript resumed into a session links only what is written after it started', (t) => {
  const e = env(t);
  const home = path.join(e.tmp, 'home');
  const project = path.join(home, '.claude/projects', '-repo');
  fs.mkdirSync(project, { recursive: true });
  const call = (rel: string) => {
    e.put(rel, rel);
    const input = { file_path: path.join(e.vaultDir, rel) };
    return `${JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Write', input }] } })}\n`;
  };
  const file = path.join(project, 'old.jsonl');
  fs.writeFileSync(file, call('PERSONAL/Notes/before.md'));
  const linker = new TranscriptLinker(e.vault, home);
  const sessions = [{ id: 's1', cwd: '/repo', startedAt: Date.now() + 60_000, transcripts: [file] }];
  linker.scan(sessions);
  fs.appendFileSync(file, call('PERSONAL/Notes/after.md'));
  linker.scan(sessions);
  e.vault.reconcile();
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/before'), []);
  assert.deepEqual(e.vault.sessionIds('PERSONAL/Notes/after'), ['s1']);
});

test('the seeded and the already stored skill text use the vault from the brief', (t) => {
  const e = env(t);
  const prompt = (db: HubDatabase) => db.listSkills().find((s) => s.slug === '/develop')!.prompt_template;
  assert.match(prompt(e.db), /in Proposals\/\{\{slug\}\}\.md under the vault path/);
  e.db.db
    .prepare("UPDATE skills SET prompt_template = 'note in Vault/Proposals/{{slug}}.md and wait' WHERE slug = '/develop'")
    .run();
  const reopened = new HubDatabase(path.join(e.tmp, 'state'));
  assert.equal(
    prompt(reopened),
    'note in Proposals/{{slug}}.md under the vault path given in the <niu-vault> brief and wait'
  );
  reopened.db.close();
});
