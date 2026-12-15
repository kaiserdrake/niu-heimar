import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DomainName, UiPluginConfig } from './types.js';

export const BUILTIN_PLUGIN_IDS: readonly string[] = ['annotateimg'];
const domains: DomainName[] = ['PERSONAL', 'EXTRAS', 'WORK'];
const defaults = domains.filter(d => d !== 'WORK');
type State = { enabled?: boolean; domains?: DomainName[]; allowedInWork?: boolean; allowSiteStorage?: boolean };
type Manifest = {
  id: string; name: string; version: string; apiVersion: number; domains: DomainName[];
  capabilities: ['panels:alert']; panels: [{ id: string; type: 'iframe'; url: string }];
};
type Config = { plugins: Manifest[]; state: Record<string, State> };
type Fields = Record<string, unknown>;
const fields = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (v: Fields, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,99}$/.test(id) && !Object.hasOwn(Object.prototype, id);
const validName = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.trim().length <= 80 && !/[\x00-\x1f]/.test(v);
const validDomains = (v: unknown): v is DomainName[] => Array.isArray(v) && v.every(d => domains.includes(d)) && new Set(v).size === v.length;
const stateKeys = ['enabled', 'domains', 'allowedInWork', 'allowSiteStorage'];

function validState(v: unknown): v is State {
  return fields(v) && only(v, stateKeys) && Object.entries(v).every(([k, value]) =>
    k === 'domains' ? validDomains(value) : typeof value === 'boolean');
}

function site(value: unknown, hosts: string[]) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, '');
    if (!host || url.username || url.password || hosts.includes(host)) return;
    return url.href;
  } catch { return; }
}

function manifest(id: string, name: string, url: string, selected: DomainName[]): Manifest {
  return { id, name: name.trim(), version: '1.0.0', apiVersion: 1, domains: selected,
    capabilities: ['panels:alert'], panels: [{ id, type: 'iframe', url }] };
}

function saved(entry: unknown): Manifest | undefined {
  if (!fields(entry) || !validId(entry.id) || BUILTIN_PLUGIN_IDS.includes(entry.id)) return;
  if (entry.kind === 'iframe') {
    // The old form set allowInWorkDomain automatically. Require a fresh opt-in.
    const legacy: Partial<UiPluginConfig> = entry;
    const url = site(legacy.url, []);
    if (url && validName(legacy.title)) return manifest(entry.id, legacy.title, url, defaults);
    return;
  }
  if (!only(entry, ['id','name','version','apiVersion','domains','capabilities','panels']) ||
      !validName(entry.name) || !validDomains(entry.domains) ||
      typeof entry.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(entry.version) ||
      typeof entry.apiVersion !== 'number' || !Number.isSafeInteger(entry.apiVersion) || entry.apiVersion < 1 ||
      !Array.isArray(entry.capabilities) || entry.capabilities.length !== 1 || entry.capabilities[0] !== 'panels:alert' ||
      !Array.isArray(entry.panels) || entry.panels.length !== 1) return;
  const panel: unknown = entry.panels[0];
  if (!fields(panel) || !only(panel, ['id','type','url']) || !validId(panel.id) || panel.type !== 'iframe') return;
  const url = site(panel.url, []);
  if (!url) return;
  const result = manifest(entry.id, entry.name, url, entry.domains);
  result.panels[0].id = panel.id;
  result.version = entry.version;
  result.apiVersion = entry.apiVersion;
  return result;
}

function restrictWork(plugin: Manifest, state: State) {
  if (!state.allowedInWork) {
    plugin.domains = plugin.domains.filter(d => d !== 'WORK');
    if (state.domains) state.domains = state.domains.filter(d => d !== 'WORK');
  }
}

