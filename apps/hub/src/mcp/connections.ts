import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { blockedInWork, mcpSlug } from '../guard.js';
import type { McpConnection } from '../types.js';
import { resolveMcpName } from './builtins.js';

export class InvalidConnection extends Error {
  readonly statusCode = 400;
}

export function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) throw new InvalidConnection('Unexpected MCP fields');
  return value as Record<string, unknown>;
}

export function writeJson(file: string, data: unknown) {
  const tmp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Legacy command lines only. Parse quoting and escapes without expansion or a shell.
function splitCommand(line: string) {
  const words: string[] = [];
  let quote = '', word = '', started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (!quote && /[ \t]/.test(ch)) {
      if (started) words.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (ch === quote) quote = '';
    else if (!quote && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '\\' && quote !== "'") {
      if (++i === line.length) throw new InvalidConnection('Trailing escape in MCP command');
      if (quote && !/["\\$`]/.test(line[i])) word += '\\';
      word += line[i];
    } else {
      if ((!quote && /[|;&<>()]/.test(ch)) || (quote !== "'" && (ch === '`' || line.startsWith('$(', i))))
        throw new InvalidConnection('Shell operators are not allowed in MCP commands');
      word += ch;
    }
  }
  if (quote || /[\r\n]/.test(line)) throw new InvalidConnection('Invalid MCP command line');
  if (started) words.push(word);
  return words;
}

export function validKey(group: 'env' | 'headers', key: string) {
  return !Object.hasOwn(Object.prototype, key) && (group === 'env'
    ? /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) : /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key));
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || v.includes('\0')))
    throw new InvalidConnection('Expected an array of strings');
  return value;
}

function keys(value: unknown, group: 'env' | 'headers') {
  const list = strings(value);
  const unique = new Set(list.map(k => group === 'headers' ? k.toLowerCase() : k));
  if (unique.size !== list.length || list.some(k => !validKey(group, k)))
    throw new InvalidConnection('Invalid or duplicate MCP key');
  return list;
}

const settings = ['description', 'url', 'command', 'args', 'envKeys', 'headerKeys', 'workAllowed'];
export const createFields = ['name', 'transport', ...settings];
export const patchFields = ['enabled', ...settings];

export function connection(input: Record<string, unknown>, legacy = false): McpConnection {
  const { id, name, transport, description = '', enabled, workAllowed, createdAt } = input;
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || Object.hasOwn(Object.prototype, id) ||
      typeof name !== 'string' || !name.trim() || resolveMcpName(name.trim().toLowerCase()) ||
      typeof description !== 'string' || typeof enabled !== 'boolean' || typeof workAllowed !== 'boolean' ||
      typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) ||
      (transport !== 'http' && transport !== 'stdio')) throw new InvalidConnection('Invalid MCP metadata or reserved name');
  const result: McpConnection = { id, name: name.trim(), description, transport, enabled, workAllowed, createdAt };
  if (blockedInWork(result)) {
    if (workAllowed && !legacy) throw new InvalidConnection('MCP is blocked in WORK');
    result.workAllowed = false;
  }
  if (transport === 'http') {
    const url = input.url ?? (legacy ? input.command : undefined);
    if (typeof url !== 'string' || !/^https?:\/\/[^/\s]/i.test(url) || /[\s\\]/.test(url) ||
        !URL.canParse(url) || new URL(url).username || new URL(url).password ||
        (input.command !== undefined && !(legacy && input.url === undefined)) ||
        input.args !== undefined || input.envKeys !== undefined)
      throw new InvalidConnection('HTTP requires an http(s) URL without credentials and optional headerKeys');
    result.url = url;
    if (input.headerKeys !== undefined) result.headerKeys = keys(input.headerKeys, 'headers');
  } else {
    if (typeof input.command !== 'string' || input.url !== undefined || input.headerKeys !== undefined)
      throw new InvalidConnection('Stdio requires a command and optional args and envKeys');
    let command = input.command;
    let args = input.args;
    if (legacy && args === undefined) {
      const words = splitCommand(command);
      command = words[0];
      args = words.slice(1);
    }
    if (!command || /[\s\0|;&<>()$`"'\\]/.test(command) || command.includes('://'))
      throw new InvalidConnection('Provide one executable and separate arguments');
    result.command = command;
    result.args = strings(args === undefined ? [] : args);
    if (input.envKeys !== undefined) result.envKeys = keys(input.envKeys, 'env');
  }
  return result;
}

export function newId(name: unknown, current: McpConnection[], reserved: Set<string>) {
  if (typeof name !== 'string') throw new InvalidConnection('Missing MCP name');
  const slug = mcpSlug(name) || 'mcp';
  if (resolveMcpName(slug) || Object.hasOwn(Object.prototype, slug)) throw new InvalidConnection('Reserved MCP name');
  let id = slug;
  for (let n = 2; reserved.has(id) || current.some(c => c.id === id); n++) id = slug + '-' + n;
  return id;
}

// Keep rejected rows out of the runtime registry, including GET responses.
// Re-read them on writes so a mixed legacy file survives unrelated edits.
function readRegistry(source: string, warn?: (message: string) => void) {
  const raw = fields(JSON.parse(fs.readFileSync(source, 'utf8')), ['servers']);
  if (!Array.isArray(raw.servers)) throw new InvalidConnection('Invalid MCP registry');
  const servers: McpConnection[] = [];
  const skipped: unknown[] = [];
  const reserved = new Set<string>();
  const counts = new Map<string, number>();
  for (const row of raw.servers) {
    if (typeof row?.id === 'string') counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  }
  for (const [index, row] of raw.servers.entries()) {
    if (typeof row?.id === 'string' && resolveMcpName(row.id)) continue;
    try {
      const data = fields(row, [...createFields, 'id', 'enabled', 'scope', 'createdAt']);
      const item = connection({ enabled: true, workAllowed: false, createdAt: new Date().toISOString(), ...data }, true);
      if (counts.get(item.id) !== 1) throw new InvalidConnection('Duplicate MCP id');
      servers.push(item);
    } catch {
      // Neither JSON parse errors nor legacy field values are safe to log.
      warn?.(`Skipping invalid MCP registry entry at index ${index}. Original entry retained.`);
      skipped.push(row);
      if (typeof row?.id === 'string') reserved.add(row.id);
    }
  }
  return { servers, skipped, reserved, original: raw.servers };
}

function registryPath(dir: string) {
  const file = path.join(dir, 'mcps.json');
  return fs.existsSync(file) ? file : path.join(dir, 'mcps.example.json');
}

export function loadConnections(dir: string, warn: (message: string) => void = console.warn): McpConnection[] {
  const source = registryPath(dir);
  let registry;
  try {
    registry = readRegistry(source, warn);
  } catch {
    warn('Cannot read MCP registry. Connections are unavailable until the file is repaired.');
    return [];
  }
  const { servers, skipped, original } = registry;
  if (!skipped.length && source === path.join(dir, 'mcps.json') &&
      JSON.stringify(original) !== JSON.stringify(servers)) {
    try { writeJson(source, { servers }); }
    catch { warn('Could not persist MCP migration. Using validated connections in memory.'); }
  }
  return servers;
}

export function preservedEntries(dir: string) {
  const source = registryPath(dir);
  if (!fs.existsSync(source)) return { skipped: [], reserved: new Set<string>() };
  try {
    const { skipped, reserved } = readRegistry(source);
    return { skipped, reserved };
  } catch {
    throw new InvalidConnection('Repair the unreadable MCP registry before making changes');
  }
}
