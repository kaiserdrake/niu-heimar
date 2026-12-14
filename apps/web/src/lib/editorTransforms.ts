/** Pure text transforms and table cell navigation for the floating markdown editor. */

export interface TextEdit {
  /** Range in the original document to replace. */
  replaceStart: number;
  replaceEnd: number;
  /** Text inserted over [replaceStart, replaceEnd]. */
  insertText: string;
  /** Selection start after applying the edit. */
  selectionStart: number;
  /** Selection end after applying the edit. */
  selectionEnd: number;
}

export interface AppliedTextEdit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface SelectionRange {
  selectionStart: number;
  selectionEnd: number;
}

/** Applies a TextEdit to a plain string (used by tests and fallback paths). */
export function applyTextEdit(text: string, edit: TextEdit): AppliedTextEdit {
  const next = text.slice(0, edit.replaceStart) + edit.insertText + text.slice(edit.replaceEnd);
  return {
    text: next,
    selectionStart: edit.selectionStart,
    selectionEnd: edit.selectionEnd,
  };
}

// Mixed clipboard data needs an explicit text edit because uploading files cancels native paste.
export function mixedPasteText(plain: string, start: number, end: number): TextEdit {
  const insertText = plain.replace(/\r\n?/g, '\n');
  const cursor = start + insertText.length;
  return { replaceStart: start, replaceEnd: end, insertText, selectionStart: cursor, selectionEnd: cursor };
}

function clampRange(text: string, start: number, end: number): [number, number] {
  const lo = Math.max(0, Math.min(start, text.length));
  const hi = Math.max(lo, Math.min(end, text.length));
  return [lo, hi];
}

function countTrailing(str: string, ch: string): number {
  let n = 0;
  for (let i = str.length - 1; i >= 0 && str[i] === ch; i--) n++;
  return n;
}

function countLeading(str: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < str.length && str[i] === ch; i++) n++;
  return n;
}

function hasWrappingMarkerOutside(text: string, start: number, end: number, marker: string): boolean {
  const m = marker.length;
  if (start < m || end + m > text.length) return false;
  if (text.slice(start - m, start) !== marker || text.slice(end, end + m) !== marker) return false;

  // Distinguish *italic* from **bold**: **word** has 2 stars on each side, not italic.
  if (marker === '*') {
    const beforeStars = countTrailing(text.slice(0, start), '*');
    const afterStars = countLeading(text.slice(end), '*');
    return beforeStars % 2 === 1 && afterStars % 2 === 1;
  }

  // Distinguish single-backtick inline code from double/triple backticks.
  if (marker === '`') {
    const beforeTicks = countTrailing(text.slice(0, start), '`');
    const afterTicks = countLeading(text.slice(end), '`');
    return beforeTicks === 1 && afterTicks === 1;
  }

  return true;
}

function hasWrappingMarkerInside(sel: string, marker: string): boolean {
  const m = marker.length;
  if (sel.length < m * 2) return false;
  if (!sel.startsWith(marker) || !sel.endsWith(marker)) return false;

  if (marker === '*') {
    const lead = countLeading(sel, '*');
    const trail = countTrailing(sel, '*');
    // e.g. *x* (1,1) or ***x*** (3,3) is italic; **x** (2,2) is bold only.
    if (lead % 2 !== 1 || trail % 2 !== 1) return false;
    // Reject all-stars strings like "**" (already < 2? no, "***" has length 3).
    if (sel.length === lead) return false;
    return true;
  }

  if (marker === '`') {
    const lead = countLeading(sel, '`');
    const trail = countTrailing(sel, '`');
    return lead === 1 && trail === 1 && sel.length > 2;
  }

  return true;
}

/** Wraps selection in `marker`, or removes `marker` if already wrapped inside or outside. */
export function toggleInlineWrap(text: string, rawStart: number, rawEnd: number, marker: string): TextEdit {
  const [start, end] = clampRange(text, rawStart, rawEnd);
  const sel = text.slice(start, end);
  const m = marker.length;

  // 1. Markers sit immediately outside the selection: **|hello|** -> |hello|
  if (hasWrappingMarkerOutside(text, start, end, marker)) {
    return {
      replaceStart: start - m,
      replaceEnd: end + m,
      insertText: sel,
      selectionStart: start - m,
      selectionEnd: end - m,
    };
  }

  // 2. Markers sit at the ends of the selection itself: |**hello**| -> |hello|
  if (hasWrappingMarkerInside(sel, marker)) {
    const inner = sel.slice(m, sel.length - m);
    return {
      replaceStart: start,
      replaceEnd: end,
      insertText: inner,
      selectionStart: start,
      selectionEnd: start + inner.length,
    };
  }

  // 3. Not wrapped: wrap selection (or insert pair around collapsed cursor).
  const wrapped = `${marker}${sel}${marker}`;
  return {
    replaceStart: start,
    replaceEnd: end,
    insertText: wrapped,
    selectionStart: start + m,
    selectionEnd: start + m + sel.length,
  };
}

