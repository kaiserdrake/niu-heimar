import assert from 'node:assert/strict';
import {
  acknowledgeSave, applyServer, canCloseAfterSave, editText, freshDoc, isDirty, keepMine,
  loadDraft, restoreDraft, storedDraft,
} from '../src/lib/noteEditor';
import { fetchRevision, NoteConflictError, saveNote, type NoteDetail } from '../src/lib/vaultApi';
import { parseStoredDraft, resolveReaderDraft } from '../src/lib/liveDraft';
import { test } from 'node:test';
import { autosaveBlocked, canCompare, revisionKey, scheduleAutosave } from '../src/lib/noteAutosave';

test('compare keys distinguish the first integer and daily versions without losing zeros', () => {
  const initial = { version: 1 };
  const daily = { ...initial, autosaveStamp: '261210' };
  assert.equal(canCompare(initial), false);
  assert.equal(canCompare(daily), true);
  assert.deepEqual([initial, daily].map(revisionKey), ['1', '1.261210']);
});

test('autosave is blocked during uploads, unresolved changes and protected note states', () => {
  const note = { archived: false, conflict: false, isProposal: true, status: 'review' as const };
  const doc = { note, deleted: false, incoming: null };
  assert.equal(autosaveBlocked(doc, false), null);
  assert.ok(autosaveBlocked(doc, true));
  assert.ok(autosaveBlocked({ ...doc, deleted: true }, false));
  assert.ok(autosaveBlocked({ ...doc, incoming: {} }, false));
  for (const change of [{ archived: true }, { conflict: true }, { status: 'approved' as const }]) {
    assert.ok(autosaveBlocked({ ...doc, note: { ...note, ...change } }, false));
  }
});

test('typing cancels the previous timeout and waits for a full quiet second', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let writes = 0;
  const cancel = scheduleAutosave(() => writes++);
  t.mock.timers.tick(900);
  cancel();
  scheduleAutosave(() => writes++);
  t.mock.timers.tick(999);
  assert.equal(writes, 0);
  t.mock.timers.tick(1);
  assert.equal(writes, 1);
});

test('both save modes send the original base text, expose conflicts and preserve revision keys', async (t) => {
  const calls: Array<[string, unknown]> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.body && JSON.parse(String(init.body))]);
    return Response.json({ current: { version: 1, markdown: 'other' } }, { status: init.body ? 409 : 200 });
  });
  for (const autosave of [true, false]) {
    await assert.rejects(saveNote('a', { version: 1, markdown: 'old', textHash: 'hash' }, 'new', autosave), NoteConflictError);
    assert.deepEqual(calls.at(-1)?.[1], { baseVersion: 1, baseText: 'old', baseHash: 'hash', markdown: 'new', autosave });
  }
  await fetchRevision('a', '1.261210');
  assert.equal(calls.at(-1)?.[0], '/api/vault/notes/a/revisions/1.261210');
});

test('live drafts show the dated base and current revision', () => {
  const draft = parseStoredDraft(JSON.stringify({ base: 1, autosaveStamp: '261210', text: 'unsaved' }));
  const saved = { version: 1, autosaveStamp: '261211', markdown: 'saved', archived: false };
  assert.equal(resolveReaderDraft(saved, draft, false).chipLabel, 'DRAFT · based on v1.261210 (saved v1.261211)');
});

function snapshot(markdown: string, ms: number): NoteDetail {
  return {
    id: 'n', title: 'Test', relPath: 'Notes/n.md', folder: 'Notes', domain: 'PERSONAL',
    version: 1, autosaveStamp: '261214', updatedAt: new Date(ms).toISOString(), textHash: 'hash-' + markdown,
    markdown, status: 'evergreen', author: 'test', isProposal: false, hasSession: false, archived: false,
    conflict: false, projectId: null, tags: [], sessionIds: [],
  };
}

