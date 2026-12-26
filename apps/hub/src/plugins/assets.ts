// Serves a plugin's files to its sandboxed frames. A frame cannot send the pairing cookie, so the
// address itself is the secret, and every response confines what the page can do with it.

import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isSafePackagePath } from '@9hub/plugin-sdk/v2';
import { allowedOrigin } from '../ptyRoutes.js';
import { GUARD_FILE, GUARD_MODULE, guardScript } from './guard.js';
import { isOwnHostName } from './netguard.js';
import { ASSET_PREFIX, type PluginStore } from './store.js';

export const ASSET_ROUTE = ASSET_PREFIX + ':token/*';

/** The token in an asset address is its only credential, so it is kept out of the log. */
export const redactAssetToken = (url: string) =>
  url.startsWith(ASSET_PREFIX) ? url.replace(/^(\/[^/]+\/)[^/?#]+/, '$1[redacted]') : url;

/**
 * For the 9hub page: its frames stay on plugin files, so a plugin cannot leave and carry data in the
 * address, or navigate its frame to the hub's API. The only frames 9hub makes are plugin frames.
 */
export function appPageCsp(req: FastifyRequest): string {
  // No scheme, so that a proxy which does not report it cannot block every frame.
  const host = requestOrigin(req)?.replace(/^https?:\/\//, '');
  // A policy cannot name an IPv6 address.
  return host && !host.startsWith('[') ? `frame-src ${host}${ASSET_PREFIX}` : "frame-src 'self'";
}

/**
 * The frame policy does not cover every way the page is served (the dev server), so the API also
 * refuses to be loaded into a sandboxed frame. Browsers send these headers only over https and to
 * localhost; elsewhere the frame policy above is what stops it.
 */
export function refuseFramedApi(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    const { headers } = req;
    if (headers['sec-fetch-site'] !== 'cross-site') return;
    if (headers['sec-fetch-dest'] !== 'iframe' && headers['sec-fetch-dest'] !== 'frame') return;
    // The matched route, which an encoded address cannot disguise.
    if (/^\/(api|mcp|ws)([/?]|$)/.test(req.routeOptions?.url ?? req.url))
      return reply.code(403).send({ error: 'This cannot be loaded in a frame', code: 'framed' });
  });
}

/**
 * CORS for the whole hub. Plugin frames have the origin "null", which is accepted on plugin files
 * only (the asset route sets that header itself).
 */
export function hubCors() {
  return (req: FastifyRequest, callback: (error: Error | null, options?: any) => void) => callback(null, {
    origin: req.routeOptions?.url === ASSET_ROUTE ? false
      : (origin: string | undefined, done: (error: Error | null, allow: boolean) => void) => {
        if (allowedOrigin(origin, req.headers)) done(null, true);
        else done(new Error('Origin not allowed by niu-heimar CORS'), false);
      },
  });
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  mp4: 'video/mp4', webm: 'video/webm', wasm: 'application/wasm', pdf: 'application/pdf',
};

const first = (value: unknown) => String(value ?? '').split(',')[0].trim();

/** The address the browser used, which the policy must name in full. */
export function requestOrigin(req: FastifyRequest): string | null {
  const proto = first(req.headers['x-forwarded-proto']).toLowerCase() || req.protocol;
  const host = first(req.headers['x-forwarded-host']) || first(req.headers.host);
  // Strict, because the value goes into a header that uses ";" and spaces as separators.
  if (!['http', 'https'].includes(proto) || !/^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/.test(host)) return null;
  return proto + '://' + host;
}

export function pluginCsp(base: string, network: readonly string[]): string {
  const hosts = network.length ? ' ' + network.join(' ') : '';
  return [
    "default-src 'none'",
    // Code comes from the package only: a remote script could change after approval.
    `script-src ${base} 'wasm-unsafe-eval'`,
    `style-src ${base} 'unsafe-inline'`,
    `img-src ${base} data: blob:${hosts}`,
    `font-src ${base} data:${hosts}`,
    `media-src ${base} data: blob:${hosts}`,
    `connect-src ${base} data: blob:${hosts}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    // Chromium ignores this (tested 2026-12-24), so guard.ts also removes WebRTC from every script.
    // Kept for browsers that enforce it.
    "webrtc 'block'",
    // Applies even when a file is opened directly, so it never runs as the 9hub origin.
    'sandbox allow-scripts',
  ].join('; ');
}

/** A single "bytes=a-b" range, which media elements (Safari above all) need. */
function byteRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : 'invalid';
}

function resolveAsset(root: string, relative: string) {
  // Dot files are not part of a web page, and a linked folder may hold secrets in them.
  if (!isSafePackagePath(relative) || relative.split('/').some(part => part.startsWith('.'))) return null;
  const file = path.join(root, relative);
  try {
    // Equal real paths mean no link anywhere below the root, or in the root itself.
    if (fs.realpathSync.native(file) !== path.join(fs.realpathSync.native(path.dirname(root)), path.basename(root), relative))
      return null;
    const stat = fs.statSync(file);
    return stat.isFile() ? { file, size: stat.size } : null;
  } catch { return null; }
}

export function registerPluginAssets(app: FastifyInstance, store: PluginStore) {
  app.get<{ Params: { token: string; '*': string } }>(ASSET_ROUTE, async (req, reply: FastifyReply) => {
    const { origin } = req.headers;
    reply.header('Vary', 'Origin');
    if (origin === 'null') reply.header('Access-Control-Allow-Origin', 'null');
    else if (!allowedOrigin(origin, req.headers)) return reply.code(403).send({ error: 'Origin denied' });
    reply.header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-DNS-Prefetch-Control', 'off')
      .header('Cache-Control', 'no-store');

    const notFound = () => reply.code(404).send({ error: 'Not found' });
    const host = requestOrigin(req);
    const plugin = store.asset(req.params.token);
    const guard = req.params['*'] === GUARD_FILE;
    const asset = plugin && !guard ? resolveAsset(plugin.root, req.params['*']) : null;
    if (!host || !plugin || (!asset && !guard)) return notFound();

    const requestHost = new URL(host).host;
    const network = plugin.network.filter(entry => !isOwnHostName(new URL(entry).hostname, requestHost));
    const extension = asset ? path.extname(asset.file).slice(1).toLowerCase() : 'js';
    reply.header('Content-Security-Policy', pluginCsp(`${host}${ASSET_PREFIX}${req.params.token}/`, network))
      .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
      .header('Accept-Ranges', 'bytes')
      .type(Object.hasOwn(MIME, extension) ? MIME[extension] : 'application/octet-stream');
    // A new version gets new addresses, so only a linked folder and the pages need reloading.
    if (!plugin.linked && extension !== 'html') reply.header('Cache-Control', 'private, max-age=3600');

    // Scripts are rewritten, so they are always sent whole. See guard.ts.
    if (extension === 'js' || extension === 'mjs') {
      const body = !asset ? Buffer.from(GUARD_MODULE) : guardScript(await fs.promises.readFile(asset.file),
        origin !== undefined, ASSET_PREFIX + req.params.token + '/' + GUARD_FILE);
      return reply.header('Accept-Ranges', 'none').header('Content-Length', body.length).send(body);
    }
    if (!asset) return notFound();

    const range = byteRange(req.headers.range, asset.size);
    if (range === 'invalid')
      return reply.code(416).header('Content-Range', 'bytes */' + asset.size).send();
    if (range) reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${asset.size}`);
    const { start, end } = range ?? { start: 0, end: asset.size - 1 };
    reply.header('Content-Length', end - start + 1);
    return reply.send(asset.size ? fs.createReadStream(asset.file, { start, end }) : Buffer.alloc(0));
  });
}
