import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerSessionMcps } from '../src/vault/mcp.js';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { wikiEventMarker } from '../src/vault/wikiPage.js';
import { createSessionContext } from '../src/sessionContext.js';
import { buildVaultBrief } from '../src/vault/brief.js';
import { buildMemoryBootBrief } from '../src/vault/memoryBrief.js';
import type { VaultRetrievalService } from '../src/vault/retrieval.js';
import { ProjectInstructions } from '../src/projectInstructions.js';
import { WikiJobs } from '../src/vault/wikiJobs.js';
import { captureWikiSession } from '../src/vault/wikiSnapshot.js';
import type { SessionRecord } from '../src/types.js';
import { parseNote } from '../src/vault/frontmatter.js';
import { doc, SESSIONS, setup } from './vaultHelpers.js';

const pages = { index: { sections: { Overview: 'Project summary.' } } };
const response = JSON.stringify({ pages, log: { outcome: 'Recorded the outcome.' } });
const approvalResponse = JSON.stringify({ pages, adr: {
  Context: 'The project needed a design.', Decision: 'Use the approved design.', Consequences: 'Implementation is pending.',
} });
const promptData = (prompt: string) => JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
const p1 = { id: 'p1', name: 'Project', domain: 'PERSONAL', machineId: 'midgard' } as const;
const pw = { id: 'pw', name: 'Project', domain: 'WORK', machineId: 'midgard' } as const;

function env(t: TestContext, overrides: Partial<ConstructorParameters<typeof WikiJobs>[2]> = {}) {
  const e = setup();
  e.clock.now = Date.now();
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  const prompts: string[] = [];
  const opts: ConstructorParameters<typeof WikiJobs>[2] = {
    project: id => ({ p1, pw })[id as 'p1' | 'pw'],
    blocked: () => false,
    route: () => ({ provider: 'claude', model: 'sonnet', fallback: { provider: 'gemini-neon', model: 'sonnet' } }),
    run: async (_target, prompt) => {
      prompts.push(prompt);
      return promptData(prompt).event?.noteId ? approvalResponse : response;
    },
    now: () => e.clock.now,
    ...overrides,
  };
  const jobs = new WikiJobs(e.db, e.vault, opts);
  registerVaultRoutes(app, { vault: e.vault, db: e.db, sessionInfo: id => SESSIONS[id],
    wiki: { jobs, past: async () => ({ evidence: [], partial: [] }) } });
  t.after(async () => {
    await jobs.stop();
    await app.close();
    e.cleanup();
  });
  const propose = (title: string, sessionId = 's1', markdown = title) =>
    e.vault.create({ title, markdown, domain: SESSIONS[sessionId].domain, sessionId, isProposal: true, folder: '' });
  const approve = async (id: string, viaChat = false) => {
    const note = e.vault.detail(id);
    const result = await app.inject({
      method: 'POST', url: `/api/vault/notes/${encodeURIComponent(id)}/decision`,
      payload: { baseVersion: note.version, baseHash: note.textHash,
        ...(viaChat ? { sessionId: note.sessionIds[0], decision: 'approved' } : { status: 'approved' }) },
    });
    assert.equal(result.statusCode, 200, result.body);
  };
  const states = () => e.db.db.prepare('SELECT state, attempts FROM wiki_jobs ORDER BY rowid').all()
    .map(row => [row.state, row.attempts]);
  return { ...e, app, opts, jobs, propose, approve, prompts, states };
}

test('directory archive and delete never stage wiki jobs, even skipped ones', t => {
  const e = env(t);
  const session = e.db.createSession({
    id: 'sess-folder', title: 'Folder', workspaceMode: 'directory', projectDomain: 'PERSONAL',
    machineId: 'midgard', machineTarget: 'local', worktreePath: '/scratch',
  });
  for (const action of ['archive', 'delete'] as const) {
    e.jobs.stageSession(session, e.jobs.sessionEvent(session, action));
  }
  assert.deepEqual(e.states(), []);
});

function sessionRow(e: ReturnType<typeof env>, id = 's1', projectId = 'p1', projectDomain: SessionRecord['project_domain'] = 'PERSONAL') {
  return e.db.createSession({ id, title: 'Implement release', projectId, projectDomain: projectDomain ?? undefined,
    worktreeEnabled: false, worktreeBranch: null, worktreePath: null });
}

async function stage(e: ReturnType<typeof env>, session: SessionRecord, action: 'archive' | 'delete', text?: string) {
  const event = e.jobs.sessionEvent(session, action);
  const project = e.opts.project(session.project_id);
  const capture = project && project.domain === session.project_domain
    ? await captureWikiSession(session, project, event, [{
        label: 'conversation', async read(publish) {
          if (text) publish([{ source: 'Main Lead', text }]);
        },
      }])
    : undefined;
  e.jobs.stageSession(session, event, capture);
  return event;
}

test('archive copy waits for the lifecycle transition, replay is idempotent, and deletion keeps the wiki', async t => {
  const e = env(t);
  const session = sessionRow(e);
  e.jobs.start();
  const archive = await stage(e, session, 'archive', 'Implemented a fallback to maintain compatibility.');
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['captured', 0]]);
  assert.equal(e.prompts.length, 0);
  e.db.updateSessionStatus(session.id, 'archived', archive.capturedAt);
  e.vault.archiveSessionProposals(session.id);
  e.jobs.publishSession(archive);
  e.jobs.publishSession(archive);
  await e.jobs.poll();
  assert.match(e.prompts[0], /Implemented a fallback to maintain compatibility/);
  assert.match(e.vault.detail('wiki-p1/log').markdown, /Session "Implement release" \(s1\)/);
  assert.match(e.vault.detail('wiki-p1').markdown, /\[\[wiki-p1\/_index\|Memory Index\]\]/);
  assert.equal(e.vault.detail('wiki-p1').version, 1);

  e.db.updateSessionStatus(session.id, 'active');
  const again = await stage(e, e.db.getSession(session.id)!, 'archive', 'Implemented a fallback to maintain compatibility.');
  assert.notEqual(archive.capturedAt, again.capturedAt);
  e.db.updateSessionStatus(session.id, 'archived', again.capturedAt);
  e.jobs.publishSession(again);
  await e.jobs.poll();
  assert.equal(e.vault.detail('wiki-p1').version, 1);

  const deletion = await stage(e, e.db.getSession(session.id)!, 'delete');
  e.db.deleteSession(session.id);
  e.jobs.publishSession(deletion);
  await e.jobs.poll();
  assert.equal(e.prompts.length, 2);
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  assert.equal(e.vault.detail('wiki-p1').version, 1);
});

test('delete copies new activity and its wiki job survives a restart after the session was removed', async t => {
  const e = env(t);
  const session = sessionRow(e);
  const event = await stage(e, session, 'delete', 'Changed the API to preserve old clients.');
  assert.deepEqual(e.states(), [['captured', 0]]);
  e.db.deleteSession(session.id);
  e.jobs.start();
  await e.jobs.poll();
  assert.match(e.prompts[0], /Changed the API to preserve old clients/);
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  e.jobs.publishSession(event);
  await e.jobs.poll();
  assert.equal(e.vault.detail('wiki-p1').version, 1);
});