export function toggleBold(text: string, start: number, end: number): TextEdit {
  return toggleInlineWrap(text, start, end, '**');
}

export function toggleItalic(text: string, start: number, end: number): TextEdit {
  return toggleInlineWrap(text, start, end, '*');
}

/** Toggles inline code `` `…` ``, or a fenced code block for multi-line selections. */
export function toggleCode(text: string, rawStart: number, rawEnd: number): TextEdit {
  const [start, end] = clampRange(text, rawStart, rawEnd);
  const sel = text.slice(start, end);

  if (!sel.includes('\n')) {
    return toggleInlineWrap(text, start, end, '`');
  }

  // Unwrap if the selection itself is a fenced block.
  const selfFence = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(sel);
  if (selfFence) {
    const inner = selfFence[1];
    return {
      replaceStart: start,
      replaceEnd: end,
      insertText: inner,
      selectionStart: start,
      selectionEnd: start + inner.length,
    };
  }

  // Unwrap if fenced lines sit immediately around the selection.
  const before = text.slice(0, start);
  const after = text.slice(end);
  const beforeFence = /(^|\n)```[^\n]*\n$/.exec(before);
  const afterFence = /^\n```(?=\n|$)/.exec(after);
  if (beforeFence && afterFence) {
    const openStart = start - (beforeFence[0].length - beforeFence[1].length);
    const closeEnd = end + afterFence[0].length;
    return {
      replaceStart: openStart,
      replaceEnd: closeEnd,
      insertText: sel,
      selectionStart: openStart,
      selectionEnd: openStart + sel.length,
    };
  }

  const prefix = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
  const suffix = end < text.length && text[end] !== '\n' ? '\n' : '';
  const open = `${prefix}\`\`\`\n`;
  const close = `\n\`\`\`${suffix}`;
  const inserted = `${open}${sel}${close}`;
  return {
    replaceStart: start,
    replaceEnd: end,
    insertText: inserted,
    selectionStart: start + open.length,
    selectionEnd: start + open.length + sel.length,
  };
}

/** Extracts an http(s) URL from clipboard text if the clipboard holds a single URL. */
export function extractClipboardUrl(clipboardText: string | null | undefined): string | null {
  if (!clipboardText) return null;
  const trimmed = clipboardText.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  return null;
}

/** Inserts `[sel](url)` with cursor placed on `url`, or uses a clipboard URL when available. */
export function insertLink(
  text: string,
  rawStart: number,
  rawEnd: number,
  clipboardText?: string | null
): TextEdit {
  const [start, end] = clampRange(text, rawStart, rawEnd);
  const sel = text.slice(start, end);
  const clipUrl = extractClipboardUrl(clipboardText);
  const url = clipUrl ?? 'url';
  const inserted = `[${sel}](${url})`;

  if (clipUrl) {
    if (sel.length === 0) {
      // Empty selection + clipboard URL: place cursor inside [] so user can type the link text.
      return {
        replaceStart: start,
        replaceEnd: end,
        insertText: inserted,
        selectionStart: start + 1,
        selectionEnd: start + 1,
      };
    }
    // Non-empty selection + clipboard URL: link is complete, place cursor right after it.
    return {
      replaceStart: start,
      replaceEnd: end,
      insertText: inserted,
      selectionStart: start + inserted.length,
      selectionEnd: start + inserted.length,
    };
  }

  // No clipboard URL: select `url` placeholder so typing replaces it immediately.
  const urlStart = start + 1 + sel.length + 2;
  return {
    replaceStart: start,
    replaceEnd: end,
    insertText: inserted,
    selectionStart: urlStart,
    selectionEnd: urlStart + url.length,
  };
}

const TASK_LINE_RE = /^(\s*)- \[[ xX]\] /;
const BULLET_LINE_RE = /^(\s*)[-*+] /;