export function registerPluginRoutes(app: FastifyInstance, configDir: string) {
  const file = path.join(configDir, 'plugins.json');
  const template = path.join(configDir, 'plugins.example.json');
  function hosts(req: FastifyRequest) {
    const names = [req.hostname, req.socket.localAddress];
    if (URL.canParse('http://' + req.hostname)) names.push(new URL('http://' + req.hostname).hostname);
    if (req.socket.localAddress?.includes(':')) names.push('[' + req.socket.localAddress + ']');
    if (req.headers.origin && URL.canParse(req.headers.origin)) names.push(new URL(req.headers.origin).hostname);
    return names.map(n => n?.toLowerCase().replace(/\.$/, '') ?? '');
  }

  // Filter the response separately so a change made through one hub alias
  // cannot erase a plugin that is valid when accessed through another alias.
  function visible(req: FastifyRequest, config: Config): Config {
    const blocked = hosts(req);
    const plugins = config.plugins.filter(p => site(p.panels[0].url, blocked));
    const state = Object.fromEntries(Object.entries(config.state).filter(([id]) =>
      BUILTIN_PLUGIN_IDS.includes(id) || plugins.some(p => p.id === id)));
    return { plugins, state };
  }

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
    for (const entry of raw.plugins) {
      const plugin = saved(entry);
      if (plugin && !config.plugins.some(p => p.id === plugin.id)) config.plugins.push(plugin);
    }
    if (fields(raw.state)) {
      for (const [id, value] of Object.entries(raw.state)) {
        if (validId(id) && validState(value) && (BUILTIN_PLUGIN_IDS.includes(id) || config.plugins.some(p => p.id === id))) {
          config.state[id] = value;
        }
      }
    }
    for (const plugin of config.plugins) restrictWork(plugin, config.state[plugin.id] ?? {});
    return config;
  }

  function write(req: FastifyRequest, config: Config) {
    const tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    return visible(req, config);
  }

  app.get('/api/plugins', async req => visible(req, read()));
  app.post('/api/plugins', async (req, reply) => {
    const form = req.body;
    if (!fields(form) || !only(form, ['name','url','domains','allowedInWork','allowSiteStorage']) || !validName(form.name)) {
      return reply.code(400).send({ error: 'Expected URL plugin fields and a name of 1–80 characters' });
    }
    const { name, url, ...state } = form;
    const href = site(url, hosts(req));
    if (!href) return reply.code(400).send({ error: 'Use an external HTTP(S) URL without credentials' });
    if (!validState(state)) return reply.code(400).send({ error: 'Invalid domains or permissions' });
    const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plugin';
    if (!validId(base) || BUILTIN_PLUGIN_IDS.includes(base)) return reply.code(400).send({ error: 'Reserved plugin name' });
    const config = read(true);
    let id = base;
    for (let n = 2; config.plugins.some(p => p.id === id) || BUILTIN_PLUGIN_IDS.includes(id); n++) id = base + '-' + n;
    const plugin = manifest(id, name, href, state.domains ?? (state.allowedInWork ? domains : defaults));
    config.state[id] = { allowedInWork: state.allowedInWork ?? false, allowSiteStorage: state.allowSiteStorage ?? false };
    restrictWork(plugin, config.state[id]);
    config.plugins.push(plugin);
    return write(req, config);
  });

  app.patch<{ Params: { id: string } }>('/api/plugins/:id', async (req, reply) => {
    const { id } = req.params;
    const config = read(true);
    const plugin = config.plugins.find(p => p.id === id);
    if (plugin ? !site(plugin.panels[0].url, hosts(req)) : !BUILTIN_PLUGIN_IDS.includes(id)) return reply.code(404).send({ error: 'Unknown plugin' });
    if (!validState(req.body) || !Object.keys(req.body).length) return reply.code(400).send({ error: 'Invalid plugin state' });
    const state = config.state[id] = { ...config.state[id], ...req.body };
    if (plugin) {
      if (req.body.allowedInWork && !req.body.domains) state.domains = [...new Set<DomainName>([...(state.domains ?? plugin.domains), 'WORK'])];
      restrictWork(plugin, state);
    }
    return write(req, config);
  });

  app.delete<{ Params: { id: string } }>('/api/plugins/:id', async (req, reply) => {
    const { id } = req.params;
    const config = read(true);
    const index = config.plugins.findIndex(p => p.id === id);
    if (index < 0 || !site(config.plugins[index].panels[0].url, hosts(req))) return reply.code(404).send({ error: 'User plugin not found' });
    config.plugins.splice(index, 1);
    delete config.state[id];
    return write(req, config);
  });
}
