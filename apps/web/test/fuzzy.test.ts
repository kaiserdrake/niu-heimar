import assert from 'node:assert/strict';
import test from 'node:test';
import { excludedNote, fuzzyMatchTerm, parseNoteQuery, rankNotes, type NoteSearchCandidate } from '../src/lib/fuzzy';

const makeNote = (
  id: string,
  title: string,
  relPath = `PERSONAL/Notes/${id}.md`,
  opts: Partial<NoteSearchCandidate> = {}
): NoteSearchCandidate => ({
  id,
  title,
  relPath,
  folder: relPath.split('/')[1] || 'Notes',
  updatedAt: opts.updatedAt ?? '2026-01-01T00:00:00.000Z',
  archived: opts.archived ?? false,
});

test('word start beats middle of word', () => {
  const start = fuzzyMatchTerm('foo bar', 'bar');
  const middle = fuzzyMatchTerm('foobar', 'bar');
  assert.ok(start && middle);
  assert.ok(start.score > middle.score, `expected ${start.score} > ${middle.score}`);
  assert.deepEqual(start.positions, [4, 5, 6]);
  assert.deepEqual(middle.positions, [3, 4, 5]);
});

test('camelCase boundary beats middle of word', () => {
  const camel = fuzzyMatchTerm('fooBar', 'bar');
  const middle = fuzzyMatchTerm('foobar', 'bar');
  assert.ok(camel && middle);
  assert.ok(camel.score > middle.score, `expected ${camel.score} > ${middle.score}`);
});

test('consecutive match beats gapped match and finds optimal alignment', () => {
  const consecutive = fuzzyMatchTerm('editor', 'edit');
  const gapped = fuzzyMatchTerm('e_d_i_t', 'edit');
  assert.ok(consecutive && gapped);
  assert.ok(consecutive.score > gapped.score, `expected ${consecutive.score} > ${gapped.score}`);

  // Optimal alignment: "abc bar" should highlight "bar" at [4,5,6], not b at 1
  const aligned = fuzzyMatchTerm('abc bar', 'bar');
  assert.ok(aligned);
  assert.deepEqual(aligned.positions, [4, 5, 6]);
});

test('title match beats path-only match', () => {
  const titleHit = makeNote('a', 'Search Design', 'PERSONAL/Notes/a.md');
  const pathHit = makeNote('b', 'Unrelated Title', 'PERSONAL/Proposals/search-design.md');
  const ranked = rankNotes([pathHit, titleHit], 'search');
  assert.deepEqual(
    ranked.map((r) => r.note.id),
    ['a', 'b']
  );
  assert.deepEqual(ranked[0].titlePositions, [0, 1, 2, 3, 4, 5]);
});

test('smart case: lowercase is insensitive, uppercase is case-sensitive', () => {
  assert.ok(fuzzyMatchTerm('PIN Screen Lock', 'pin'));
  assert.ok(fuzzyMatchTerm('PIN Screen Lock', 'PIN'));
  assert.equal(fuzzyMatchTerm('pin screen lock', 'PIN'), null);
  assert.ok(fuzzyMatchTerm('CamelCase', 'Camel'));
  assert.equal(fuzzyMatchTerm('camelcase', 'Camel'), null);
});

test('fzf operators: exact (\'), prefix (^), suffix ($), negate (!)', () => {
  // Exact substring ('term) rejects gapped subsequence
  assert.ok(fuzzyMatchTerm('foo bar', "'bar"));
  assert.equal(fuzzyMatchTerm('b_a_r', "'bar"), null);

  // Prefix (^term)
  assert.ok(fuzzyMatchTerm('Proposal Alpha', '^prop'));
  assert.equal(fuzzyMatchTerm('Alpha Proposal', '^prop'), null);

  // Suffix (term$)
  assert.ok(fuzzyMatchTerm('file-management.md', '.md$'));
  assert.equal(fuzzyMatchTerm('file-management.md.bak', '.md$'), null);

  // Negation (!term) in rankNotes
  const notes = [
    makeNote('a', 'Notes view search', 'PERSONAL/Proposals/a.md'),
    makeNote('b', 'Notes view draft', 'PERSONAL/Notes/b.md'),
  ];
  const ranked = rankNotes(notes, 'notes !draft');
  assert.deepEqual(
    ranked.map((r) => r.note.id),
    ['a']
  );
});

test('AND of space-separated terms and recency tie-break', () => {
  const older = makeNote('old', 'Fuzzy Search', 'PERSONAL/Notes/old.md', { updatedAt: '2026-01-01T00:00:00.000Z' });
  const newer = makeNote('new', 'Fuzzy Search', 'PERSONAL/Notes/new.md', { updatedAt: '2026-06-01T00:00:00.000Z' });
  const partial = makeNote('part', 'Fuzzy Only', 'PERSONAL/Notes/part.md', { updatedAt: '2026-12-01T00:00:00.000Z' });

  const ranked = rankNotes([older, partial, newer], 'fuzzy search');
  assert.deepEqual(
    ranked.map((r) => r.note.id),
    ['new', 'old']
  );
});

test('archived notes are excluded unless !a is present', () => {
  const active = makeNote('a', 'Alpha', 'PERSONAL/Notes/a.md', { archived: false });
  const archived = makeNote('b', 'Alpha Old', 'PERSONAL/Archive/Notes/b.md', { archived: true });

  assert.deepEqual(
    rankNotes([active, archived], 'alpha').map((r) => r.note.id),
    ['a']
  );
  assert.deepEqual(
    rankNotes([active, archived], 'alpha !a').map((r) => r.note.id),
    ['a', 'b']
  );

  const parsed = parseNoteQuery('!a ^prop !skip');
  assert.equal(parsed.includeArchived, true);
  assert.deepEqual(parsed.terms, ['^prop', '!skip']);
  assert.equal(parsed.contentQuery, 'prop');
});

test('negative title and path filters are contiguous for ranked and text-only hits', () => {
  const notes = [
    makeNote('a', 'D r a f t', 'PERSONAL/Notes/a.md'),
    makeNote('b', 'Drafting', 'PERSONAL/Notes/b.md'),
    makeNote('c', 'Other', 'PERSONAL/Drafts/c.md'),
  ];
  assert.deepEqual(rankNotes(notes, '!draft').map((r) => r.note.id), ['a']);
  const { terms } = parseNoteQuery('body !draft');
  assert.deepEqual(notes.filter((n) => !excludedNote(n, terms)).map((n) => n.id), ['a']);
  assert.equal(excludedNote(notes[1], ['!DRAFT']), false);
  assert.equal(excludedNote(notes[1], ['!^Draft']), true);
  assert.equal(excludedNote(notes[0], ['!.md$']), true);
});