/** Toggles `- [ ] ` on every selected line (or the current line when collapsed). */
export function toggleTaskList(text: string, rawStart: number, rawEnd: number): TextEdit {
  const [start, end] = clampRange(text, rawStart, rawEnd);
  const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const nl = text.indexOf('\n', effectiveEnd);
  const lineEnd = nl === -1 ? text.length : nl;

  const block = text.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const candidateLines = lines.length > 1 ? lines.filter((l) => l.trim().length > 0) : lines;
  const allTasks = candidateLines.length > 0 && candidateLines.every((l) => TASK_LINE_RE.test(l));

  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    let next: string;
    if (allTasks) {
      next = line.replace(TASK_LINE_RE, '$1');
    } else if (lines.length > 1 && line.trim().length === 0) {
      next = line;
    } else if (TASK_LINE_RE.test(line)) {
      next = line;
    } else if (BULLET_LINE_RE.test(line)) {
      next = line.replace(BULLET_LINE_RE, '$1- [ ] ');
    } else {
      next = line.replace(/^(\s*)/, '$1- [ ] ');
    }
    const delta = next.length - line.length;
    if (idx === 0) firstDelta = delta;
    totalDelta += delta;
    return next;
  });

  const inserted = nextLines.join('\n');
  const nextStart = Math.max(lineStart, start + firstDelta);
  const nextEnd = start === end ? nextStart : Math.max(nextStart, end + totalDelta);

  return {
    replaceStart: lineStart,
    replaceEnd: lineEnd,
    insertText: inserted,
    selectionStart: nextStart,
    selectionEnd: nextEnd,
  };
}

/** Generates a blank GFM table with a header row and `bodyRows` body rows, each with `cols` columns. */
export function generateTableMarkdown(cols: number, bodyRows: number): string {
  const c = Math.max(1, Math.min(20, Math.floor(cols)));
  const r = Math.max(1, Math.min(50, Math.floor(bodyRows)));
  const blankRow = `|${'  |'.repeat(c)}`;
  const sepRow = `|${' --- |'.repeat(c)}`;
  const rows = [blankRow, sepRow];
  for (let i = 0; i < r; i++) rows.push(blankRow);
  return rows.join('\n');
}

/** Inserts a blank GFM table on its own lines and places the cursor inside the first header cell. */
export function insertTable(
  text: string,
  rawStart: number,
  rawEnd: number,
  cols: number,
  bodyRows: number
): TextEdit {
  const [start, end] = clampRange(text, rawStart, rawEnd);
  const table = generateTableMarkdown(cols, bodyRows);
  const prefix = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
  const suffix = end < text.length && text[end] !== '\n' ? '\n' : '';
  const inserted = `${prefix}${table}${suffix}`;
  // Inside first cell of `|  |...|`: offset 2 sits between the two spaces (`| ` + cursor + ` |`).
  const cursor = start + prefix.length + 2;
  return {
    replaceStart: start,
    replaceEnd: end,
    insertText: inserted,
    selectionStart: cursor,
    selectionEnd: cursor,
  };
}

// ---------------------------------------------------------------------------
// Table cell navigation (Tab / Shift+Tab inside a table row)
// ---------------------------------------------------------------------------

/** Returns the indices of unescaped, top-level `|` delimiters in a table line. */
function findTablePipePositions(line: string): number[] {
  const pipes: number[] = [];
  let inCode = false;
  let codeFenceLen = 0;
  let wikiDepth = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '\\' && !inCode && i + 1 < line.length) {
      i++;
      continue;
    }

    if (ch === '`') {
      let run = 1;
      while (i + run < line.length && line[i + run] === '`') run++;
      if (!inCode) {
        inCode = true;
        codeFenceLen = run;
      } else if (run === codeFenceLen) {
        inCode = false;
        codeFenceLen = 0;
      }
      i += run - 1;
      continue;
    }

    if (!inCode) {
      if (ch === '[' && line[i + 1] === '[') {
        wikiDepth++;
        i++;
        continue;
      }
      if (ch === ']' && line[i + 1] === ']' && wikiDepth > 0) {
        wikiDepth--;
        i++;
        continue;
      }
      if (ch === '|' && wikiDepth === 0) {
        pipes.push(i);
      }
    }
  }

  return pipes;
}

export function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const parts = inner.split('|');
  if (parts.length === 0) return false;
  return parts.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function hasOuterPipes(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && findTablePipePositions(line).length >= 2;
}

function getLineBounds(text: string): Array<{ start: number; end: number; content: string }> {
  const lines: Array<{ start: number; end: number; content: string }> = [];
  let start = 0;
  while (true) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      lines.push({ start, end: text.length, content: text.slice(start) });
      break;
    }
    lines.push({ start, end: nl, content: text.slice(start, nl) });
    start = nl + 1;
  }
  return lines;
}

interface CellSpan {
  /** Raw span between pipes (relative to document start). */
  rawStart: number;
  rawEnd: number;
  /** Target selection inside the cell (trimmed content, or cursor position when empty). */
  selectStart: number;
  selectEnd: number;
}

