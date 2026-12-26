import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { homedir, hostname } from 'node:os';
import type { IncomingHttpHeaders } from 'node:http';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { buildHcEnv, type HcStreamEvent } from './herdr.js';
import { move, presetToTree, resize, split, validate, type PtyNode, type PtyPreset, type PtySession } from './ptyLayout.js';
import { PtySessions, addTab, fail, isPty, missing, newId, panes, pending, slug,
  type Edit, type PtyBridge } from './ptySessions.js';

/**
 * With the request headers, the origin must also be the address the request was sent to, port included:
 * ports do not make a site cross-site, so the pairing cookie follows any local web app. Without them only
 * the host name is checked, which is enough only behind the hub-wide CORS hook.
 */
export function allowedOrigin(origin?: string, headers?: IncomingHttpHeaders) {
  if (!origin) return true;
  // Sandboxed frames send "null". A NIU_PUBLIC_URL without a web origin must not admit them.
  if (origin === 'null') return false;
  try {
    if (process.env.NIU_PUBLIC_URL && new URL(process.env.NIU_PUBLIC_URL).origin === origin) return true;
  } catch { /* Ignore an invalid public URL. */ }
  try {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) return false;
    const hosts = ['127.0.0.1', '[::1]', 'localhost', hostname(),
      process.env.WEB_HOST, ...(process.env.VITE_ALLOWED_HOSTS ?? '').split(',')];
    if (['0.0.0.0', '[::]'].includes(url.hostname) ||
        !hosts.some(host => host?.trim().toLowerCase() === url.hostname)) return false;
    if (!headers) return true;
    // A proxy that rewrites Host names the browser's address in X-Forwarded-Host.
    return [headers.host, String(headers['x-forwarded-host'] ?? '').split(',')[0]].some(sent => {
      try { return !!sent && new URL(url.protocol + '//' + sent.trim()).host === url.host; }
      catch { return false; }
    });
  } catch { return false; }
}

function bad(): never { return fail(400, 'Invalid PTY request'); }
function text(value: unknown, max = 80): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) bad();
  return value.trim();
}
function cwd(value: unknown) {
  const dir = text(value, 4096);
  if (dir === '~') return homedir();
  if (dir.startsWith('~/')) return path.join(homedir(), dir.slice(2));
  return path.isAbsolute(dir) ? dir : bad();
}
function preset(value: unknown): PtyPreset {
  switch (value) {
    case 'single': case 'split-h': case 'split-v': case 'lead-stack': case 'grid-2x2': return value;
    default: return bad();
  }
}
function sizeOf(value: unknown) {
  const { cols, rows } = value as { cols?: number; rows?: number } ?? {};
  if (!cols || !rows || ![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 65535)) return;
  return { cols, rows };
}
function reorder<T>(items: T[], item: T, index: unknown) {
  if (index === undefined) return;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= items.length) bad();
  items.splice(items.indexOf(item), 1);
  items.splice(index, 0, item);
}
function layout<T>(fn: () => T) {
  try { return fn(); } catch { return bad(); }
}
// Copy only layout fields. Never persist arbitrary JSON supplied with a tree.
function tree(root: PtyNode, depth = 0): PtyNode {
  if (depth > 64) bad();
  const weight = root.weight === undefined ? {} : { weight: root.weight };
  if ('terminal' in root) return { ...weight, terminal: root.terminal, ...(root.title ? { title: text(root.title) } : {}) };
  return { ...weight, type: root.type, children: root.children.map(n => tree(n, depth + 1)) };
}

