import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  createTranscriptWriter, LEGACY_TRANSCRIPTS_KEY, loadTranscripts, MAX_TRANSCRIPT_BLOCKS,
  TRANSCRIPT_KEY_PREFIX,
} from '../src/lib/transcriptStore';
import type { TranscriptBlock } from '../src/types';

/** localStorage with a size limit, counting what is written. */
function memory(quota = Infinity) {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const size = () => [...values].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
  return {
    values,
    writes,
    quota,
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (k: string) => values.get(k) ?? null,
    removeItem: (k: string) => void values.delete(k),
    setItem(k: string, v: string) {
      const old = values.has(k) ? k.length + values.get(k)!.length : 0;
      if (size() - old + k.length + v.length > this.quota) throw new Error('QuotaExceededError');
      values.set(k, v);
      writes.push(k);
    },
  };
}

const block = (id: string, text = id) => ({ id, kind: 'text', text }) as TranscriptBlock;
const stored = (key: string) => TRANSCRIPT_KEY_PREFIX + key;
const ids = (blocks: TranscriptBlock[] | undefined) => blocks?.map((b) => b.id);

test('old single-value storage moves to per-key values without loss', () => {
  const storage = memory();
  storage.values.set(LEGACY_TRANSCRIPTS_KEY, JSON.stringify({ 's1:t1': [block('a')], 's2:t2': [block('b')], 's3:t3': [] }));
  const loaded = loadTranscripts(storage);
  assert.deepEqual(Object.keys(loaded).sort(), ['s1:t1', 's2:t2']);
  assert.equal(storage.getItem(LEGACY_TRANSCRIPTS_KEY), null);
  assert.deepEqual(loadTranscripts(storage), loaded);
});

test('a per-key value wins over an old one written afterwards by an older tab', () => {
  const storage = memory();
  storage.values.set(stored('s1:t1'), JSON.stringify([block('new')]));
  storage.values.set(LEGACY_TRANSCRIPTS_KEY, JSON.stringify({ 's1:t1': [block('old')] }));
  assert.deepEqual(ids(loadTranscripts(storage)['s1:t1']), ['new']);
});

test('migration fits a store too full to hold both forms, and loses nothing when it cannot fit', () => {
  const legacy = JSON.stringify({ 's1:t1': [block('a', 'x'.repeat(200))], 's2:t2': [block('b', 'y'.repeat(200))] });
  const roomy = memory(legacy.length + 120);
  roomy.values.set(LEGACY_TRANSCRIPTS_KEY, legacy);
  assert.equal(Object.keys(loadTranscripts(roomy)).length, 2);
  assert.equal(roomy.getItem(LEGACY_TRANSCRIPTS_KEY), null);
  assert.equal(roomy.values.size, 2);

  // Too small for the per-key names: the old value stays.
  const full = memory(legacy.length + LEGACY_TRANSCRIPTS_KEY.length);
  full.values.set(LEGACY_TRANSCRIPTS_KEY, legacy);
  assert.equal(Object.keys(loadTranscripts(full)).length, 2);
  assert.equal(full.getItem(LEGACY_TRANSCRIPTS_KEY), legacy);
  assert.equal(full.values.size, 1);

  // Deleting a session also takes it out of the value that could not be migrated.
  createTranscriptWriter(full, loadTranscripts(full)).dropSession('s1');
  assert.deepEqual(Object.keys(loadTranscripts(full)), ['s2:t2']);
});

test('only changed transcripts are written, once per delay, trimmed and without full output', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const storage = memory();
    const initial = { 's1:t1': [block('a')], 's2:t2': [block('b')] };
    const writer = createTranscriptWriter(storage, initial, 1000);
    writer.update(initial);
    mock.timers.tick(1000);
    assert.deepEqual(storage.writes, []);

    const long = Array.from({ length: MAX_TRANSCRIPT_BLOCKS + 5 }, (_, i) => block(`n${i}`));
    writer.update({ ...initial, 's1:t1': long });
    mock.timers.tick(600);
    const last = { ...block('z'), activities: [{ id: 'act', outputFull: 'big', diffs: [], label: 'ran' }] } as unknown as TranscriptBlock;
    writer.update({ ...initial, 's1:t1': [...long, last] });
    assert.deepEqual(storage.writes, []);
    // A later change does not push the write back.
    mock.timers.tick(400);
    assert.deepEqual(storage.writes, [stored('s1:t1')]);
    const saved = JSON.parse(storage.getItem(stored('s1:t1'))!);
    assert.equal(saved.length, MAX_TRANSCRIPT_BLOCKS);
    assert.deepEqual(saved.at(-1).activities, [{ id: 'act', label: 'ran' }]);
  } finally {
    mock.timers.reset();
  }
});

test('flush writes what is pending, and a full store keeps the old value and retries', () => {
  const storage = memory();
  const writer = createTranscriptWriter(storage, {}, 60_000);
  writer.update({ 's1:t1': [block('a')] });
  writer.flush();
  assert.deepEqual(ids(loadTranscripts(storage)['s1:t1']), ['a']);

  storage.quota = 0;
  const next = { 's1:t1': [block('a'), block('b')] };
  writer.update(next);
  writer.flush();
  assert.deepEqual(ids(loadTranscripts(storage)['s1:t1']), ['a']);
  storage.quota = Infinity;
  writer.flush();
  assert.deepEqual(ids(loadTranscripts(storage)['s1:t1']), ['a', 'b']);
});

test('deleted sessions leave storage at once and pending writes do not bring them back', () => {
  const storage = memory();
  const writer = createTranscriptWriter(storage, {}, 60_000);
  const both = { 's1:t1': [block('a')], 's2:t2': [block('b')] };
  writer.update(both);
  writer.flush();
  // Stored by another tab, never in this one's state.
  storage.values.set(stored('s1:t9'), JSON.stringify([block('c')]));

  writer.update({ ...both, 's1:t1': [block('a'), block('d')] });
  writer.dropSession('s1');
  writer.flush();
  assert.deepEqual([...storage.values.keys()], [stored('s2:t2')]);

  writer.update({});
  assert.equal(storage.values.size, 0);
});