test('archive retains available context on read failure, while delete rejects the same failed copy', async t => {
  const e = env(t);
  const session = sessionRow(e);
  const sources = [
    { label: 'notes', async read(publish: (items: { source: string; text: string }[]) => void) {
      publish([{ source: 'Note', text: 'Chose this design for offline support.' }]);
    } },
    { label: 'terminal', async read() { throw new Error('Read failed'); } },
  ];
  const deletion = e.jobs.sessionEvent(session, 'delete');
  const failedDelete = await captureWikiSession(session, p1, deletion, sources);
  assert.throws(() => e.jobs.stageSession(session, deletion, failedDelete), /could not be copied/);
  assert.ok(e.db.getSession(session.id));
  assert.deepEqual(e.states(), []);

  const archive = e.jobs.sessionEvent(session, 'archive');
  const partialArchive = await captureWikiSession(session, p1, archive, sources);
  e.jobs.stageSession(session, archive, partialArchive);
  e.db.updateSessionStatus(session.id, 'archived', archive.capturedAt);
  e.jobs.publishSession(archive);
  e.jobs.start();
  await e.jobs.poll();
  assert.equal(e.jobs.list('PERSONAL')[0].partial, true);
  assert.match(e.prompts[0], /Chose this design for offline support/);
  assert.match(e.prompts[0], /Could not capture terminal/);
});

test('archive queues a partial job when the private copy cannot be written', async t => {
  const e = env(t);
  const session = sessionRow(e);
  const snapshotDir = path.join(path.dirname(e.db.dbPath), 'wiki-snapshots');
  fs.writeFileSync(snapshotDir, 'A file prevents creating the snapshot directory.');
  const event = await stage(e, session, 'archive', 'Conversation that cannot be persisted.');
  e.db.updateSessionStatus(session.id, 'archived', event.capturedAt);
  e.jobs.publishSession(event);
  e.jobs.start();
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['queued', 1]]);
  assert.ok(!e.has('PERSONAL/Wiki'));
  assert.equal(e.jobs.list('PERSONAL')[0].partial, true);
  assert.match(e.prompts[0], /The session copy could not be saved/);
  assert.doesNotMatch(e.prompts[0], /Conversation that cannot be persisted/);
  fs.unlinkSync(snapshotDir);
  e.clock.now += 60_000;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 1]]);
});

test('session skip reasons include no activity, missing project and domain mismatch', async t => {
  const e = env(t);
  e.jobs.start();
  for (const session of [
    sessionRow(e),
    sessionRow(e, 'missing', 'gone'),
    sessionRow(e, 'moved', 'p1', 'WORK'),
  ]) {
    const event = await stage(e, session, 'archive');
    e.db.updateSessionStatus(session.id, 'archived', event.capturedAt);
    e.jobs.publishSession(event);
  }
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['skipped', 0], ['skipped', 0], ['skipped', 0]]);
  assert.deepEqual(e.jobs.list('PERSONAL').map(row => row.reason), [
    'Session has no configured project', 'Session has no conversation, notes or commits',
  ]);
  assert.equal(e.jobs.list('WORK')[0].reason, 'Session belongs to a different domain than the project');
  assert.deepEqual(e.prompts, []);
});

test('job list, retry, dismiss and manual update enforce the session domain', async t => {
  let blocked = true;
  const complexities: string[] = [];
  const e = env(t, {
    blocked: () => blocked,
    route: complexity => { complexities.push(complexity); return { provider: 'claude', model: 'test' }; },
  });
  e.jobs.start();
  const personal = e.propose('Personal decision', 's1', 'PERSONAL sentinel');
  const work = e.propose('Work decision', 'w1', 'WORK sentinel');
  await e.approve(personal.id, true);
  const update = '/api/vault/wiki/projects/pw/update';
  const post = (url: string, domain: string) => e.app.inject({ method: 'POST', url, payload: { domain, sessionId: 'w1' } });
  assert.equal((await post('/api/vault/wiki/projects/p1/update', 'PERSONAL')).statusCode, 403);
  assert.equal((await post('/api/vault/wiki/projects/p1/update', 'WORK')).statusCode, 404);
  assert.equal((await post(update, 'WORK')).statusCode, 202);
  assert.equal((await post(update, 'WORK')).statusCode, 202);
  assert.equal((await e.app.inject('/api/vault/wiki/jobs?domain=PERSONAL&sessionId=w1')).statusCode, 403);
  const workList = await e.app.inject('/api/vault/wiki/jobs?domain=WORK&sessionId=w1');
  assert.equal(workList.statusCode, 200);
  assert.equal(workList.headers['cache-control'], 'no-store');
  assert.doesNotMatch(workList.body, /WORK sentinel|PERSONAL sentinel|snapshot_name/);
  const [job] = workList.json().jobs;
  assert.equal(workList.json().jobs.length, 1);
  const change = (id: string, domain: string, action: string) => e.app.inject({
    method: 'PATCH', url: `/api/vault/wiki/jobs/${id}`, payload: { domain, sessionId: 'w1', action },
  });
  assert.equal((await change(job.id, 'PERSONAL', 'dismiss')).statusCode, 403);
  assert.equal((await change(String(e.jobs.list('PERSONAL')[0].id), 'WORK', 'retry')).statusCode, 404);
  e.db.db.prepare("UPDATE wiki_jobs SET state = 'failed', attempts = 4 WHERE rowid = ?").run(job.id);
  assert.equal((await change(job.id, 'WORK', 'retry')).statusCode, 200);
  assert.equal(e.jobs.list('WORK')[0].attempts, 0);
  blocked = false;
  await e.jobs.poll();
  assert.ok(complexities.includes('high'));
  const workPrompt = e.prompts.find(prompt => prompt.includes(work.id));
  assert.match(workPrompt ?? '', /WORK sentinel/);
  assert.doesNotMatch(workPrompt ?? '', /PERSONAL sentinel/);
  assert.ok(e.has('WORK/Wiki/Projects/Project/index.md'));

  blocked = true;
  await post(update, 'WORK');
  const [newJob] = e.jobs.list('WORK');
  assert.equal((await change(String(newJob.id), 'WORK', 'dismiss')).statusCode, 200);
  assert.ok(e.jobs.list('WORK').every(item => item.id !== newJob.id));
});

test('an unavailable vault and a screen lock pause session jobs without spending a retry', async t => {
  let blocked = false;
  let available = false;
  let startRun: (() => void) | undefined;
  const started = new Promise<void>(resolve => { startRun = resolve; });
  let calls = 0;
  const e = env(t, { blocked: () => blocked, run: async (_target, _prompt, _domain, signal) => {
    if (++calls > 1) return response;
    startRun?.();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    throw new Error('Stopped by screen lock');
  } });
  const vaultAvailable = e.vault.wikiAvailable.bind(e.vault);
  e.vault.wikiAvailable = () => available && vaultAvailable();
  const session = sessionRow(e);
  const event = await stage(e, session, 'archive', 'Completed the release.');
  e.db.updateSessionStatus(session.id, 'archived', event.capturedAt);
  e.jobs.publishSession(event);
  e.jobs.start();
  await e.jobs.poll();
  assert.equal(calls, 0);
  assert.deepEqual(e.states(), [['queued', 0]]);
  available = true;
  const run = e.jobs.poll();
  await started;
  blocked = true;
  e.jobs.pause();
  await run;
  assert.deepEqual(e.states(), [['queued', 0]]);
  blocked = false;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
});

