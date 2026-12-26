import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { extractNoteLinks } from '../src/vault/noteLinks.js';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { archiveOnDisk, doc, SESSIONS, setup } from './vaultHelpers.js';

test('extracts rendered note targets and ignores code, images and attachments', () => {
  const markdown = [
    '# [[first#Heading|Alias]]',
    '| Note | Details |',
    '| --- | --- |',
    '| [[table#Details\\|Table alias]] | `[[inline-code]]` |',
    '``a ` [[double-code]]`` and **[[bold]]** and *[[literal]]*',
    '~~~~md',
    '[[tilde code]]',
    '~~~',
    '[[still code]]',
    '~~~~',
    '```ts',
    '[[fenced-code]]',
    '```',
    '[[diagram.PNG|Attachment]] ![[old.pdf#page=2]] ![Example](picture.md)',
    '[local](../Notes/Some%20Title.md#section) [bad encoding](./broken%ZZ.md)',
    '[external](https://example.com/file.md) [external](//example.com/file.md)',
    '[[first]] [[#local heading]] [[  ]]',
    '```',
    '[[unclosed-code]]',
  ].join('\n');
  assert.deepEqual(extractNoteLinks(markdown), ['first', 'table', 'bold', 'Notes/Some Title', 'broken%ZZ']);
});

test('graph is guarded, includes archives and omits trash, unsorted WORK data and note bodies', async (t) => {
  const e = setup();
  const app = Fastify();
  t.after(async () => {
    await app.close();
    e.cleanup();
  });
  registerVaultRoutes(app, { db: e.db, vault: e.vault, sessionInfo: id => SESSIONS[id] });
  e.put('WORK/Notes/work.md', doc({ id: 'work', tags: ['shared'] }, 'Private text [[work-target]]'));
  e.put('PERSONAL/Notes/personal.md', doc({ id: 'personal', tags: ['shared'] }, '[[personal-target]]'));
  e.put('EXTRAS/Notes/extra.md', doc({ id: 'extra' }, '[[extra-target]]'));
  e.put('loose.md', doc({ id: 'loose' }, '[[loose-target]]'));
  e.vault.reconcile();
  const archive = e.vault.create({ title: 'Archive me', domain: 'WORK', folder: '', isProposal: true });
  archiveOnDisk(e, archive.id);
  const trash = e.vault.create({ title: 'Trash me', domain: 'WORK', folder: '', isProposal: false });
  e.vault.deleteNote(trash.id, 'WORK', trash.version);
  const get = (query: string) => app.inject({ url: '/api/vault/graph?' + query });

  for (const domain of ['PERSONAL', 'EXTRAS']) {
    assert.equal((await get(`domain=${domain}&sessionId=w1`)).statusCode, 403);
  }
  assert.equal((await get('domain=WORK&sessionId=unknown')).statusCode, 404);
  assert.equal((await get('domain=UNASSIGNED')).statusCode, 400);
  const work = await get('domain=WORK&sessionId=w1');
  assert.equal(work.statusCode, 200);
  assert.equal(work.headers['cache-control'], 'no-store');
  const notes = work.json().notes;
  assert.deepEqual(notes.map((note: { id: string }) => note.id).sort(), [archive.id, 'work'].sort());
  assert.deepEqual(notes.find((note: { id: string }) => note.id === 'work'), {
    id: 'work', version: e.vault.detail('work').version, tags: ['shared'], links: ['work-target'],
  });
  for (const [domain, id] of [['PERSONAL', 'personal'], ['EXTRAS', 'extra']]) {
    const response = await get(`domain=${domain}`);
    assert.deepEqual(response.json().notes.map((note: { id: string }) => note.id).sort(), ['loose', id].sort());
  }
});

test('graph cache follows saves to the same autosave revision', (t) => {
  const e = setup();
  t.after(e.cleanup);
  const note = e.vault.create({ title: 'Source', domain: 'PERSONAL', folder: '', isProposal: false });
  const autosave = (base: typeof note, body: string) =>
    e.vault.save(base.id, base.version, body, { autosave: true, baseText: base.markdown, baseHash: base.textHash });
  const first = autosave(note, '[[first]]');
  assert.deepEqual(e.vault.graph('PERSONAL').notes[0].links, ['first']);
  const latest = autosave(first, '[[second]]');
  assert.equal(latest.version, first.version);
  assert.deepEqual(e.vault.graph('PERSONAL').notes[0].links, ['second']);
});
