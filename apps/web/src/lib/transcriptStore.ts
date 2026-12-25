/**
 * Transcripts survive reloads in localStorage, one value per `sessionId:herdrId`, so that a change
 * to one transcript does not rewrite all of them.
 */
import type { TranscriptBlock } from '../types';

/** Keep long-running sessions from growing transcripts without bound. */
export const MAX_TRANSCRIPT_BLOCKS = 300;

/** Older versions kept every transcript in this one value. */
export const LEGACY_TRANSCRIPTS_KEY = 'niu:transcripts:v1';
export const TRANSCRIPT_KEY_PREFIX = 'niu:transcript:v2:';
const FLUSH_DELAY_MS = 1000;

export type Transcripts = Record<string, TranscriptBlock[]>;
export type TranscriptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function serialize(blocks: TranscriptBlock[]): string {
  // Full tool output is re-fetched from the hub; keeping it here would blow the storage quota.
  return JSON.stringify(blocks.slice(-MAX_TRANSCRIPT_BLOCKS).map((b) =>
    b.activities ? { ...b, activities: b.activities.map((a) => ({ ...a, outputFull: undefined, diffs: undefined })) } : b
  ));
}

function parse(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function storedKeys(storage: TranscriptStorage, prefix = ''): string[] {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (name?.startsWith(TRANSCRIPT_KEY_PREFIX + prefix)) out.push(name.slice(TRANSCRIPT_KEY_PREFIX.length));
  }
  return out;
}

function readLegacy(storage: TranscriptStorage): { raw: string; entries: Transcripts } | undefined {
  const raw = storage.getItem(LEGACY_TRANSCRIPTS_KEY);
  if (raw === null) return;
  const parsed = parse(raw);
  const entries: Transcripts = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v) && v.length) entries[k] = (v as TranscriptBlock[]).slice(-MAX_TRANSCRIPT_BLOCKS);
    }
  }
  return { raw, entries };
}

/** Writes all of `entries`, or none of them. */
function writeAll(storage: TranscriptStorage, entries: [string, TranscriptBlock[]][]): boolean {
  const written: string[] = [];
  try {
    for (const [k, blocks] of entries) {
      storage.setItem(TRANSCRIPT_KEY_PREFIX + k, serialize(blocks));
      written.push(k);
    }
    return true;
  } catch {
    for (const k of written) storage.removeItem(TRANSCRIPT_KEY_PREFIX + k);
    return false;
  }
}

/**
 * Moves the old single value to per-key values. The old value goes only when every entry is stored;
 * if storage is too full to hold both, it is taken out first and put back should that fail too.
 */
function migrate(storage: TranscriptStorage, raw: string, entries: Transcripts): void {
  // A per-key value is newer than the old one.
  const missing = Object.entries(entries).filter(([k]) => storage.getItem(TRANSCRIPT_KEY_PREFIX + k) === null);
  if (writeAll(storage, missing)) {
    storage.removeItem(LEGACY_TRANSCRIPTS_KEY);
    return;
  }
  storage.removeItem(LEGACY_TRANSCRIPTS_KEY);
  if (!writeAll(storage, missing)) storage.setItem(LEGACY_TRANSCRIPTS_KEY, raw);
}

export function loadTranscripts(storage: TranscriptStorage): Transcripts {
  const out: Transcripts = {};
  try {
    const legacy = readLegacy(storage);
    if (legacy) {
      Object.assign(out, legacy.entries);
      try {
        migrate(storage, legacy.raw, legacy.entries);
      } catch {
        // The old value is still there for the next load.
      }
    }
    for (const k of storedKeys(storage)) {
      const blocks = parse(storage.getItem(TRANSCRIPT_KEY_PREFIX + k));
      if (Array.isArray(blocks)) out[k] = (blocks as TranscriptBlock[]).slice(-MAX_TRANSCRIPT_BLOCKS);
    }
  } catch {
    // Storage is unavailable.
  }
  return out;
}

/** `initial` is what storage already holds. */
export function createTranscriptWriter(storage: TranscriptStorage, initial: Transcripts, delayMs = FLUSH_DELAY_MS) {
  let seen = initial;
  const dirty = new Map<string, TranscriptBlock[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Removal is not delayed, so that deleted transcripts do not come back with a reload. */
  const remove = (keys: string[]) => {
    if (!keys.length) return;
    try {
      for (const k of keys) {
        dirty.delete(k);
        storage.removeItem(TRANSCRIPT_KEY_PREFIX + k);
      }
      // Left over only when storage was too full to migrate.
      const legacy = readLegacy(storage);
      if (!legacy || !keys.some((k) => k in legacy.entries)) return;
      for (const k of keys) delete legacy.entries[k];
      storage.setItem(LEGACY_TRANSCRIPTS_KEY, JSON.stringify(legacy.entries));
    } catch {
      // Storage is unavailable.
    }
  };

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const [k, blocks] of dirty) {
      try {
        storage.setItem(TRANSCRIPT_KEY_PREFIX + k, serialize(blocks));
        dirty.delete(k);
      } catch {
        // Quota: the stored value stays as it was, and the next flush tries again.
      }
    }
  };

  return {
    flush,
    /** Call with every new state; only transcripts whose array changed are written. */
    update(next: Transcripts) {
      if (next === seen) return;
      remove(Object.keys(seen).filter((k) => seen[k].length && !next[k]?.length));
      for (const [k, blocks] of Object.entries(next)) {
        if (blocks.length && blocks !== seen[k]) dirty.set(k, blocks);
      }
      seen = next;
      // Not restarted by later changes: a long stream is still saved while it runs.
      if (dirty.size && timer === undefined) timer = setTimeout(flush, delayMs);
    },
    /** Also removes transcripts this tab never held, e.g. ones another tab stored. */
    dropSession(sessionId: string) {
      const prefix = `${sessionId}:`;
      try {
        const legacy = readLegacy(storage);
        remove([...new Set([
          ...storedKeys(storage, prefix),
          ...[...dirty.keys(), ...Object.keys(legacy?.entries ?? {})].filter((k) => k.startsWith(prefix)),
        ])]);
      } catch {
        // Storage is unavailable.
      }
    },
  };
}