test('Notes and chat approvals update one project index and write ADRs and a replay writes nothing', async (t) => {
  const e = env(t);
  await e.approve(e.propose('Before installation').id);
  e.jobs.start();
  const notes = e.propose('Notes approval');
  const chat = e.propose('Chat approval');
  await e.approve(notes.id);
  await e.jobs.poll();
  await e.approve(chat.id, true);
  await e.jobs.poll();

  const wiki = e.vault.detail('wiki-p1');
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  assert.equal(wiki.relPath, 'PERSONAL/Wiki/Projects/Project/index.md');
  assert.deepEqual(wiki.sessionIds, []);
  assert.equal(wiki.version, 2);
  const log = e.vault.detail('wiki-p1/log');
  assert.equal(log.markdown.match(/wiki-event:/g)?.length, 2);
  assert.match(wiki.markdown, /\[\[wiki-p1\/decisions\/001-notes-approval\|/);
  assert.match(wiki.markdown, /\[\[wiki-p1\/decisions\/002-chat-approval\|/);
  const adr = e.vault.detail('wiki-p1/decisions/001-notes-approval').markdown;
  assert.match(adr, /\[\[notes-approval\|Notes approval\]\]/);
  assert.match(adr, /## Context\n\nThe project needed a design\./);
  assert.match(adr, /## Decision\n\nUse the approved design\./);
  assert.match(adr, /## Consequences\n\nImplementation is pending\./);
  assert.match(log.markdown, /Approved \[\[wiki-p1\/decisions\/001-notes-approval\|[^\]]+\]\] v1\./);
  assert.match(e.vault.detail('wiki-p1/decisions/002-chat-approval').markdown, /\[\[chat-approval\|Chat approval\]\]/);
  assert.throws(() => e.vault.renameFolder('PERSONAL', 'Wiki/Projects/Project', 'Rescoped'), /Protected folder/);
  assert.throws(() => e.vault.moveNote(wiki.id, 'Notes', 'PERSONAL'), /cannot be moved/);
  assert.throws(() => e.vault.renameFolder('PERSONAL', 'Wiki', 'Renamed'), /Protected folder/);
  assert.throws(() => e.vault.deleteFolder('PERSONAL', 'Wiki/Projects'), /Protected folder/);
  assert.ok(!e.has('EXTRAS/Wiki'));

  // Simulate a crash after the page write and before saving the successful job state.
  await e.jobs.stop();
  e.db.db.prepare("UPDATE wiki_jobs SET state = 'running' WHERE decision_seq = (SELECT MAX(decision_seq) FROM wiki_jobs)").run();
  e.jobs.start();
  await e.jobs.poll();
  await e.approve(chat.id, true);
  assert.equal(e.vault.detail('wiki-p1').version, 2);
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  assert.equal(e.prompts.length, 2);
});

test('snapshot captures the approved revision while locked, redacts it, and stays in its domain', async (t) => {
  let blocked = true;
  const e = env(t, { blocked: () => blocked });
  e.jobs.start();
  e.propose('Personal only', 's1');
  const proposal = e.propose('Work approval', 'w1', 'WORK decision as approved. TOKEN=secret-value');
  await e.approve(proposal.id, true);
  e.vault.save(proposal.id, 1, 'Edited after approval');
  const snapshotDir = path.join(path.dirname(e.db.dbPath), 'wiki-snapshots');
  const [file] = fs.readdirSync(snapshotDir);
  assert.equal(fs.statSync(snapshotDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(snapshotDir, file)).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(path.join(snapshotDir, file), 'utf8'), /WORK decision as approved\. TOKEN=\[REDACTED\]/);
  assert.equal(e.prompts.length, 0);
  blocked = false;
  await e.jobs.poll();
  assert.match(e.prompts[0], /WORK decision as approved/);
  assert.doesNotMatch(e.prompts[0], /Edited after approval|Personal only|secret-value/);
  assert.ok(e.has('WORK/Wiki/Projects/Project/index.md'));
  assert.ok(!e.has('PERSONAL/Wiki'));
  const wrongDomain = await e.app.inject({ method: 'GET', url: '/api/vault/tree?domain=PERSONAL&sessionId=w1' });
  assert.equal(wrongDomain.statusCode, 403);

  e.clock.now += 8 * 86_400_000;
  await e.jobs.poll();
  assert.deepEqual(fs.readdirSync(snapshotDir), []);
});

for (const state of ['queued', 'failed']) {
  test('retries legacy Markdown rejections on the next poll from ' + state, async t => {
    let legacy = true;
    const e = env(t, { run: async () => legacy ? 'invalid' : approvalResponse });
    e.jobs.start();
    await e.approve(e.propose('Retry Markdown').id);
    await e.jobs.poll();
    e.db.db.prepare('UPDATE wiki_jobs SET state = ?, last_error = ?, available_at = ?')
      .run(state, 'claude/sonnet (merge rejected) CuratorError: Invalid Markdown in curator response', e.clock.now + 600_000);
    legacy = false;
    await e.jobs.poll();
    assert.equal(e.states()[0][0], 'succeeded');
  });
}

test('reports the rejected Markdown rule without exposing curator text', async t => {
  const e = env(t, { run: async () => JSON.stringify({ pages, adr: { Decision: '~~~\nprivate' } }) });
  e.jobs.start();
  await e.approve(e.propose('Fence').id);
  await e.jobs.poll();
  const reason = String(e.jobs.list('PERSONAL')[0].reason);
  assert.match(reason, /merge rejected.*Unterminated code fence/);
  assert.doesNotMatch(reason, /private/);
});

test('invalid output tries the fallback and waits 1 minute, 10 minutes, then 1 hour before failing', async (t) => {
  const providers: string[] = [];
  const e = env(t, { run: async target => { providers.push(target.provider); return 'Invalid response'; } });
  e.jobs.start();
  await e.approve(e.propose('Retry').id);
  await e.jobs.poll();
  assert.deepEqual(providers, ['claude', 'gemini-neon']);
  for (const [idx, delay] of [60_000, 600_000, 3_600_000].entries()) {
    e.clock.now += delay - 1;
    await e.jobs.poll();
    assert.equal(providers.length, (idx + 1) * 2);
    e.clock.now++;
    await e.jobs.poll();
  }
  assert.deepEqual(e.states(), [['failed', 4]]);
  assert.equal(providers.length, 8);
  assert.ok(!e.has('PERSONAL/Wiki'));
});

test('refreshes after user edits and keeps manual notes on a live wiki', async (t) => {
  const e = env(t, { run: async (_target, prompt) => {
    if (editDuringRun) {
      editDuringRun = false;
      const existing = e.vault.detail('wiki-p1');
      e.vault.save(existing.id, existing.version, existing.markdown + '\n\nMy manual note.');
    }
    if (prompt.includes('Revise only the supplied page')) return JSON.stringify({ pages });
    return approvalResponse;
  } });
  let editDuringRun = false;
  e.jobs.start();
  await e.approve(e.propose('Initial').id);
  await e.jobs.poll();
  editDuringRun = true;
  await e.approve(e.propose('Conflicting edit').id);
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0], ['queued', 0]]);
  assert.ok(e.has('PERSONAL/Wiki/Projects/Project/decisions/002-conflicting-edit.md'));
  e.clock.now += 121_000;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  assert.match(e.vault.detail('wiki-p1').markdown, /My manual note\./);
});

test('a legacy paused job recreates the wiki on startup and leaves its old copy in Trash', async t => {
  let blocked = false;
  const e = env(t, { blocked: () => blocked });
  e.jobs.start();
  await e.approve(e.propose('Initial').id);
  await e.jobs.poll();

  const wiki = e.vault.detail('wiki-p1');
  const old = e.vault.save(wiki.id, wiki.version, wiki.markdown + '\n\nMy old manual note.');
  const { trashPath } = e.vault.deleteNote(old.id, 'PERSONAL', old.version, old.textHash);
  const trashBytes = e.read(trashPath);
  blocked = true;
  await e.approve(e.propose('Second decision').id);
  await e.jobs.stop();
  // Simulate the state written by the old hub on this throwaway database.
  e.db.db.prepare(`UPDATE wiki_jobs SET state = 'paused', available_at = ?,
    last_error = 'Project page is in Trash or was deleted' WHERE state = 'queued'`).run(e.clock.now + 60_000);

  blocked = false;
  e.jobs.start();
  await e.jobs.poll();

  const replacement = e.vault.wikiBase(p1).note!;
  const tree = e.vault.tree('PERSONAL');
  assert.equal(replacement.id, 'wiki-p1/PERSONAL-2');
  assert.equal(replacement.version, 1);
  assert.match(replacement.relPath, /^PERSONAL\/Wiki\/Projects\//);
  assert.equal(replacement.relPath, old.relPath);
  assert.ok(replacement.aliases.includes(old.id));
  assert.ok(replacement.aliases.includes(old.relPath.slice(0, -3)));
  assert.ok(replacement.aliases.includes(old.relPath.slice('PERSONAL/'.length, -3)));
  assert.deepEqual(tree.notes.filter(note => note.author === 'wiki-curator' && note.relPath.endsWith('/index.md'))
    .map(note => note.id), [replacement.id]);
  assert.ok(tree.deleted.some(note => note.id === old.id));
  assert.ok(!e.vault.graph('PERSONAL').notes.some(note => note.id === old.id));
  assert.equal(e.read(trashPath), trashBytes);
  assert.doesNotMatch(replacement.markdown, /My old manual note/);
  assert.match(replacement.markdown, /\[\[wiki-p1\/decisions\/002-second-decision\|/);
  assert.match(e.vault.detail('wiki-p1/log').markdown, /decisions\/001-initial/);
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  assert.equal(promptData(e.prompts.at(-1)!).pages.index.markdown, '');
  assert.throws(() => e.vault.restorePreview(old.id, 'PERSONAL'), /project wiki was replaced/);
  assert.throws(() => e.vault.restore(old.id, undefined, 'PERSONAL'), /project wiki was replaced/);
  assert.throws(() => e.vault.save(old.id, old.version, 'Unexpected resurrection'), /project wiki was replaced/);
  await e.approve(e.propose('Third decision').id);
  await e.jobs.poll();
  assert.equal(e.vault.wikiBase(p1).note?.id, replacement.id);
  assert.equal(e.vault.detail(replacement.id).version, 2);
  assert.equal(e.vault.detail('wiki-p1/log').markdown.match(/wiki-event:/g)?.length, 3);

  // LiveSync may return the exact old bytes, even with a conflict signal.
  const returned = 'PERSONAL/Wiki/Projects/Returned.md';
  e.put(returned, trashBytes);
  e.vault.reconcile();
  e.vault.reportLiveSync('PERSONAL', true, [returned]);
  assert.equal(e.vault.wikiBase(p1).note?.id, replacement.id);
  assert.ok(!e.vault.tree('PERSONAL').notes.some(note => note.id === old.id));
  assert.throws(() => e.vault.restore(old.id, undefined, 'PERSONAL'), /project wiki was replaced/);
  assert.equal(e.read(trashPath), trashBytes);
});

test('reconcile recognizes a replacement file left before its database transaction', t => {
  const e = env(t);
  e.vault.saveWiki(p1, null, '# Old');
  const old = e.vault.detail('wiki-p1');
  const { trashPath } = e.vault.deleteNote(old.id, 'PERSONAL', old.version, old.textHash);
  const trashBytes = e.read(trashPath);
  e.put(old.relPath, doc({
    id: 'wiki-p1/PERSONAL-2', title: p1.name, aliases: [old.id], author: 'wiki-curator',
    project_id: p1.id, domain: p1.domain, is_proposal: false, status: 'evergreen', version: 1,
  }, '# Replacement'));
  e.vault.reconcile();
  assert.equal(e.vault.wikiBase(p1).note?.id, 'wiki-p1/PERSONAL-2');
  assert.throws(() => e.vault.restore(old.id, undefined, 'PERSONAL'), /project wiki was replaced/);
  assert.equal(e.read(trashPath), trashBytes);
});

test('a missing domain-qualified WORK page is recreated after the vault comes back', async t => {
  let blocked = true;
  const e = env(t, { blocked: () => blocked });
  const personal = { ...pw, domain: 'PERSONAL' } as const;
  e.vault.saveWiki(personal, null, '# Keep in PERSONAL');
  e.vault.saveWiki(pw, null, '# Old WORK page');
  const missing = e.vault.wikiBase(pw).note!;
  assert.equal(missing.id, 'wiki-pw/WORK');
  fs.unlinkSync(path.join(e.vaultDir, missing.relPath));
  e.jobs.start();
  await e.approve(e.propose('New work decision', 'w1').id);
  fs.renameSync(e.vaultDir, e.vaultDir + '.offline');

  blocked = false;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['queued', 0]]);
  assert.equal(e.prompts.length, 0);
  fs.renameSync(e.vaultDir + '.offline', e.vaultDir);
  await e.jobs.poll();

  const replacement = e.vault.wikiBase(pw).note!;
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.equal(replacement.id, 'wiki-pw/WORK-2');
  assert.ok(replacement.aliases.includes(missing.id));
  assert.ok(replacement.aliases.includes('wiki-pw'));
  assert.ok(replacement.relPath.startsWith('WORK/Wiki/Projects/'));
  assert.equal(e.vault.wikiBase(personal).note?.markdown, '# Keep in PERSONAL');
  assert.ok(!e.vault.tree('WORK').notes.some(note => note.id === missing.id));
  assert.throws(() => e.vault.restore(missing.id, undefined, 'WORK'), /project wiki was replaced/);
});

test('direct file edits keep the curator baseline and preserve the raw manual section', (t) => {
  const e = env(t);
  e.vault.saveWiki(p1, null, '# Project\n\n## Overview\n\nOriginal.\n\n## Manual notes');
  const initial = e.vault.detail('wiki-p1');
  const manual = '\nMy notes with trailing whitespace.  \n\n';
  e.put(initial.relPath, e.read(initial.relPath).replace('Original.', 'My edited description.') + manual);
  e.vault.reconcile();
  const base = e.vault.wikiBase(p1);
  assert.match(base.previous, /Original\./);
  assert.match(base.note!.markdown, /My edited description\./);
  assert.throws(() => e.vault.saveWiki(p1, base.note, 'Too early.'), /changed while the curator/);
  e.clock.now += 121_000;
  const revised = base.note!.markdown.replace('My edited description.', 'My edited description. New decision.');
  e.vault.saveWiki(p1, base.note, revised);
  assert.ok(e.read(initial.relPath).endsWith('## Manual notes\n' + manual));
});

test('wiki pages follow the project within a domain and use domain-local content after a domain change', (t) => {
  const e = env(t);
  e.vault.saveWiki(p1, null, '# First');
  const first = e.vault.detail('wiki-p1');
  assert.throws(() => e.vault.moveNote(first.id, 'Notes', 'PERSONAL'), /cannot be moved/);
  fs.mkdirSync(path.join(e.vaultDir, 'PERSONAL/Notes'), { recursive: true });
  assert.ok(e.vault.store.move(first.relPath, 'PERSONAL/Notes/Project.md'));
  e.vault.reconcile();
  const renamed = { ...p1, name: 'New name' };
  e.clock.now += 121_000;
  e.vault.saveWiki(renamed, e.vault.wikiBase(renamed).note, '# New name');
  assert.equal(e.vault.detail(first.id).relPath, 'PERSONAL/Notes/Project.md');
  assert.ok(e.vault.detail(first.id).aliases.includes(p1.name));

  const moved = { ...renamed, domain: 'WORK' } as const;
  assert.equal(e.vault.wikiBase(moved).note, null);
  e.vault.saveWiki(moved, null, '# Separate Work page');
  const workFile = e.read('WORK/Wiki/Projects/New name/index.md');
  assert.equal(parseNote(workFile).meta.id, 'wiki-p1');
  assert.doesNotMatch(workFile, /# New name/);
  assert.equal(e.vault.detail(first.id).markdown, '# New name');
});

test('the vault MCP can write to Wiki user folders and read protected project pages', async (t) => {
  const e = env(t);
  const scoped = registerSessionMcps(e.app, e.vault, id => SESSIONS[id], 'http://localhost');
  e.vault.saveWiki(p1, null, '# Protected');
  const wiki = e.vault.detail('wiki-p1');
  const config = scoped('s1');
  assert.ok(config && config.transport === 'http');
  const call = async (name: string, args: object) => (await e.app.inject({
    method: 'POST', url: new URL(config.url).pathname,
    payload: { id: 1, method: 'tools/call', params: { name, arguments: args } },
  })).json().result;
  assert.equal(JSON.parse((await call('read_note', { id: wiki.id })).content[0].text).id, wiki.id);
  for (const folder of ['Wiki', 'Wiki/Projects', 'Wiki/Projects/Project']) {
    assert.ok((await call('create_note', { title: 'Denied', markdown: 'body', folder })).isError);
  }
  const result = await call('create_note', { title: 'Reference', markdown: 'body', folder: 'Wiki/References/Docker' });
  assert.equal(result.isError, undefined);
  const reference = JSON.parse(result.content[0].text);
  assert.equal(reference.relPath, 'PERSONAL/Wiki/References/Docker/reference.md');
  assert.equal(reference.isProposal, false);
  assert.equal((await call('save_note', {
    id: reference.id, baseVersion: reference.version, baseHash: reference.textHash, markdown: 'Updated reference',
  })).isError, undefined);
  assert.equal(e.vault.detail(reference.id).markdown, 'Updated reference');
  const save = { id: wiki.id, baseVersion: wiki.version, baseHash: wiki.textHash, markdown: 'Denied' };
  assert.ok((await call('save_note', save)).isError);
  assert.ok(e.vault.store.move(wiki.relPath, 'PERSONAL/Notes/Protected outgoing.md'));
  e.vault.reconcile();
  assert.ok((await call('save_note', save)).isError);
  assert.equal(e.vault.detail(wiki.id).markdown, '# Protected');
});

test('notice and logs identify both failed targets without exposing private data', async t => {
  const logs: string[] = [];
  const e = env(t, {
    log: message => logs.push(message),
    run: async (target, prompt) => {
      if (target.provider === 'claude') throw new Error('private failure ' + prompt);
      return 'private malformed output';
    },
  });
  e.jobs.start();
  await e.approve(e.propose('Confidential decision', 'w1').id);
  await e.jobs.poll();
  const reason = String(e.jobs.list('WORK')[0].reason);
  assert.match(reason, /claude\/sonnet \(update\) Error: operation failed/);
  assert.match(reason, /gemini-neon\/sonnet \(merge rejected\) CuratorError: Output is not valid JSON/);
  assert.equal(logs.length, 2);
  assert.doesNotMatch([reason, ...logs].join('\n'), /private|Confidential|approvedProposal/);
});

test('a queued version 2 approval is replayed against the migrated history', async t => {
  let blocked = true;
  const e = env(t, { blocked: () => blocked });
  e.jobs.start();
  const proposal = e.propose('Durable migration');
  await e.approve(proposal.id);
  const current = e.vault.detail(proposal.id);
  const { decided_at: decidedAt } = e.db.db.prepare('SELECT decided_at FROM vault_decisions WHERE note_id = ?').get(proposal.id)!;
  const marker = wikiEventMarker({ noteId: proposal.id, version: current.version, title: proposal.title, decidedAt: String(decidedAt) });
  e.put('PERSONAL/Wiki/Projects/Project.md', doc({
    id: 'wiki-p1', title: 'Project', author: 'wiki-curator', project_id: p1.id, domain: p1.domain,
    is_proposal: false, status: 'evergreen', version: 2,
  }, `# Project\n\n## History\n\n- Earlier outcome. ${marker}\n\n## Manual notes\n`));
  e.vault.reconcile();
  e.clock.now += 121_000;
  blocked = false;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.equal(e.prompts.length, 0);
  assert.match(e.vault.detail('wiki-p1/log').markdown, /Earlier outcome/);
  assert.ok(e.has('PERSONAL/Wiki/Projects/Project/decisions/001-durable-migration.md'));
});

test('a new approved version supersedes its ADR and purged numbers stay reserved', async t => {
  const e = env(t);
  e.jobs.start();
  const proposal = e.propose('Cache behavior', 's1', 'First proposal body.');
  await e.approve(proposal.id);
  await e.jobs.poll();
  const first = e.vault.detail('wiki-p1/decisions/001-cache-behavior');
  const approved = e.vault.detail(proposal.id);
  e.vault.save(approved.id, approved.version, 'Revised proposal body.');
  await e.approve(proposal.id);
  await e.jobs.poll();
  const second = e.vault.detail('wiki-p1/decisions/002-cache-behavior');
  assert.equal(e.vault.detail(first.id).markdown, first.markdown.replace('Status: Accepted',
    `Status: Superseded by [[${second.id}|${second.title}]]`));
  e.vault.deleteNote(second.id, 'PERSONAL', second.version, second.textHash);
  e.vault.purge(second.id, 'PERSONAL');
  await e.approve(e.propose('Another change').id);
  await e.jobs.poll();
  assert.ok(e.has('PERSONAL/Wiki/Projects/Project/decisions/003-another-change.md'));
});

const technicalSource = 'The hub writes snapshots before updating the deployment.';
const technicalPages = {
  architecture: { sections: { Components: 'The hub writes snapshots.' }, evidence: [technicalSource] },
  runbook: { sections: { Deployment: 'Save a snapshot before deploying.' }, evidence: [technicalSource] },
};
const specText = 'Clients must request a fresh snapshot before deploying.';
const specResponse = (title: string, evidence = [specText]) => ({
  title, sections: { Summary: 'Describes deployment snapshots.', Requirements: specText }, evidence,
});

for (const [kind, page] of [
  ['work', 'specs/deployment-snapshots'], ['work', 'architecture'], ['work', 'runbook'], ['work', 'log'], ['work', 'index'],
  ['approval', 'decisions/001-resume'], ['approval', 'log'], ['approval', 'index'],
] as const) {
  test(`resumes after writing ${page} during a ${kind} job`, async t => {
    let calls = 0;
    const e = env(t, { run: async () => {
      calls++;
      return kind === 'approval' ? approvalResponse : JSON.stringify({
        pages: { ...pages, ...technicalPages, 'specs/deployment-snapshots': specResponse('Deployment snapshots', [technicalSource]) },
        log: { outcome: 'Wrote deployment guidance.' },
      });
    } });
    const save = e.vault.saveWiki.bind(e.vault);
    let interrupted = false;
    e.vault.saveWiki = (...args) => {
      const note = save(...args);
      if (!interrupted && (args[3]?.page ?? 'index') === page) {
        interrupted = true;
        throw new Error('Interrupted after saving the page');
      }
      return note;
    };
    e.jobs.start();
    if (kind === 'approval') await e.approve(e.propose('Resume').id);
    else await e.jobs.queueProject('PERSONAL', p1.id, async () => ({
      evidence: [{ source: 'Session', text: technicalSource }], partial: [],
    }));
    await e.jobs.poll();
    assert.ok(interrupted);
    assert.equal(e.jobs.list('PERSONAL')[0].state, 'queued');
    const dir = path.join(path.dirname(e.db.dbPath), 'wiki-snapshots');
    const result = fs.readdirSync(dir).find(name => name.endsWith('.result.json'))!;
    assert.equal(fs.statSync(path.join(dir, result)).mode & 0o777, 0o600);
    await e.jobs.stop();
    e.db.db.prepare("UPDATE wiki_jobs SET state = 'running', attempts = 0").run();
    e.jobs.start();
    await e.jobs.poll();
    assert.deepEqual(e.states(), [['succeeded', 0]]);
    assert.equal(calls, 1);
    assert.equal(e.vault.detail('wiki-p1/log').markdown.match(/wiki-event:/g)?.length, 1);
    // The hub recompiles the memory index after each memory page save, so check its contents instead.
    const memoryIndex = e.vault.detail('wiki-p1/_index');
    for (const note of e.vault.wikiPages(p1)) {
      if (note.id === memoryIndex.id) continue;
      assert.equal(note.version, 1);
      if (note.memory_type) assert.equal(memoryIndex.markdown.split(`[[${note.id}|`).length, 2);
    }
    e.vault.rebuildProjectMemoryIndex('PERSONAL', p1.id);
    assert.equal(e.vault.detail(memoryIndex.id).version, memoryIndex.version);
  });
}

test('replans only a changed page after edit grace and saves other pages and the latest log', async t => {
  const prompts: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    prompts.push(promptData(prompt));
    if (prompts.length === 1) {
      const arch = e.vault.detail('wiki-p1/architecture');
      e.vault.save(arch.id, arch.version, arch.markdown.replace('Old component.', 'User component.') + '\n\nKeep my note.');
      const log = e.vault.detail('wiki-p1/log');
      e.vault.save(log.id, log.version, log.markdown.replace('Older entry.', 'Edited older entry.'));
      return JSON.stringify({ pages: { ...pages, ...technicalPages }, log: { outcome: 'Updated the deployment.' } });
    }
    return JSON.stringify({ pages: { architecture: { ...technicalPages.architecture,
      sections: { Components: 'User component. The hub writes snapshots.' } } } });
  } });
  const arch = e.vault.saveWiki(p1, null, '# Project architecture\n\n## Components\n\nOld component.\n\n## Manual notes', { page: 'architecture' });
  const log = e.vault.saveWiki(p1, null, '# Project log\n\nOlder entry.\n\n## Manual notes', { page: 'log' });
  e.jobs.start();
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({
    evidence: [{ source: 'Session', text: technicalSource }], partial: [],
  }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['queued', 0]]);
  assert.equal(prompts.length, 1);
  assert.match(e.vault.detail(arch.id).markdown, /User component/);
  assert.match(e.vault.detail('wiki-p1/runbook').markdown, /Save a snapshot/);
  assert.match(e.vault.detail(log.id).markdown, /Edited older entry\.[\s\S]*Updated the deployment/);
  assert.match(e.vault.detail('wiki-p1').markdown, /wiki-p1\/runbook/);

  e.clock.now += 121_000;
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.deepEqual(Object.keys(prompts[1].pages), ['architecture']);
  assert.deepEqual(prompts[1].pages.architecture.userEdits.Components, { before: 'Old component.', after: 'User component.' });
  assert.match(e.vault.detail(arch.id).markdown, /User component\. The hub writes snapshots\.[\s\S]*Keep my note/);
  assert.equal(e.vault.detail(log.id).markdown.match(/wiki-event:/g)?.length, 1);
});

test('long work verifies quotes in the original parts and drops context-only quotes', async t => {
  const branch = 'branch-only evidence cannot support deployment';
  const seen: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    const data = promptData(prompt);
    seen.push(data);
    if (prompt.startsWith('Summarize')) return JSON.stringify({
      summary: 'The hub recorded activity.', evidence: [technicalSource, branch, 'The hub recorded activity.'],
    });
    return JSON.stringify({ pages: { ...technicalPages,
      runbook: { ...technicalPages.runbook, evidence: [branch] } },
      log: { outcome: 'Recorded project activity.' } });
  } });
  e.jobs.start();
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({
    evidence: [
      { source: 'Session', text: technicalSource + '\n' + 'x'.repeat(65_000) },
      { source: 'Git branch and change summary', text: branch, contextOnly: true },
    ], partial: [],
  }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.ok(seen.length > 2);
  assert.ok(seen.every(data => data.source.length <= 40_000));
  assert.deepEqual(seen.at(-1).verifiedQuotes, [technicalSource]);
  assert.match(e.vault.detail('wiki-p1/architecture').markdown, /The hub writes snapshots\./);
  assert.equal(e.vault.wikiBase(p1, 'runbook').note, null);
  assert.match(String(e.jobs.list('PERSONAL')[0].reason), /runbook/);
});