type Body = Record<string, unknown>;
function mutation(route: string, id: string, b: Body): Edit {
  return sessions => {
    const sessionById = (sid: unknown) => sessions.find(s => s.id === sid) ?? missing();
    const tabs = sessions.flatMap(session => session.tabs.map(tab => ({ session, tab })));
    const tabById = (tid: unknown) => tabs.find(x => x.tab.id === tid) ?? missing();
    const shell = (s: PtySession) => ({
      cwd: cwd(b.cwd === undefined ? s.cwd : b.cwd),
      size: b.size === undefined ? undefined : sizeOf(b.size) ?? bad(),
    });
    const direction = b.direction ?? 'row';
    if (direction !== 'row' && direction !== 'column') bad();
    const beside = b.beside === undefined ? undefined : text(b.beside);
    switch (route) {
      case 'POST adopt':
      case 'POST sessions':
      case 'POST sessions/:id/tabs':
      case 'POST sessions/:id/adopt': {
        let s: PtySession;
        const adopt = route.endsWith('adopt');
        const address = adopt ? text(b.address) : pending;
        if (adopt && !/^t[a-z0-9]+$/.test(address)) bad();
        if (route === 'POST sessions' || route === 'POST adopt') {
          const name = text(adopt ? b.name ?? address : b.name);
          s = { id: newId('pty'), name, slug: slug(name), cwd: cwd(b.cwd ?? homedir()),
            preset: preset(b.preset ?? 'split-h'), tabs: [] };
          sessions.push(s);
        } else s = sessionById(id);
        if (adopt && tabs.some(x => panes(x.tab.root).some(p => p.terminal === address))) missing();
        const tab = addTab(s, address, route.endsWith('/tabs') && b.name !== undefined ? text(b.name) : undefined);
        return { sessionId: s.id, tabId: tab.id, address, shell: adopt ? undefined : shell(s) };
      }
      case 'DELETE sessions/:id':
      case 'PATCH sessions/:id': {
        const s = sessionById(id);
        if (route.startsWith('DELETE')) sessions.splice(sessions.indexOf(s), 1);
        else {
          if (b.name !== undefined) s.name = text(b.name);
          if (b.preset !== undefined) s.preset = preset(b.preset);
          reorder(sessions, s, b.index);
        }
        return {};
      }
      case 'POST tabs/:id/terminals': {
        const { session, tab } = tabById(id);
        const anchor = beside ?? panes(tab.root).at(-1)!.terminal;
        tab.root = layout(() => split(tab.root, anchor, { terminal: pending }, direction));
        if (beside || b.direction) tab.preset = 'custom';
        else if (tab.preset !== 'custom') tab.root = presetToTree(tab.preset, tab.root);
        return { sessionId: session.id, tabId: id, shell: shell(session) };
      }
      case 'DELETE tabs/:id':
      case 'PATCH tabs/:id': {
        const { session, tab } = tabById(id);
        const target = b.sessionId === undefined ? session : sessionById(b.sessionId);
        if (route.startsWith('DELETE') || target !== session) session.tabs.splice(session.tabs.indexOf(tab), 1);
        if (route.startsWith('DELETE')) return {};
        if (target !== session) target.tabs.push(tab);
        reorder(target.tabs, tab, b.index);
        if (b.name !== undefined) tab.name = text(b.name);
        if (b.preset !== undefined) {
          tab.preset = preset(b.preset);
          tab.root = presetToTree(tab.preset, tab.root);
        }
        if (b.root !== undefined) {
          if (!validate(b.root, panes(tab.root).map(p => p.terminal))) bad();
          tab.root = tree(b.root);
          tab.preset = 'custom';
        }
        if (b.resize !== undefined) {
          const { path, weights } = b.resize as { path: number[]; weights: number[] } ?? {};
          if (!Array.isArray(path) || !Array.isArray(weights)) bad();
          tab.root = layout(() => resize(tab.root, path, weights));
          tab.preset = 'custom';
        }
        return { sessionId: target.id, tabId: id };
      }
      case 'DELETE terminals/:id':
      case 'PATCH terminals/:id': {
        const { session, tab } = tabs.find(x => panes(x.tab.root).some(p => p.terminal === id)) ?? missing();
        const leaf = panes(tab.root).find(p => p.terminal === id)!;
        if (b.title !== undefined) {
          if (b.title === '') delete leaf.title;
          else leaf.title = text(b.title);
        }
        const remove = route.startsWith('DELETE');
        if (!remove && b.tabId === undefined && b.sessionId === undefined && !beside) return {};
        const dest = remove ? undefined : b.tabId !== undefined ? tabById(b.tabId) :
          b.sessionId === undefined ? { session, tab } : undefined;
        const target = dest?.session ?? (remove ? session : sessionById(b.sessionId));
        if (dest && b.sessionId !== undefined && dest.session.id !== b.sessionId) bad();
        const moved = layout(() => move(tab.root, id, dest?.tab.root ?? null, beside, direction));
        if (moved.source) tab.root = moved.source;
        else session.tabs.splice(session.tabs.indexOf(tab), 1);
        if (remove) return {};
        const to = dest?.tab ?? addTab(target, id);
        to.root = moved.destination;
        if (dest) to.preset = 'custom';
        return { sessionId: target.id, tabId: to.id, address: id };
      }
      default: return bad();
    }
  };
}

