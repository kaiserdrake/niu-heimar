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
