import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const TEXT_TYPES = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg']);
/** Vite names its output `name-<8 character hash>.ext`, so the content behind a name never changes. */
const FINGERPRINT = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;

type Encoding = 'br' | 'gzip';
const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);
const compressors: Record<Encoding, (data: Buffer) => Promise<Buffer>> = {
  br: data => brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }),
  gzip: data => gzip(data),
};

function acceptedEncoding(header: string | undefined): Encoding | undefined {
  const weights = new Map<string, number>();
  for (const part of (header || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map(value => value.trim());
    const q = params.find(value => value.startsWith('q='));
    weights.set(name, q ? Number(q.slice(2)) : 1);
  }
  const weight = (name: string) => weights.get(name) ?? weights.get('*') ?? 0;
  if (weight('br') > 0 && weight('br') >= weight('gzip')) return 'br';
  return weight('gzip') > 0 ? 'gzip' : undefined;
}

/** Compressed bodies by file version. The oldest used are dropped above `maxBytes`. */
export function compressedCache(maxBytes: number) {
  const entries = new Map<string, { body: Promise<Buffer>; bytes: number }>();
  let total = 0;
  const drop = (key: string) => {
    total -= entries.get(key)?.bytes ?? 0;
    entries.delete(key);
  };
  return (key: string, create: () => Promise<Buffer>): Promise<Buffer> => {
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit.body;
    }
    // Stored before it resolves, so concurrent requests share one compression.
    const entry = { body: create(), bytes: 0 };
    entries.set(key, entry);
    entry.body.then(body => {
      if (entries.get(key) !== entry) return;
      entry.bytes = body.length;
      total += body.length;
      for (const oldest of entries.keys()) {
        if (total <= maxBytes) break;
        drop(oldest);
      }
    }, () => { if (entries.get(key) === entry) drop(key); });
    return entry.body;
  };
}

const statOrNull = (file: string) => fs.stat(file).catch(() => null);

/** Serves the built web app: its files, folder index pages and the SPA fallback. */
export function staticApp(distDir: string, pageCsp: (req: FastifyRequest) => string) {
  const cached = compressedCache(32 * 1024 * 1024);

  async function send(req: FastifyRequest, reply: FastifyReply, file: string) {
    const ext = path.extname(file).toLowerCase();
    const stat = await fs.stat(file);
    const text = TEXT_TYPES.has(ext);
    if (ext === '.html') reply.header('Content-Security-Policy', pageCsp(req));
    if (text) {
      const vary = reply.getHeader('Vary');
      reply.header('Vary', vary ? `${String(vary)}, Accept-Encoding` : 'Accept-Encoding');
    }
    if (ext !== '.html' && file.startsWith(path.join(distDir, 'assets') + path.sep) && FINGERPRINT.test(file)) {
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      // Weak, because one tag covers every content encoding of the file.
      const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      reply.header('Cache-Control', 'no-cache').header('ETag', etag);
      const known = (req.headers['if-none-match'] || '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
      if (known.includes(etag.slice(2))) return reply.code(304).send();
    }
    reply.code(200).type(MIME_TYPES[ext] || 'application/octet-stream');
    const encoding = text ? acceptedEncoding(req.headers['accept-encoding']) : undefined;
    if (!encoding) return reply.send(await fs.readFile(file));
    const body = await cached(`${file}\0${stat.mtimeMs}\0${stat.size}\0${encoding}`,
      async () => compressors[encoding](await fs.readFile(file)));
    return reply.header('Content-Encoding', encoding).send(body);
  }

  return async (req: FastifyRequest, reply: FastifyReply) => {
    const urlPath = req.url.split('?')[0] || '/';
    const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const resolved = path.resolve(distDir, relPath);
    const inside = resolved.startsWith(distDir + path.sep);
    // A static folder such as help/ has its own index; without this it would open the app.
    const folderIndex = path.join(resolved, 'index.html');
    if (inside && await statOrNull(folderIndex)) {
      // The trailing slash keeps the page's relative links inside the folder.
      if (!urlPath.endsWith('/')) return reply.redirect(`/${path.relative(distDir, resolved)}/`);
      return send(req, reply, folderIndex);
    }
    const isFile = inside && (await statOrNull(resolved))?.isFile();
    return send(req, reply, isFile ? resolved : path.join(distDir, 'index.html'));
  };
}
