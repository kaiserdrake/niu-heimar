const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/;

type TableAlignment = 'left' | 'center' | 'right' | undefined;

interface ListItem {
  sourceLine?: number;
  depth: number;
  ordered: boolean;
  checked?: boolean;
  text: string;
}

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'rule' }
  | { kind: 'table'; header: string[]; alignments: TableAlignment[]; rows: string[][] }
  | { kind: 'para'; lines: string[] };

function splitTableRow(line: string): { cells: string[]; hasPipe: boolean } {
  const row = line.trim();
  const cells: string[] = [];
  let start = 0;
  // Consume escapes and complete code spans or wikilinks before looking for cell boundaries.
  const tokens = /\\[\\|`\[]|(`+)(?!`).*?(?<!`)\1(?!`)|`+|\[\[[^[\]]+\]\]|\|/g;
  for (const match of row.matchAll(tokens)) {
    if (match[0] !== '|') continue;
    if (match.index > 0) cells.push(row.slice(start, match.index));
    start = match.index + 1;
  }
  if (start < row.length || cells.length === 0) cells.push(row.slice(start));
  return {
    cells: cells.map((cell) => cell.trim().replace(/\\\\|\\\|/g, (escape) => escape === '\\|' ? '|' : escape)),
    hasPipe: start > 0,
  };
}

function isTableStart(lines: string[], i: number): boolean {
  if (!lines[i].includes('|') || !TABLE_SEPARATOR.test(lines[i + 1]?.trim() ?? '')) return false;
  const header = splitTableRow(lines[i]);
  return header.hasPipe && header.cells.length === splitTableRow(lines[i + 1]).cells.length;
}

function tableAlignment(separator: string): TableAlignment {
  const left = separator.startsWith(':');
  const right = separator.endsWith(':');
  if (left && right) return 'center';
  if (left) return 'left';
  if (right) return 'right';
  return undefined;
}

type LocatedBlock = MarkdownBlock & { sourceLine?: number };

/** Pass the one-based starting line when rendering a segment of a searchable note. */
export function parseMarkdownBlocks(text: string, firstLine?: number): LocatedBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: LocatedBlock[] = [];
  const location = (index: number) => firstLine === undefined ? {} : { sourceLine: firstLine + index };
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const source = location(i);
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      out.push({ ...source, kind: 'heading', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '') });
      i++;
      continue;
    }

    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      out.push({ ...source, kind: 'rule' });
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const { cells: header } = splitTableRow(trimmed);
      const alignments = splitTableRow(lines[i + 1]).cells.map(tableAlignment);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|')) {
        const { cells } = splitTableRow(lines[i]);
        rows.push(header.map((_, column) => cells[column] ?? ''));
        i++;
      }
      out.push({ ...source, kind: 'table', header, alignments, rows });
      continue;
    }

    const first = LIST_ITEM.exec(line);
    if (first) {
      const isOrdered = /\d/.test(first[2]);
      const baseIndent = first[1].length;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m) {
          const depth = Math.min(4, Math.floor(Math.max(0, m[1].length - baseIndent) / 2));
          const ordered = /\d/.test(m[2]);
          // A top-level marker of the other kind starts a new list.
          if (depth === 0 && ordered !== isOrdered) break;
          const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
          items.push({
            ...location(i),
            depth,
            ordered,
            checked: task ? task[1] !== ' ' : undefined,
            text: task ? task[2] : m[3],
          });
        } else if (/^\s{2,}\S/.test(lines[i]) && !lines[i].trim().startsWith('>')) {
          // Indented continuation of the item above.
          items[items.length - 1].text += ` ${lines[i].trim()}`;
        } else {
          break;
        }
        i++;
      }
      out.push({ ...source, kind: 'list', ordered: isOrdered, start: isOrdered ? parseInt(first[2], 10) : 1, items });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoted: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoted.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push({ ...source, kind: 'quote', lines: quoted });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur || /^(#{1,6})\s+/.test(cur) || /^[-*+]\s+/.test(cur) || /^\d+[.)]\s+/.test(cur) || cur.startsWith('>')) break;
      if (isTableStart(lines, i)) break;
      para.push(lines[i]);
      i++;
    }
    if (para.length === 0) {
      // Unrecognised single line (e.g. a lone '|'): consume it so the loop always advances
      para.push(lines[i]);
      i++;
    }
    out.push({ ...source, kind: 'para', lines: para });
  }
  return out;
}