function parseRowCells(line: string, lineStart: number): CellSpan[] {
  const pipes = findTablePipePositions(line);
  if (pipes.length === 0) return [];

  const trimmed = line.trim();
  const leadingPipe = trimmed.startsWith('|');
  const trailingPipe = trimmed.endsWith('|');

  const rawBounds: Array<[number, number]> = [];
  if (!leadingPipe) {
    rawBounds.push([0, pipes[0]]);
  }
  for (let i = 0; i < pipes.length - 1; i++) {
    rawBounds.push([pipes[i] + 1, pipes[i + 1]]);
  }
  if (!trailingPipe) {
    rawBounds.push([pipes[pipes.length - 1] + 1, line.length]);
  }

  return rawBounds.map(([relStart, relEnd]) => {
    const raw = line.slice(relStart, relEnd);
    const trimmedCell = raw.trim();
    const rawStart = lineStart + relStart;
    const rawEnd = lineStart + relEnd;

    if (trimmedCell.length === 0) {
      // Place cursor between padding spaces if present (`|  |` -> offset +1).
      const cursor = raw.length >= 2 ? rawStart + 1 : rawEnd;
      return { rawStart, rawEnd, selectStart: cursor, selectEnd: cursor };
    }

    const leadSpaces = raw.length - raw.trimStart().length;
    const selectStart = rawStart + leadSpaces;
    const selectEnd = selectStart + trimmedCell.length;
    return { rawStart, rawEnd, selectStart, selectEnd };
  });
}

function looksLikeTableCandidate(line: string): boolean {
  return line.trim().length > 0 && findTablePipePositions(line).length > 0;
}

/**
 * Computes the next or previous table cell selection when Tab / Shift+Tab is pressed.
 * Returns `null` when the cursor is not inside a table row, so Tab keeps its default behaviour.
 */
export function navigateTableCell(
  text: string,
  rawCursor: number,
  direction: 'next' | 'prev'
): SelectionRange | null {
  const cursor = Math.max(0, Math.min(rawCursor, text.length));
  const lines = getLineBounds(text);
  const lineIdx = lines.findIndex((l) => cursor >= l.start && cursor <= l.end);
  if (lineIdx === -1) return null;

  const currentLine = lines[lineIdx];
  if (!looksLikeTableCandidate(currentLine.content)) return null;

  // Expand to contiguous lines that contain pipes.
  let blockStart = lineIdx;
  while (blockStart > 0 && looksLikeTableCandidate(lines[blockStart - 1].content)) blockStart--;
  let blockEnd = lineIdx;
  while (blockEnd + 1 < lines.length && looksLikeTableCandidate(lines[blockEnd + 1].content)) blockEnd++;

  const blockLines = lines.slice(blockStart, blockEnd + 1);
  const hasSep = blockLines.some((l) => isTableSeparatorLine(l.content));
  // Require either a separator row in the block or explicit outer pipes on the current row.
  if (!hasSep && !hasOuterPipes(currentLine.content)) return null;

  // Collect navigable cells from all non-separator rows in this table block.
  const navigableCells: Array<{ rowIdx: number; cell: CellSpan }> = [];
  for (let i = blockStart; i <= blockEnd; i++) {
    if (isTableSeparatorLine(lines[i].content)) continue;
    const cells = parseRowCells(lines[i].content, lines[i].start);
    for (const cell of cells) {
      navigableCells.push({ rowIdx: i, cell });
    }
  }

  if (navigableCells.length === 0) return null;

  // If cursor sits on a separator row, jump into the adjacent data row.
  if (isTableSeparatorLine(currentLine.content)) {
    if (direction === 'next') {
      const target = navigableCells.find((entry) => entry.rowIdx > lineIdx) ?? navigableCells[navigableCells.length - 1];
      return { selectionStart: target.cell.selectStart, selectionEnd: target.cell.selectEnd };
    }
    const before = navigableCells.filter((entry) => entry.rowIdx < lineIdx);
    const target = before[before.length - 1] ?? navigableCells[0];
    return { selectionStart: target.cell.selectStart, selectionEnd: target.cell.selectEnd };
  }

  // Find which cell currently holds the cursor.
  let currentCellIdx = navigableCells.findIndex(
    (entry) => entry.rowIdx === lineIdx && cursor >= entry.cell.rawStart && cursor <= entry.cell.rawEnd
  );

  if (currentCellIdx === -1) {
    // Cursor is on the outer edge of the row (e.g. before leading `|` or after trailing `|`).
    const rowIndices = navigableCells
      .map((entry, idx) => (entry.rowIdx === lineIdx ? idx : -1))
      .filter((idx) => idx !== -1);
    if (rowIndices.length === 0) return null;
    const first = rowIndices[0];
    const last = rowIndices[rowIndices.length - 1];
    if (cursor < navigableCells[first].cell.rawStart) {
      currentCellIdx = direction === 'next' ? first - 1 : first;
    } else {
      currentCellIdx = direction === 'prev' ? last + 1 : last;
    }
  }

  const targetIdx =
    direction === 'next'
      ? Math.min(navigableCells.length - 1, currentCellIdx + 1)
      : Math.max(0, currentCellIdx - 1);

  const target = navigableCells[targetIdx].cell;
  return { selectionStart: target.selectStart, selectionEnd: target.selectEnd };
}