export function detachFilter(config: string) {
  const spec = /^\s*detach_key\s*=\s*("(?:\\.|[^"\\])*"|'[^']*')/m.exec(config)?.[1];
  const chord: string = !spec ? 'ctrl+\\' : spec.startsWith('"') ? JSON.parse(spec) : spec.slice(1, -1);
  // hc accepts control chords. Never turn an unsupported setting into a NUL filter.
  const match = /^ctrl\+([@-\x5f])$/i.exec(chord);
  const key = (match?.[1] ?? '\\').toLowerCase().charCodeAt(0);
  const byte = String.fromCharCode(key & 31);
  // hc also recognizes CSI u and modifyOtherKeys with Caps/Num lock bits.
  const mods = '(?:5|69|133|197)';
  const encoded = new RegExp('\\x1b\\[(?:' + key + '(?::[0-9:]*)?;' + mods +
    '(?::[12])?(?:;[0-9:]*)?u|27;' + mods + ';' + key + '~)', 'g');
  return (data: string) => data.replaceAll(byte, '').replace(encoded, '');
}

function configuredFilter() {
  const config = path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'herdr-core/config.toml');
  return detachFilter(fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : '');
}

type Client = Pick<import('node-pty').IPty, 'kill' | 'write' | 'resize' | 'onData' | 'onExit'>;
function spawnAttach(address: string, size: { cols: number; rows: number }): Client {
  const nodePty: typeof import('node-pty') = createRequire(import.meta.url)('node-pty');
  return nodePty.spawn(process.env.HERDR_BIN || 'hc', ['attach', '--history', '5000', address], {
    ...size, name: 'xterm-256color', cwd: homedir(),
    env: { ...buildHcEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
}

function attach(ws: WebSocket, address: string, deps: Dependencies, sessions: PtySessions) {
  let client: Client | undefined;
  let ended = false;
  let filter: (s: string) => string;
  const cleanup = () => {
    ended = true;
    const proc = client;
    client = undefined;
    proc?.kill();
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
  ws.on('message', raw => {
    if (ended) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      if (msg?.type === 'input' && typeof msg.data === 'string') return client?.write(filter(msg.data));
      if (msg?.type !== 'resize') return;
      const size = sizeOf(msg);
      if (!size) return;
      if (client) return client.resize(size.cols, size.rows);
      if (deps.blocked()) return ws.close(1008, 'PTY blocked');
      filter = configuredFilter();
      client = (deps.spawn ?? spawnAttach)(address, size);
      client.onData(data => {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'data', data }));
      });
      client.onExit(async ({ exitCode }) => {
        ended = true;
        client = undefined;
        if (ws.readyState !== 1) return;
        try {
          const term = await deps.bridge.getTerminal(address, { timeout: 5000, inspectPrompt: false });
          if (ws.readyState !== 1) return;
          if (term?.state === 'finished' && term.address === address && isPty(term) && !Object.hasOwn(term.labels, 'session')) {
            ws.send(JSON.stringify({ type: 'exit', exitCode: term.exit_code ?? exitCode }));
            void sessions.request().catch(() => deps.changed());
          }
          ws.close();
        } catch { ws.close(1011, 'PTY exit check failed'); }
      });
    } catch { ws.close(1011, 'PTY attach failed'); }
  });
}

export function requireSessionAgent<T extends { herdr_id: string | null }>(nodes: T[], address: string) {
  return nodes.find(node => node.herdr_id === address) ?? fail(404, 'Agent not found');
}

interface Dependencies {
  spawn?: typeof spawnAttach;
  bridge: PtyBridge;
  isAgent: (address: string) => boolean;
  blocked: () => boolean;
  changed: () => void;
}

