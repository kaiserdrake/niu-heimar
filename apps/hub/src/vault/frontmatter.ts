import { isMap, isNode, isScalar, parseDocument } from 'yaml';

interface Entry {
  start: number;
  value: number;
  end: number;
}

export interface ParsedNote {
  meta: Record<string, unknown>;
  body: string;
  error?: string;
  header?: string;
  entries: Map<string, Entry>;
  bom: string;
  newline: string;
  tail: string;
}

export function normalizeBody(markdown: string): string {
  return markdown.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
}

/** Only disk files have headers. An opening fence reserves the block even if YAML is incomplete. */
export function parseNote(raw: string): ParsedNote {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = raw.slice(bom.length);
  const note: ParsedNote = { meta: {}, entries: new Map(), bom, newline, tail: text, body: normalizeBody(text) };
  const open = /^---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!open) return note;
  const rest = text.slice(open[0].length);
  const close = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  // A Markdown rule followed by prose or a blank line is not a property block.
  if (close && (/^\r?\n/.test(rest) && !/^\s*(?:id|title|status|is_proposal|tags|aliases):/m.test(rest.slice(0, close.index))
      || !rest.slice(0, close.index).includes(':') && /\S/.test(rest.slice(0, close.index)) && !rest.startsWith('#'))) return note;
  note.tail = close ? rest.slice(close.index + close[0].length) : '';
  note.body = normalizeBody(note.tail);
  if (!close) return { ...note, error: 'Unclosed YAML header' };
  const header = note.header = rest.slice(0, close.index);
  try {
    const doc = parseDocument(header, { prettyErrors: false });
    if (doc.errors.length) throw doc.errors[0];
    if (!doc.contents) return note;
    if (!isMap(doc.contents) || doc.contents.flow) throw Error('Expected YAML property lines');
    const meta = doc.toJS({ maxAliasCount: 0 });
    for (const { key, value } of doc.contents.items) {
      if (!isScalar(key) || typeof key.value !== 'string' || !key.range || !isNode(value) || !value.range)
        throw Error('Expected a text property name and value');
      const item = meta[key.value];
      if ((Array.isArray(item) ? item : [item]).some(v => v !== null && typeof v === 'object'))
        throw Error('Nested YAML properties are unsupported');
      note.entries.set(key.value, { start: key.range[0], value: value.range[0], end: value.range[1] });
    }
    note.meta = meta;
  } catch (err) {
    note.error = (err as Error).message;
  }
  return note;
}

export function tagsOf(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return [...new Set(items.flatMap(v => String(v ?? '').split(/[,\s]+/)).filter(Boolean))];
}

export function aliasesOf(value: unknown, title: string): string[] {
  const items = Array.isArray(value) ? value : [value];
  return [...new Set([...items.map(v => String(v ?? '').trim()).filter(Boolean), title])];
}

/** Use YAML source offsets so untouched properties keep their spelling, whitespace and comments. */
function writeHeader(note: ParsedNote, fields: Record<string, unknown>): string {
  if (note.error) throw Error(note.error);
  const nl = note.newline;
  let header = note.header ?? '';
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const [key, value] of Object.entries(fields)) {
    const entry = note.entries.get(key);
    if (JSON.stringify(note.meta[key]) === JSON.stringify(value)) continue;
    const remove = value == null;
    if (!entry) {
      if (!remove) header += key + ': ' + JSON.stringify(value) + nl;
      continue;
    }
    const { start, end } = entry;
    const original = header.slice(entry.value, end);
    if (remove && !original.includes('\n') && header.startsWith(nl, end)) {
      edits.push({ start, end: end + nl.length, text: '' });
      continue;
    }
    // Appending the title to a block list can retain each item's own comment.
    const old = note.meta[key];
    if (Array.isArray(old) && Array.isArray(value) && original.startsWith('-') &&
        value.length === old.length + 1 && old.every((v, i) => v === value[i])) {
      const indent = header.slice(header.lastIndexOf('\n', entry.value - 1) + 1, entry.value);
      edits.push({ start: end, end, text: indent + '- ' + JSON.stringify(value.at(-1)) + nl });
      continue;
    }
    const comments = original.split(/\r?\n/).flatMap(line => line.match(/(?:^|\s)(#.*)$/)?.[1] ?? []);
    let replacement = remove ? '' : JSON.stringify(value);
    if (!remove && header[entry.value - 1] === ':') replacement = ' ' + replacement;
    if (comments.length && original.includes(nl)) replacement += nl + comments.join(nl);
    if (!remove && original.startsWith('- ') && header[entry.value - 1] === '\n') replacement = '  ' + replacement;
    if (original.endsWith('\n')) replacement += nl;
    edits.push({ start: remove ? start : entry.value, end, text: replacement });
  }
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    header = header.slice(0, edit.start) + edit.text + header.slice(edit.end);
  }
  return note.bom + '---' + nl + header + '---' + nl;
}

export function buildNote(fields: Array<[string, unknown]>, body: string, previous = parseNote('')): string {
  const text = normalizeBody(body).replace(/\n/g, previous.newline);
  return writeHeader(previous, Object.fromEntries(fields)) + (text ? previous.newline + text + previous.newline : '');
}

export function patchLocation(raw: string, id: string, domain: string, proposal: boolean): string {
  return patchFields(raw, { id, folder: undefined, domain, is_proposal: proposal });
}

export function patchFields(raw: string, fields: Record<string, unknown>, note = parseNote(raw)): string {
  if (note.error) return raw;
  return writeHeader(note, fields) + note.tail;
}
