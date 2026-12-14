import { diffArrays, diffWordsWithSpace } from 'diff';

/** A run of text within a line; `changed` marks the words that differ from the other side. */
export interface DiffPart {
  text: string;
  changed: boolean;
}

export interface DiffRow {
  type: 'same' | 'change' | 'del' | 'add';
  oldNo?: number;
  newNo?: number;
  left?: DiffPart[];
  right?: DiffPart[];
}

export interface DiffBlock {
  kind: 'rows' | 'fold';
  /** Index of the first row, stable enough to use as a key. */
  start: number;
  rows: DiffRow[];
}

/** Below this share of common characters, two lines are shown as removed + added, not edited. */
const MIN_SIMILARITY = 0.2;

const splitLines = (text: string): string[] =>
  text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

const plain = (text: string): DiffPart[] => [{ text, changed: false }];

function wordParts(a: string, b: string): { left: DiffPart[]; right: DiffPart[] } | null {
  const left: DiffPart[] = [];
  const right: DiffPart[] = [];
  let common = 0;
  for (const c of diffWordsWithSpace(a, b)) {
    if (c.added) right.push({ text: c.value, changed: true });
    else if (c.removed) left.push({ text: c.value, changed: true });
    else {
      common += c.value.replace(/\s/g, '').length;
      left.push({ text: c.value, changed: false });
      right.push({ text: c.value, changed: false });
    }
  }
  const longest = Math.max(a.replace(/\s/g, '').length, b.replace(/\s/g, '').length);
  return longest === 0 || common / longest >= MIN_SIMILARITY ? { left, right } : null;
}

export function diffRows(oldText: string, newText: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 1;
  let newNo = 1;
  let removed: string[] = [];
  let added: string[] = [];

  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const a: string | undefined = removed[i];
      const b: string | undefined = added[i];
      const pair = a !== undefined && b !== undefined ? wordParts(a, b) : null;
      if (pair) {
        rows.push({ type: 'change', oldNo: oldNo++, newNo: newNo++, ...pair });
        continue;
      }
      if (a !== undefined) rows.push({ type: 'del', oldNo: oldNo++, left: plain(a) });
      if (b !== undefined) rows.push({ type: 'add', newNo: newNo++, right: plain(b) });
    }
    removed = [];
    added = [];
  };

  for (const c of diffArrays(splitLines(oldText), splitLines(newText))) {
    if (c.removed) removed.push(...c.value);
    else if (c.added) added.push(...c.value);
    else {
      flush();
      for (const line of c.value) {
        rows.push({ type: 'same', oldNo: oldNo++, newNo: newNo++, left: plain(line), right: plain(line) });
      }
    }
  }
  flush();
  return rows;
}

/** Row indexes where each run of changed rows begins. */
export function changeStarts(rows: DiffRow[]): number[] {
  const starts: number[] = [];
  rows.forEach((row, i) => {
    if (row.type !== 'same' && (i === 0 || rows[i - 1].type === 'same')) starts.push(i);
  });
  return starts;
}

/** Folds long unchanged runs, keeping `context` lines next to every change. */
export function foldRows(rows: DiffRow[], context = 3): DiffBlock[] {
  const blocks: DiffBlock[] = [];
  const push = (kind: DiffBlock['kind'], start: number, end: number) => {
    if (end <= start) return;
    const last = blocks[blocks.length - 1];
    if (last && last.kind === kind) last.rows.push(...rows.slice(start, end));
    else blocks.push({ kind, start, rows: rows.slice(start, end) });
  };
  let i = 0;
  while (i < rows.length) {
    let j = i;
    const same = rows[i].type === 'same';
    while (j < rows.length && (rows[j].type === 'same') === same) j++;
    if (!same) push('rows', i, j);
    else {
      const head = i === 0 ? 0 : context;
      const tail = j === rows.length ? 0 : context;
      // Folding a single line would take as much room as showing it.
      if (j - i - head - tail < 2) push('rows', i, j);
      else {
        push('rows', i, i + head);
        push('fold', i + head, j - tail);
        push('rows', j - tail, j);
      }
    }
    i = j;
  }
  return blocks;
}