export function registerPtyRoutes(app: FastifyInstance, deps: Dependencies,
    injected?: PtySessions) {
  const { bridge, blocked } = deps;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      deps.changed();
    }, 500);
  };
  app.addHook('onClose', async () => clearTimeout(timer));
  const sessions = injected ?? new PtySessions(bridge, changed, blocked, deps.isAgent);
  // Run before websocket upgrade, just like the pairing hook.
  app.addHook('preHandler', async (req, reply) => {
    const route = req.routeOptions.url ?? '';
    const stage = route === '/api/hc/:herdrId/stage';
    if (!stage && route !== '/ws/hc/:herdrId' &&
        !(route === '/api/sessions/:id/agents/:herdrId' && req.method === 'DELETE') &&
        !['/api/sessions/:id/agents/:herdrId/keys', '/api/sessions/:id/agents/:herdrId/interrupt'].includes(route)) return;
    const { herdrId } = req.params as { herdrId: string };
    if (herdrId.startsWith('-')) return reply.code(404).send({ error: 'Unknown terminal' });
    const t = await bridge.getTerminal(herdrId, { timeout: 5000, inspectPrompt: false });
    if (stage) {
      if (!t || t.address !== herdrId || t.state === 'finished') return missing();
      if (isPty(t) || (req.query as Body).pty === '1') {
        await sessions.checkTarget(herdrId);
        if (blocked()) fail(423, 'PTY input is blocked');
      }
      return;
    }
    if (t && isPty(t)) return reply.code(409).send({ error: 'Use the PTY page for this terminal' });
  });

  app.get('/api/pty/sessions', () => sessions.request());
  app.get('/api/pty/adoptable', async () => ({ terminals: await sessions.adoptable() }));

  const routes = {
    POST: ['adopt', 'sessions', 'sessions/:id/tabs', 'sessions/:id/adopt', 'tabs/:id/terminals'],
    PATCH: ['sessions/:id', 'tabs/:id', 'terminals/:id'],
    DELETE: ['sessions/:id', 'tabs/:id', 'terminals/:id'],
  } as const;
  for (const method of ['POST', 'PATCH', 'DELETE'] as const) for (const route of routes[method]) {
    app.route<{ Params: { id: string }; Body: Body }>({
      method, url: '/api/pty/' + route,
      async handler(req) {
        const body = req.body ?? {};
        if (method === 'POST' && blocked()) fail(423, 'PTY creation is blocked');
        const version = body.version;
        if (version !== undefined || route !== 'sessions') {
          if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) bad();
        }
        return sessions.request(version as number | undefined, mutation(method + ' ' + route, req.params.id, body));
      },
    });
  }
  type Target = { Params: { address: string } };

  // The explicit menu action bypasses attach's detach handling. Never pass
  // browser-supplied key names to hc, or widen the agent sendKeys allowlist.
  app.post<Target & { Body: { keys: string } }>('/api/pty/terminals/:address/keys', async req => {
    if (req.body?.keys !== 'ctrl+\\') bad();
    const { address } = req.params;
    await sessions.checkTarget(address);
    if (blocked()) fail(423, 'PTY input is blocked');
    try {
      await promisify(execFile)(process.env.HERDR_BIN || 'hc', ['keys', address, 'ctrl+\\'],
        { timeout: 5000, env: buildHcEnv() });
    } catch { fail(502, 'Could not send Ctrl+\\'); }
    return { ok: true };
  });

  app.get<Target>('/ws/pty/:address', {
    websocket: true,
    async preValidation(req, reply) {
      if (!allowedOrigin(req.headers.origin, req.headers)) return reply.code(403).send({ error: 'Origin denied' });
      if (blocked()) return reply.code(423).send({ error: 'PTY attach is blocked' });
      await sessions.checkTarget(req.params.address);
    },
  }, (ws, req) => attach(ws, req.params.address, { ...deps, changed }, sessions));

  // Existing hc events are the only subscription. Coalesce bursts during layout changes.
  const known = new Set<string>();
  const onEvent = (event: HcStreamEvent) => {
    if (event.type === 'snapshot') {
      if (!event.terminals) return;
      const hadPtys = known.size > 0;
      known.clear();
      for (const t of event.terminals) if (isPty(t)) known.add(t.address);
      if (hadPtys || known.size) changed();
      return;
    }
    if (event.type === 'doc') return;
    const address = event.terminal ?? event.data?.address;
    if (typeof address !== 'string') return;
    const was = known.has(address);
    const labels = event.data?.labels;
    if (event.type === 'removed') known.delete(address);
    else if (labels && typeof labels === 'object') {
      if (Object.hasOwn(labels, 'niu.pty')) known.add(address);
      else known.delete(address);
    }
    if (was || known.has(address)) changed();
  };
  /** The same target check as /ws/pty, for other routes that expose a PTY's output. */
  return Object.assign(onEvent, { checkTarget: (address: string) => sessions.checkTarget(address) });
}
