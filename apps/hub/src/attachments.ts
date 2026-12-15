import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from './db.js';
import type { ChatAttachment } from './types.js';

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per attachment

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.zip': 'application/zip',
};

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'file').trim();
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+/, '');
  return (cleaned || 'file').slice(0, 140);
}

function guessMimeType(filename: string, provided?: string): string {
  const trimmed = (provided || '').trim();
  if (trimmed && trimmed !== 'application/octet-stream') return trimmed;
  const ext = path.extname(filename).toLowerCase();
  return EXT_TO_MIME[ext] || trimmed || 'application/octet-stream';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatPromptWithAttachments(message: string, attachments?: ChatAttachment[]): string {
  const trimmed = (message || '').trim();
  if (!attachments || attachments.length === 0) return trimmed;

  const lines = attachments.map((att) => {
    const kind = att.isImage ? 'image' : 'file';
    return `- ${kind}${att.isImage ? ` [${att.id}]` : ''}: ${att.name} (${att.mimeType}, ${formatBytes(att.size)}) -> ${att.path}`;
  });

  const header = trimmed || 'Please inspect the attached file(s).';
  return `${header}\n\n[Attached files — inspect using your file reading tools]\n${lines.join('\n')}`;
}

export class AttachmentStore {
  public readonly rootDir: string;

  constructor(stateDir?: string) {
    const base = expandHome(stateDir || process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide');
    this.rootDir = path.join(base, 'attachments');
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  saveBase64File(input: { name: string; mimeType?: string; dataBase64: string }, scope?: string): ChatAttachment {
    const rawB64 = (input.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    const buf = Buffer.from(rawB64, 'base64');
    if (buf.length > MAX_FILE_BYTES) {
      throw new Error(`File "${input.name}" exceeds max size of ${formatBytes(MAX_FILE_BYTES)}`);
    }

    const id = `att-${crypto.randomUUID().slice(0, 10)}`;
    const safeName = sanitizeFilename(input.name);
    if (safeName === '.trace-owner') throw new Error('Reserved attachment filename');
    const mimeType = guessMimeType(safeName, input.mimeType);
    const dir = path.join(this.rootDir, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    if (scope) fs.writeFileSync(path.join(dir, '.trace-owner'), scope, { mode: 0o600, flag: 'wx' });
    const filePath = path.join(dir, safeName);
    fs.writeFileSync(filePath, buf, { mode: 0o600, flag: 'wx' });

    return {
      id,
      name: safeName,
      mimeType,
      size: buf.length,
      path: filePath,
      url: `/api/attachments/${encodeURIComponent(id)}/${encodeURIComponent(safeName)}`,
      isImage: mimeType.startsWith('image/'),
    };
  }

  deleteSessionAttachments(sessionId: string): void {
    if (!sessionId) return;
    for (const id of fs.readdirSync(this.rootDir)) {
      this.removeOwned(id, record => {
        // Session IDs are globally unique even if the project is no longer configured.
        let scope: unknown;
        try { scope = JSON.parse(record); } catch { return false; }
        return Array.isArray(scope) && scope.length === 2 && typeof scope[0] === 'string' && scope[1] === sessionId;
      });
    }
  }

  deleteAttachment(id: string, scope: string): boolean {
    return !!scope && this.removeOwned(id, record => record === scope);
  }

  private removeOwned(id: string, matches: (record: string) => boolean): boolean {
    if (!/^att-[a-f0-9-]+$/i.test(id)) return false;
    const dir = path.resolve(this.rootDir, id);
    const owner = path.join(dir, '.trace-owner');
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.lstatSync(owner, { throwIfNoEntry: false })?.isFile() ||
        fs.realpathSync.native(owner) !== owner || !matches(fs.readFileSync(owner, 'utf8'))) return false;
    // Uploads are flat. Never traverse links or nested directories.
    const files = fs.readdirSync(dir, { withFileTypes: true });
    if (files.some(file => file.isDirectory())) return false;
    for (const file of files) {
      if (file.name !== '.trace-owner') fs.unlinkSync(path.join(dir, file.name));
    }
    fs.unlinkSync(owner);
    fs.rmdirSync(dir);
    return true;
  }

  async prepareForSend(
    list: ChatAttachment[],
    scope: string,
    remote: boolean,
    put: (file: string) => Promise<{ ok: boolean; path?: string }>,
  ) {
    if (!Array.isArray(list)) return { status: 400, error: 'Malformed attachment list' };
    const files = [];
    for (const att of list) {
      if (!att || typeof att.id !== 'string' || typeof att.name !== 'string') {
        return { status: 400, error: 'Malformed attachment' };
      }
      const resolved = this.resolveFile(att.id, att.name, scope);
      if (!resolved) return { status: 404, error: `Attachment "${att.name}" not found or belongs to another session` };
      files.push({ att, ...resolved });
    }
    const attached: ChatAttachment[] = [];
    for (const { att, filePath, mimeType } of files) {
      const staged = await put(filePath);
      const target = staged.ok && staged.path;
      if (remote && (!target || target === filePath)) {
        return { status: 502, error: `hc put failed to copy attachment "${att.name}" to the SSH agent` };
      }
      attached.push({
        ...att,
        path: target || filePath,
        mimeType: att.mimeType || mimeType,
        isImage: (att.mimeType || mimeType).startsWith('image/'),
      });
    }
    return { attached };
  }

  resolveFile(id: string, name: string, scope?: string): { filePath: string; mimeType: string } | null {
    if (!/^att-[a-f0-9-]+$/i.test(id)) return null;
    const safeName = sanitizeFilename(name);
    const resolved = path.resolve(this.rootDir, id, safeName);
    const owner = path.join(this.rootDir, id, '.trace-owner');
    if (scope && fs.existsSync(owner) && (fs.realpathSync.native(owner) !== owner || fs.readFileSync(owner, 'utf8') !== scope)) return null;
    if (safeName === '.trace-owner' || !resolved.startsWith(this.rootDir + path.sep)) return null;
    if (!fs.existsSync(resolved) || fs.realpathSync.native(resolved) !== resolved || !fs.statSync(resolved).isFile()) return null;
    return {
      filePath: resolved,
      mimeType: guessMimeType(safeName),
    };
  }
}

export function registerAttachmentDelete(app: FastifyInstance, store: AttachmentStore,
  scopeFor: (sessionId: string) => string | undefined) {
  app.delete<{ Params: { id: string }; Body: { sessionId?: string } }>('/api/attachments/:id', async (req, reply) => {
    const id = req.body?.sessionId;
    const scope = typeof id === 'string' && id && scopeFor(id);
    if (!scope || !store.deleteAttachment(req.params.id, scope)) {
      return reply.code(404).send({ error: 'Attachment not found in this session' });
    }
    return { ok: true };
  });
}