test('bounds long approvals and sends only selected page bodies and scoped note links', async t => {
  const prompts: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    const data = promptData(prompt);
    prompts.push(data);
    if (prompt.startsWith('Summarize')) return JSON.stringify({ summary: 'Approved source summary.' });
    if (prompt.startsWith('Curate project memory')) return '{}';
    if (prompt.startsWith('Choose')) return JSON.stringify({ pages: [data.event.noteId ? 'index' : 'runbook'] });
    return data.event.noteId ? approvalResponse : JSON.stringify({
      pages: { runbook: technicalPages.runbook }, log: { outcome: 'Wrote deployment guidance.' },
    });
  } });
  e.vault.saveWiki(p1, null, '# Project architecture\n\n## Components\n\nComponent overview.\nPRIVATE_ARCH_BODY\n' + 'a'.repeat(25_000),
    { page: 'architecture' });
  e.vault.saveWiki({ ...p1, domain: 'WORK' }, null, '# WORK wiki\n\nWORK_WIKI_SENTINEL', { page: 'runbook' });
  e.vault.saveWiki(p1, null, '# Project runbook\n\n## Deployment\n\nExisting procedure.', { page: 'runbook' });
  e.vault.create({ title: 'Unrelated note', domain: 'PERSONAL', projectId: 'p2', folder: 'Notes',
    markdown: 'UNRELATED_NOTE', isProposal: false });
  e.jobs.start();
  await e.approve(e.propose('Long source', 's1', 'x'.repeat(82_000)).id);
  await e.jobs.poll();
  const approvalWrite = prompts.at(-1);
  assert.deepEqual(Object.keys(approvalWrite.pages), ['index']);
  assert.ok(prompts.length >= 5);
  assert.ok(prompts.every(data => data.source.length <= 40_000));
  assert.doesNotMatch(JSON.stringify(approvalWrite.allowedNotes), /Unrelated note/);

  prompts.length = 0;
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({
    evidence: [{ source: 'Session', text: technicalSource }], partial: [],
  }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0]]);
  // The approved proposal is part of the project's note evidence, so this source is summarized first.
  const choiceAt = prompts.findIndex(data => data.available);
  assert.ok(choiceAt > 0);
  assert.ok(prompts.slice(0, choiceAt).every(data => !data.pages && data.source.length <= 40_000));
  const [choice, write, ...memory] = prompts.slice(choiceAt);
  assert.deepEqual(Object.keys(choice.pages), ['index']);
  assert.deepEqual(Object.keys(write.pages), ['runbook']);
  assert.match(JSON.stringify(choice.catalogue), /Component overview/);
  assert.equal(memory.length, 1);
  assert.ok(memory[0].candidates);
  assert.doesNotMatch(JSON.stringify(prompts), /PRIVATE_ARCH_BODY|WORK_WIKI_SENTINEL|UNRELATED_NOTE|Use the approved design/);
});

