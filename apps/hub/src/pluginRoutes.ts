import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DomainName } from './types.js';

export const BUILTIN_PLUGIN_IDS: readonly string[] = ['annotateimg'];
const domains: DomainName[] = ['PERSONAL', 'EXTRAS', 'WORK'];
type State = { enabled?: boolean; domains?: DomainName[]; allowedInWork?: boolean };
type Config = { plugins: []; state: Record<string, State> };
type Fields = Record<string, unknown>;
const fields = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (v: Fields, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
const validDomains = (v: unknown): v is DomainName[] => Array.isArray(v) && v.every(d => domains.includes(d)) && new Set(v).size === v.length;
const stateKeys = ['enabled', 'domains', 'allowedInWork'];

function validState(v: unknown): v is State {
  return fields(v) && only(v, stateKeys) && Object.entries(v).every(([k, value]) =>
    k === 'domains' ? validDomains(value) : typeof value === 'boolean');
}

export function registerPluginRoutes(app: FastifyInstance, configDir: string) {
  const file = path.join(configDir, 'plugins.json');
  const template = path.join(configDir, 'plugins.example.json');

  function read(writing = false): Config {
    const config: Config = { plugins: [], state: Object.create(null) };
    const source = fs.existsSync(file) ? file : template;
    if (!fs.existsSync(source)) return config;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(source, 'utf8')); } catch {
      if (writing) throw new Error('Cannot update unreadable plugins configuration');
      return config;
    }
    if (!fields(raw) || !Array.isArray(raw.plugins)) {
      if (writing) throw new Error('Invalid plugins configuration');
      return config;
    }
    // Saved manifests were external panels. Only bundled plugins have state now.
    if (fields(raw.state)) {
      for (const id of BUILTIN_PLUGIN_IDS) {
        const value = raw.state[id];
        if (!fields(value)) continue;
        const { allowSiteStorage: _obsolete, ...state } = value;
        if (validState(state) && Object.keys(state).length) config.state[id] = state;
      }
    }
    return config;
  }

  function write(config: Config) {
    const tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    return config;
  }

  app.get('/api/plugins', async () => read());

  app.patch<{ Params: { id: string } }>('/api/plugins/:id', async (req, reply) => {
    const { id } = req.params;
    if (!BUILTIN_PLUGIN_IDS.includes(id)) return reply.code(404).send({ error: 'Unknown plugin' });
    if (!validState(req.body) || !Object.keys(req.body).length) return reply.code(400).send({ error: 'Invalid plugin state' });
    const config = read(true);
    config.state[id] = { ...config.state[id], ...req.body };
    return write(config);
  });
}
