/** Minimal, tolerant YAML-frontmatter handling: enough for flat keys and simple lists. */

export interface ParsedNote {
  meta: Record<string, unknown>;
  /** Text after the frontmatter, without leading blank lines or trailing whitespace. */
  body: string;
  /** Raw header text per key (including continuation lines), in file order. */
  entries: Array<{ key: string; text: string }>;
}

function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  return raw;
}

function parseValue(raw: string): unknown {
  const value = raw.trim();
  if (value === '' || value === 'null' || value === '~') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('[') && value.endsWith(']')) {
    try {
      return JSON.parse(value);
    } catch {
      return value
        .slice(1, -1)
        .split(',')
        .map((item) => unquote(item.trim()))
        .filter(Boolean);
    }
  }
  return unquote(value);
}

const KEY = String.raw`[\p{L}\p{N}_.-]+(?: [\p{L}\p{N}_.-]+){0,2}`;
const KEY_LINE = new RegExp(`^(${KEY}):(?:\\s+(.*))?$`, 'u');

/**
 * Markdown may open with a `---` rule, so a block only counts as a header when it starts with a
 * `key: value` line and holds nothing but YAML-looking lines.
 */
function isHeader(lines: string[]): boolean {
  return KEY_LINE.test(lines[0] ?? '') && lines.every((l) => !l.trim() || /^(\s|-(\s|$)|#)/.test(l) || KEY_LINE.test(l));
}

/** For text read from disk only: editor and CouchDB bodies are never parsed for a header. */
export function parseNote(raw: string): ParsedNote {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?\n)??---[ \t]*(?:\n|$)/.exec(text);
  const header = match ? (match[1] ?? '').replace(/\n$/, '').split('\n') : [];
  if (!match || !isHeader(header)) return { meta: {}, body: normalizeBody(text), entries: [] };

  const meta: Record<string, unknown> = {};
  const entries: ParsedNote['entries'] = [];
  for (const line of header) {
    const kv = KEY_LINE.exec(line);
    if (kv) {
      entries.push({ key: kv[1], text: line });
      meta[kv[1]] = parseValue(kv[2] ?? '');
      continue;
    }
    const last = entries[entries.length - 1];
    if (!last || !line.trim()) continue;
    last.text += `\n${line}`;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      const list = Array.isArray(meta[last.key]) ? (meta[last.key] as unknown[]) : [];
      list.push(unquote(item[1].trim()));
      meta[last.key] = list;
    }
  }
  return { meta, body: normalizeBody(text.slice(match[0].length)), entries };
}

/** Line endings and surrounding blank lines only; the text itself is never interpreted. */
export function normalizeBody(markdown: string): string {
  return markdown.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
}

/**
 * Canonical file content. `fields` are written first in the given order; other keys that were
 * already in the file (session_id, custom keys, …) are kept verbatim.
 */
export function buildNote(fields: Array<[string, unknown]>, body: string, previous?: ParsedNote): string {
  const known = new Set(fields.map(([key]) => key));
  const lines = fields
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${value === null ? 'null' : JSON.stringify(value)}`);
  for (const entry of previous?.entries ?? []) {
    if (!known.has(entry.key)) lines.push(entry.text);
  }
  const text = body.replace(/\r\n/g, '\n').trimEnd();
  return `${['---', ...lines, '---', '', text].join('\n').trimEnd()}\n`;
}

/** Changes one existing header line and nothing else. Returns the input when the key is absent. */
export function patchHeaderLine(raw: string, key: string, value: string): string {
  const end = raw.indexOf('\n---', 3);
  if (!/^\uFEFF?---/.test(raw) || end === -1) return raw;
  const header = raw.slice(0, end).replace(new RegExp(`^(${key}:)[^\\r\\n]*`, 'gm'), `$1 ${JSON.stringify(value)}`);
  return header + raw.slice(end);
}

/** Keep hand-written fields and body bytes intact, including for headerless notes. */
export function patchLocation(raw: string, id: string, folder: string, domain: string, proposal: boolean): string {
  const { meta, entries } = parseNote(raw);
  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const missing: string[] = [];
  for (const [key, value] of Object.entries({ id, folder, domain, is_proposal: proposal })) {
    if (!Object.hasOwn(meta, key)) missing.push(`${key}: ${JSON.stringify(value)}`);
    else if (typeof value === 'string' && meta[key] !== value) raw = patchHeaderLine(raw, key, value);
  }
  if (!missing.length) return raw;
  const lines = missing.join(newline) + newline;
  if (entries.length) return raw.replace(/^(\uFEFF?---\r?\n)/, '$1' + lines);
  return raw.replace(/^\uFEFF?/, (bom) => bom + '---' + newline + lines + '---' + newline);
}