test('a near-duplicate gets one follow-up with the matching spec and reuses its page', async t => {
  const prompts: string[] = [];
  const original = 'specs/deployment-snapshots';
  const typo = 'specs/deployemnt-snapshots';
  const e = env(t, { run: async (_target, prompt) => {
    prompts.push(prompt);
    if (prompts.length === 1) {
      return JSON.stringify({ pages: { [typo]: specResponse('Deployemnt snapshots'), ...pages },
        log: { outcome: 'Updated the snapshot requirements.' } });
    }
    return JSON.stringify({ pages: { [original]: { ...specResponse('Ignored replacement title'),
      sections: { 'API contracts': 'The deployment API accepts a snapshot ID.' } } } });
  } });
  const existing = e.vault.saveWiki(p1, null,
    '# Project · Deployment snapshots\n\n## Summary\n\nSnapshot rules. Follow-up-only body.\n\n## Manual notes\n\nKeep my notes.',
    { page: original, title: 'Project · Deployment snapshots' });
  e.jobs.start();
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({ evidence: [{ source: 'Session', text: specText }], partial: [] }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Reuse an existing spec/);
  assert.deepEqual(promptData(prompts[0]).catalogue[0].firstSentence, 'Snapshot rules.');
  assert.deepEqual(Object.keys(promptData(prompts[1]).pages), [original]);
  assert.match(promptData(prompts[1]).pages[original].markdown, /Follow-up-only body/);
  const updated = e.vault.detail(existing.id);
  assert.equal(updated.title, existing.title);
  assert.match(updated.markdown, /deployment API accepts a snapshot ID.[\s\S]*Keep my notes/);
  assert.equal(e.vault.wikiBase(p1, typo).note, null);
  assert.match(e.vault.detail('wiki-p1').markdown, /Project summary.[\s\S]*wiki-p1\/specs\/deployment-snapshots/);
});

