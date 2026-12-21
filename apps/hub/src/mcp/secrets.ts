import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpConnection } from '../types.js';
import { fields, InvalidConnection, validKey, writeJson } from './connections.js';

type Credentials = { env: Record<string, string>; headers: Record<string, string> };
type Store = Record<string, Credentials>;
const groups = ['env', 'headers'] as const;

export class McpSecrets {
  constructor(private file = path.join(os.homedir(), '.config/niu-heimar/mcp-secrets.json')) {}

  private read(): Store {
    if (!fs.existsSync(this.file)) return {};
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
      return data;
    } catch { throw new Error('Cannot read MCP secret store'); }
  }

  private save(data: Store) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeJson(this.file, data);
  }

  credentials(c: McpConnection): Credentials {
    const stored = this.read()[c.id];
    const values = (group: keyof Credentials, keys: string[] = []) => Object.fromEntries(keys.map(key => {
      const value = stored?.[group]?.[key];
      if (typeof value !== 'string') throw new Error('Missing MCP credential');
      return [key, value];
    }));
    return { env: values('env', c.envKeys), headers: values('headers', c.headerKeys) };
  }

  describe(connections: McpConnection[]) {
    const data = this.read();
    return connections.map(c => {
      const status = (group: keyof Credentials, keys: string[] = []) =>
        keys.map(key => ({ key, hasSecret: Object.hasOwn(data[c.id]?.[group] ?? {}, key) }));
      return { ...c, secrets: { env: status('env', c.envKeys), headers: status('headers', c.headerKeys) } };
    });
  }

  update(c: McpConnection, body: unknown) {
    const patch = fields(body, c.transport === 'stdio' ? ['env'] : ['headers']);
    const data = this.read();
    const stored = data[c.id] ??= { env: {}, headers: {} };
    const next = { ...c };
    for (const group of groups) {
      if (!(group in patch)) continue;
      const values = patch[group];
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw new InvalidConnection('Invalid secret map');
      const field = group === 'env' ? 'envKeys' : 'headerKeys';
      const names = new Set(c[field]);
      for (const [key, value] of Object.entries(values)) {
        if (!validKey(group, key) || (value !== null && (typeof value !== 'string' ||
            value.includes('\0') || (group === 'headers' && /[\r\n]/.test(value)))))
          throw new InvalidConnection('Invalid MCP secret');
        if (value === null) {
          delete stored[group][key];
          names.delete(key);
        } else {
          stored[group][key] = value;
          names.add(key);
        }
      }
      next[field] = [...names];
    }
    return { next, save: () => this.save(data) };
  }

  prune(id: string, keep?: McpConnection) {
    const data = this.read();
    const stored = data[id];
    if (!stored) return;
    if (!keep) delete data[id];
    else for (const group of groups) {
      const keys = group === 'env' ? keep.envKeys : keep.headerKeys;
      for (const key of Object.keys(stored[group])) if (!keys?.includes(key)) delete stored[group][key];
    }
    this.save(data);
  }
}
