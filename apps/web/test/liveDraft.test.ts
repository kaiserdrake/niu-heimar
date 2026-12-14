import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  draftStorageKey,
  parseStoredDraft,
  reduceLiveDraftState,
  resolveReaderDraft,
  type LiveDraftState,
} from '../src/lib/liveDraft';

test('parseStoredDraft parses valid drafts and rejects malformed or missing entries', () => {
  assert.deepEqual(
    parseStoredDraft(JSON.stringify({ base: 4, baseText: 'old', text: 'new', title: 'Note' })),
    { text: 'new', baseVersion: 4 }
  );
  assert.equal(parseStoredDraft(null), null);
  assert.equal(parseStoredDraft('{not-json'), null);
  assert.equal(parseStoredDraft(JSON.stringify({ base: '4', text: 'new' })), null);
});

test('live draft reducer handles publish, cross-tab storage sync, and clearing on save', () => {
  let state: LiveDraftState = {};

  // Same-tab publish
  state = reduceLiveDraftState(state, {
    type: 'publish',
    id: 'note-1',
    draft: { text: 'draft body', baseVersion: 3 },
  });
  assert.deepEqual(state['note-1'], { text: 'draft body', baseVersion: 3 });

  // Identical publish is a no-op (reference equality preserved for useSyncExternalStore)
  const sameRef = reduceLiveDraftState(state, {
    type: 'publish',
    id: 'note-1',
    draft: { text: 'draft body', baseVersion: 3 },
  });
  assert.equal(sameRef, state);

  // Cross-tab storage event updates another note
  state = reduceLiveDraftState(state, {
    type: 'storage',
    key: draftStorageKey('note-2'),
    newValue: JSON.stringify({ base: 5, baseText: 'a', text: 'b', title: 'Two' }),
  });
  assert.deepEqual(state['note-2'], { text: 'b', baseVersion: 5 });

  // Unrelated storage key is ignored
  const ignored = reduceLiveDraftState(state, {
    type: 'storage',
    key: 'niu:theme',
    newValue: '"one-dark-pro"',
  });
  assert.equal(ignored, state);

  // Removing the storage key clears that draft
  state = reduceLiveDraftState(state, {
    type: 'storage',
    key: draftStorageKey('note-2'),
    newValue: null,
  });
  assert.equal(state['note-2'], null);

  // Saving clears the draft
  state = reduceLiveDraftState(state, { type: 'saved', id: 'note-1' });
  assert.equal(state['note-1'], null);
});

test('resolveReaderDraft handles current, older, and newer draft bases, Show saved toggle, save clear, and archived notes', () => {
  const saved = { version: 5, markdown: 'Saved v5', archived: false };

  // Draft based on current version
  const current = resolveReaderDraft(saved, { text: 'Edited v5', baseVersion: 5 }, false);
  assert.equal(current.hasDraft, true);
  assert.equal(current.viewingDraft, true);
  assert.equal(current.displayMarkdown, 'Edited v5');
  assert.equal(current.baseRelation, 'current');
  assert.equal(current.chipLabel, 'DRAFT');
  assert.equal(current.chipTooltip, 'Unsaved edits in this browser, based on v5');
  assert.equal(current.actionsBlockedByDraft, true);

  // Draft based on older saved version
  const older = resolveReaderDraft(saved, { text: 'Edited from v3', baseVersion: 3 }, false);
  assert.equal(older.hasDraft, true);
  assert.equal(older.baseRelation, 'older');
  assert.equal(older.chipLabel, 'DRAFT · based on v3 (saved v5)');
  assert.equal(older.chipTooltip, 'Unsaved edits in this browser, based on v3');
  assert.equal(older.actionsBlockedByDraft, true);

  // Draft based on newer version (e.g. saved in another tab before reader refreshed)
  const newer = resolveReaderDraft(saved, { text: 'Edited from v6', baseVersion: 6 }, false);
  assert.equal(newer.hasDraft, true);
  assert.equal(newer.baseRelation, 'newer');
  assert.equal(newer.chipLabel, 'DRAFT');
  assert.equal(newer.chipTooltip, 'Unsaved edits in this browser, based on v6');
  assert.equal(newer.actionsBlockedByDraft, true);

  // Toggle "Show saved" reveals saved markdown and unblocks review actions
  const showingSaved = resolveReaderDraft(saved, { text: 'Edited v5', baseVersion: 5 }, true);
  assert.equal(showingSaved.hasDraft, true);
  assert.equal(showingSaved.viewingDraft, false);
  assert.equal(showingSaved.displayMarkdown, 'Saved v5');
  assert.equal(showingSaved.actionsBlockedByDraft, false);

  // Cleared on save (null draft or text matches saved)
  const clearedNull = resolveReaderDraft(saved, null, false);
  assert.equal(clearedNull.hasDraft, false);
  assert.equal(clearedNull.viewingDraft, false);
  assert.equal(clearedNull.displayMarkdown, 'Saved v5');
  assert.equal(clearedNull.actionsBlockedByDraft, false);

  const clearedEqual = resolveReaderDraft(saved, { text: 'Saved v5', baseVersion: 5 }, false);
  assert.equal(clearedEqual.hasDraft, false);
  assert.equal(clearedEqual.viewingDraft, false);

  // Archived notes never show a draft
  const archived = resolveReaderDraft(
    { version: 5, markdown: 'Saved v5', archived: true },
    { text: 'Edited v5', baseVersion: 5 },
    false
  );
  assert.equal(archived.hasDraft, false);
  assert.equal(archived.viewingDraft, false);
  assert.equal(archived.displayMarkdown, 'Saved v5');
});