test('a large project supplies only selected spec bodies after showing the full spec catalogue', async t => {
  const current = 'specs/deployment-snapshots';
  const added = 'specs/inbox-routing';
  const ignored = 'specs/calendar-sync';
  const prompts: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    prompts.push(promptData(prompt));
    if (prompt.startsWith('Choose')) return JSON.stringify({ pages: [current, added] });
    return JSON.stringify({ pages: {
      [current]: { sections: { Requirements: specText }, evidence: [specText] },
      [added]: specResponse('Inbox routing'),
    }, log: { outcome: 'Updated two specs.' } });
  } });
  e.vault.saveWiki(p1, null, '# Project · Deployment snapshots\n\n## Summary\n\nSnapshot rules.', { page: current });
  e.vault.saveWiki(p1, null, '# Project · Calendar sync\n\n## Summary\n\nCalendar overview.\n\n## Requirements\n\nUNSELECTED_BODY\n' +
    'x'.repeat(24_000), { page: ignored });
  e.jobs.start();
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({ evidence: [{ source: 'Session', text: specText }], partial: [] }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.match(JSON.stringify(prompt.catalogue), /Calendar overview/);
  assert.deepEqual(Object.keys(prompts[1].pages), [current, added]);
  assert.doesNotMatch(JSON.stringify(prompts), /UNSELECTED_BODY/);
  assert.ok(e.vault.wikiBase(p1, added).note);
});