test('normalized save replies and echoes leave the controlled textarea unchanged without phantom drafts', () => {
  const saved = snapshot('line\nnext', 2);
  for (const raw of ['line\nnext ', 'line\nnext\n', '\r\nline\r\nnext \n\n']) {
    const submitted = editText(freshDoc(snapshot('old', 1)), raw);
    const echoed = applyServer(submitted, saved, raw);
    const acknowledged = acknowledgeSave(submitted, submitted, saved);
    for (const doc of [echoed, acknowledged, applyServer(acknowledged, saved, null)]) {
      assert.equal(doc.text, raw);
      assert.equal(isDirty(doc), false);
      assert.equal(storedDraft(doc), null);
      assert.equal(doc.incoming, null);
    }
    assert.equal(parseStoredDraft(JSON.stringify({ text: raw, base: 1, baseText: saved.markdown })), null);
    assert.equal(resolveReaderDraft(saved, { text: raw, baseVersion: 1 }, false).hasDraft, false);
  }
  assert.ok(isDirty(editText(freshDoc(saved), 'line \nnext')));
});

test('Restore and Keep mine wait for an edit, persist the hold and resume daily autosaves', async (t) => {
  const newer = snapshot('today', 2);
  const incoming = applyServer(editText(freshDoc(snapshot('old', 1)), 'mine'), newer, null);
  const requests: Record<string, unknown>[] = [];
  const saved = snapshot('edited', 3);
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ note: saved });
  });
  for (const held of [restoreDraft(freshDoc(newer), 'old'), keepMine(incoming)]) {
    assert.ok(autosaveBlocked(held, false));
    const reopened = loadDraft(newer, storedDraft(held));
    assert.ok(autosaveBlocked(reopened, false));
    assert.equal(reopened.text, held.text);
    const edited = editText(reopened, 'edited');
    assert.equal(autosaveBlocked(edited, false), null);
    const result = await saveNote('n', edited.base, edited.text, true);
    assert.equal(requests.at(-1)?.autosave, true);
    assert.equal(requests.at(-1)?.promote, undefined);
    assert.equal(loadDraft(newer, { ...storedDraft(edited)!, replacement: 'ready' }).replacement, undefined);
    assert.equal(requests.at(-1)?.baseHash, newer.textHash);
    assert.equal(acknowledgeSave(edited, edited, result).replacement, undefined);
  }
});

test('late same-integer refreshes and save responses cannot roll back clean, dirty or conflicted windows', () => {
  const initial = freshDoc(snapshot('initial', 1));
  const intermediate = snapshot('first', 2);
  const latest = snapshot('second', 3);
  const clean = applyServer(initial, latest, null);
  const dirty = editText(clean, 'draft');
  const conflicted = applyServer(editText(initial, 'draft'), latest, null);
  for (const current of [clean, dirty, conflicted]) {
    assert.equal(applyServer(current, intermediate, null), current);
  }
  assert.equal(acknowledgeSave(clean, initial, intermediate), clean);
  assert.equal(acknowledgeSave(dirty, initial, intermediate), dirty);
  assert.equal(acknowledgeSave(conflicted, initial, intermediate).incoming, latest);
  const next = { ...snapshot('manual', 0), version: 2 };
  assert.equal(applyServer(clean, next, null).text, 'manual');
});

test('save and close stays open for edits or an upload started in flight', () => {
  const submitted = editText(freshDoc(snapshot('initial', 1)), 'sent ');
  const reply = snapshot('sent', 2);
  const clean = acknowledgeSave(submitted, submitted, reply);
  assert.equal(canCloseAfterSave(clean, false), true);
  assert.equal(canCloseAfterSave(clean, true), false);
  for (const text of ['sent more', 'initial']) {
    const changed = editText(submitted, text);
    const echoed = applyServer(changed, reply, submitted.text);
    const result = acknowledgeSave(echoed, submitted, reply);
    assert.equal(result.text, text);
    assert.equal(canCloseAfterSave(result, false), false);
    assert.equal(storedDraft(result)?.text, text);
  }
});
