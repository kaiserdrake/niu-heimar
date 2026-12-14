import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const limit = 25 * 1024 * 1024;

export function rasterType(bytes: Buffer) {
  const header = bytes.subarray(0, 16).toString('hex');
  if (header.startsWith('89504e470d0a1a0a0000000d49484452')) return 'image/png';
  if (header.startsWith('ffd8ff')) return 'image/jpeg';
  if (/^47494638(37|39)61/.test(header)) return 'image/gif';
  if (/^52494646.{8}57454250565038(20|4c|58)/.test(header)) return 'image/webp';
  return null;
}

// Only the active worktree (or project for non-worktree sessions) and explicitly
// owned uploads are roots. Never use the cwd reported by a transcript.
export function readTraceFile(root: string | undefined, uploads: string, scope: string, source: string) {
  try {
    const uploadRoot = path.resolve(uploads);
    const target = source.startsWith('upload:')
      ? path.resolve(uploadRoot, source.slice(7))
      : path.resolve(root || uploadRoot, source);
    const upload = target.startsWith(uploadRoot + path.sep);
    if (upload) {
      const [id, name, extra] = path.relative(uploadRoot, target).split(path.sep);
      if (!/^att-[a-f0-9-]+$/.test(id) || !name || extra !== undefined) return;
      const owner = path.join(uploadRoot, id, '.trace-owner');
      if (fs.realpathSync.native(owner) !== owner || fs.readFileSync(owner, 'utf8') !== scope) return;
    } else if (!root) return;
    const base = upload ? path.dirname(target) : path.resolve(root!);
    if (fs.realpathSync.native(base) !== base) return;
    const file = fs.realpathSync.native(target);
    if (!file.startsWith(base + path.sep) || (!upload && file.startsWith(uploadRoot + path.sep))) return;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > limit) return;
      if (process.platform === 'linux' && fs.realpathSync.native('/proc/self/fd/' + fd) !== file) return;
      const data = fs.readFileSync(fd);
      if (data.length <= limit && rasterType(data)) return data;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return;
  }
}

// Rebuilt from the transcript on hydration. Bound memory across all sessions.
export class TraceImages {
  private cache = new Map<string, Buffer>();
  private size = 0;

  get(scope: string, ref: string) {
    return this.cache.get(scope + ':' + ref);
  }

  store(scope: string, data: string) {
    if (data.length > Math.ceil(limit / 3) * 4) return 'unavailable';
    const ref = 'embedded:' + createHash('sha256').update(data).digest('hex');
    const key = scope + ':' + ref;
    if (this.cache.has(key)) return ref;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > limit || !rasterType(bytes)) return 'unavailable';
    this.cache.set(key, bytes);
    this.size += bytes.length;
    while (this.size > 96 * 1024 * 1024 || this.cache.size > 1024) {
      const first = this.cache.keys().next().value!;
      this.size -= this.cache.get(first)!.length;
      this.cache.delete(first);
    }
    return ref;
  }
}

export type SaveImage = (data: string) => string;

export function compactImages(text: string, save?: SaveImage) {
  return text.replace(/data:image\/[\w.+-]+;base64,([a-z0-9+/=]+)/gi,
    (_, data) => save?.(data) || 'unavailable');
}

export function imageMarkdown(value: unknown, save?: SaveImage): string {
  if (Array.isArray(value)) return value.map(item => imageMarkdown(item, save)).filter(Boolean).join('\n');
  if (!value || typeof value !== 'object') return '';
  const block = value as Record<string, unknown>;
  const inline = block.inlineData || block.inline_data;
  const mime = block.mimeType ?? block.mime_type;
  const imageFile = typeof mime === 'string' && mime.startsWith('image/');
  if (!inline && !imageFile && !['image', 'input_image', 'output_image', 'image_url'].includes(String(block.type))) {
    return imageMarkdown(block.content ?? block.parts ?? block.images ?? block.attachments ?? block.output, save);
  }
  const source = (inline || block.source || block.image_url || block.file || block) as Record<string, unknown>;
  const url = typeof source === 'string' ? source : source.url ?? source.path ?? source.filePath;
  const data = source.data ?? source.base64;
  const ref = typeof data === 'string' ? save?.(data)
    : typeof url === 'string' ? compactImages(url, save) : undefined;
  return '![Image](' + (ref || 'unavailable').replace(/\)/g, '%29').replace(/[\r\n]/g, '') + ')';
}

// Surface images even when the associated tool's text is folded.
export function toolImages(value: unknown, save?: SaveImage): string {
  if (Array.isArray(value)) return value.map(item => toolImages(item, save)).filter(Boolean).join('\n');
  const text = typeof value === 'string' ? value : (value as { text?: unknown } | null)?.text;
  if (typeof text === 'string') {
    return compactImages(text, save).match(/!\[[^\]\n]*\]\([^)\n]+\)/g)?.join('\n') || '';
  }
  return imageMarkdown(value, save);
}

export function messageText(value: unknown, save?: SaveImage): string {
  if (typeof value === 'string') return compactImages(value, save);
  if (Array.isArray(value)) return value.map(item => messageText(item, save)).filter(Boolean).join('\n');
  const block = value as { text?: unknown; parts?: unknown } | null;
  if (typeof block?.text === 'string') return compactImages(block.text, save);
  return block?.parts ? messageText(block.parts, save) : imageMarkdown(value, save);
}

export function registerTraceImages(
  app: FastifyInstance,
  traceImages: TraceImages,
  uploads: string,
  lookup: (id: string) => { root?: string; vaultDirs?: string[]; scope: string } | undefined
) {
  app.get<{ Params: { id: string }; Querystring: { src?: string } }>(
    '/api/sessions/:id/trace-image',
    (req, reply) => {
      const session = lookup(req.params.id);
      const src = req.query.src;
      if (!session || typeof src !== 'string' || !src || src.length > 4096) return reply.code(404).send();
      const { root, scope, vaultDirs } = session;
      const vault = root && path.isAbsolute(src) && vaultDirs?.find(dir => src.startsWith(dir + path.sep));
      const bytes = src.startsWith('embedded:') ? traceImages.get(scope, src)
        : readTraceFile(vault || root, uploads, scope, src);
      const mime = bytes && rasterType(bytes);
      if (!mime) return reply.code(404).send();
      return reply.header('Cache-Control', 'private, no-store')
        .header('Cross-Origin-Resource-Policy', 'same-origin')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .type(mime).send(bytes);
    }
  );
}