for (const confirmed of [false, true]) {
  test(`only explicit confirmation creates a contained spec name (${confirmed})`, async t => {
    const page = 'specs/deployment-snapshots-export';
    const prompts: string[] = [];
    const e = env(t, { run: async (_target, prompt) => {
      prompts.push(prompt);
      const change = specResponse('Deployment snapshots export');
      return JSON.stringify(prompts.length === 1
        ? { pages: { [page]: change }, log: { outcome: 'Considered snapshot export.' } }
        : { pages: { [page]: { ...change, ...(confirmed ? { confirmSeparate: true } : {}) } } });
    } });
    e.vault.saveWiki(p1, null, '# Project · Deployment snapshots\n\n## Summary\n\nSnapshot rules.',
      { page: 'specs/deployment-snapshots' });
    e.jobs.start();
    await e.jobs.queueProject('PERSONAL', p1.id, async () => ({ evidence: [{ source: 'Session', text: specText }], partial: [] }));
    await e.jobs.poll();
    assert.deepEqual(e.states(), [['succeeded', 0]]);
    assert.equal(prompts.length, 2);
    assert.match(promptData(prompts[1]).pages['specs/deployment-snapshots'].markdown, /Snapshot rules/);
    assert.equal(Boolean(e.vault.wikiBase(p1, page).note), confirmed);
  });
}

test('a user-authored spec appears in Pages on first use and stays out of editable and other-domain data', async t => {
  const seen: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    const data = promptData(prompt);
    seen.push(data);
    if (seen.length > 1) return JSON.stringify({ pages: {} });
    return JSON.stringify({
      pages: {
        'specs/manual-endpoints': specResponse('Manual endpoints'),
        'specs/transport-interface': specResponse('Transport interface'),
      },
      log: { outcome: 'Read the existing specification.' },
    });
  } });
  const rel = 'PERSONAL/Wiki/Projects/Project/specs/manual-endpoints.md';
  const raw = doc({ id: 'manual-endpoints', title: 'Endpoint notes', domain: 'PERSONAL', project_id: 'p1',
    author: 'user', aliases: ['Transport interface'] }, '# Endpoint notes\n\n## Summary\n\nA custom endpoint inventory.');
  e.put(rel, raw);
  e.vault.reconcile();
  // Ingest fills in missing header fields; the curator must leave the file alone after that.
  const ingested = e.read(rel);
  assert.equal(parseNote(ingested).tail, parseNote(raw).tail);
  e.vault.saveWiki({ ...p1, domain: 'WORK' }, null, '# WORK_ONLY_SPEC_BODY', {
    page: 'specs/work-private-spec', title: 'WORK_ONLY_SPEC_TITLE',
  });
  e.jobs.start();
  await e.jobs.queueProject('PERSONAL', p1.id, async () => ({ evidence: [{ source: 'Session', text: specText }], partial: [] }));
  await e.jobs.poll();
  assert.deepEqual(e.states(), [['succeeded', 0]]);
  assert.equal(seen.length, 3);
  // The spec is also a project note: the memory pass reads it as a source but cannot edit it.
  assert.deepEqual(seen[2].linkedNotes.map((note: { source: string }) => note.source), ['Note manual-endpoints']);
  assert.deepEqual(seen[2].candidates, []);
  assert.equal(seen[0].catalogue[0].readOnly, true);
  assert.equal(seen[0].pages['specs/manual-endpoints'], undefined);
  assert.match(seen[1].pages['specs/manual-endpoints'].markdown, /A custom endpoint inventory/);
  assert.doesNotMatch(JSON.stringify(seen), /WORK_ONLY_SPEC|work-private-spec/);
  assert.equal(e.read(rel), ingested);
  assert.equal(e.vault.wikiBase(p1, 'specs/transport-interface').note, null);
  assert.match(e.vault.detail('wiki-p1').markdown, /\[\[manual-endpoints\|Endpoint notes\]\]/);
});

test('an approved long source supplies verified spec quotes and a trashed spec is recreated only when needed', async t => {
  const page = 'specs/snapshot-contract';
  let proposeSpec = true;
  const writes: ReturnType<typeof promptData>[] = [];
  const e = env(t, { run: async (_target, prompt) => {
    const data = promptData(prompt);
    if (prompt.startsWith('Summarize')) return JSON.stringify({ summary: 'Approved snapshot policy.', evidence: [specText] });
    writes.push(data);
    if (data.event.noteId) return JSON.stringify({
      adr: { Decision: 'Approve the snapshot contract.' },
      pages: { [page]: specResponse('Snapshot contract') },
    });
    return JSON.stringify({ pages: proposeSpec ? { [page]: specResponse('Snapshot contract') } : {},
      log: { outcome: 'Reviewed the contract.' } });
  } });
  e.jobs.start();
  await e.approve(e.propose('Snapshot policy', 's1', specText + '\n' + 'x'.repeat(70_000)).id);
  await e.jobs.poll();
  assert.deepEqual(writes[0].verifiedQuotes, [specText]);
  const original = e.vault.wikiBase(p1, page).note!;
  const meta = parseNote(e.read(original.relPath)).meta;
  assert.equal(meta.id, 'wiki-p1/specs/snapshot-contract');
  assert.equal(meta.title, 'Snapshot contract');
  assert.equal(meta.author, 'wiki-curator');
  assert.equal(meta.status, 'evergreen');
  assert.deepEqual(meta.tags, ['wiki', 'spec']);
  assert.match(original.markdown, /^# Snapshot contract[\s\S]*## Manual notes/);
  e.vault.deleteNote(original.id, p1.domain, original.version, original.textHash);
  const update = async () => {
    await e.jobs.queueProject('PERSONAL', p1.id, async () => ({ evidence: [{ source: 'Session', text: specText }], partial: [] }));
    await e.jobs.poll();
  };
  proposeSpec = false;
  await update();
  assert.equal(e.vault.wikiBase(p1, page).note, null);
  assert.doesNotMatch(e.vault.detail('wiki-p1').markdown, /\/specs\/snapshot-contract/);
  const restored = e.vault.restore(original.id, undefined, p1.domain);
  e.vault.deleteNote(restored.id, p1.domain, restored.version, restored.textHash);
  proposeSpec = true;
  await update();
  const replacement = e.vault.wikiBase(p1, page).note!;
  assert.equal(replacement.id, 'wiki-p1/PERSONAL-2/specs/snapshot-contract');
  assert.equal(replacement.relPath, original.relPath);
  assert.ok(replacement.aliases.includes(original.id));
  assert.match(e.vault.detail('wiki-p1').markdown, /wiki-p1\/PERSONAL-2\/specs\/snapshot-contract/);
  assert.throws(() => e.vault.restore(original.id, undefined, p1.domain), /wiki was replaced/);
  assert.deepEqual(e.states(), [['succeeded', 0], ['succeeded', 0], ['succeeded', 0]]);
});

test('SSH project retains vault, memory, instructions and wiki capture', async t => {
  const project = { ...pw, type: 'ssh', machineId: 'remote', host: 'server', path: '~/repo',
    vcs: 'gitlab', allowPersonalMcps: false } as const;
  const e = env(t, { project: () => project });
  const session = sessionRow(e, 'w1', 'pw', 'WORK');
  const projects = new Map([[project.id, project]]);
  const ctx = createSessionContext(projects, () => [], id => e.db.getSession(id));
  const info = ctx.vaultSessionInfo(session.id)!;
  const scope = { sessionId: info.id, projectId: info.projectId, domain: info.domain };
  assert.match(buildVaultBrief({ ...scope, vaultDir: e.vaultDir }), /WORK\/.*write notes/);
  const retrieval = {
    projectStaleness: async () => ({}),
    search: async () => ({ hits: [{ id: 'ssh-note', summary: 'Remote memory' }] }),
  } as unknown as VaultRetrievalService;
  const memory = await buildMemoryBootBrief({ ...scope, vault: e.vault, retrieval, activePaths: ['src/app.ts'] });
  assert.match(memory.text, /Remote memory/);
  const instructions = new ProjectInstructions(e.db, e.vault, { runCommand: async () => ({
    stdout: '__NIU_DEVNOTES__\0# Summary\none\n<!-- END_SUMMARY -->\n\n# Instructions\ntwo\n<!-- END_INSTRUCTIONS -->\n',
    stderr: '', exitCode: 0,
  }) });
  assert.match(await instructions.brief(session.id, projects), /SSH copy/);
  await stage(e, session, 'archive', 'Documented remote project conventions and preserved project memory.');
  assert.deepEqual(e.states(), [['captured', 0]]);
});
