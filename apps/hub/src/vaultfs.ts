import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HubDatabase } from './db.js';
import type { DomainName, ProposalStatus, VaultNoteRecord } from './types.js';

const DEFAULT_FOLDERS = ['Proposals', 'Architecture', 'Learnings'] as const;
const VALID_DOMAINS = new Set<DomainName>(['WORK', 'PERSONAL', 'EXTRAS']);
const VALID_STATUSES = new Set<ProposalStatus>([
  'draft',
  'review',
  'approved',
  'changes_requested',
  'rejected',
  'evergreen',
]);

export function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/')) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/[^a-zA-Z0-9._ -]/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function parseTimestampMs(ts: string | undefined): number {
  if (!ts) return 0;
  const normalized = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function parseTagsJson(tagsJson: string): string[] {
  try {
    const parsed = JSON.parse(tagsJson);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

function parseFrontmatterValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractFrontmatter(content: string): { meta: Record<string, unknown>; body: string } {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  const endAtEof = endIdx === -1 && normalized.endsWith('\n---') ? normalized.length - 4 : endIdx;
  if (endAtEof === -1) {
    return { meta: {}, body: normalized };
  }
  const header = normalized.slice(4, endAtEof);
  const bodyStart = endIdx === -1 ? normalized.length : endIdx + 5;
  const body = normalized.slice(bodyStart).replace(/^\n+/, '');
  const meta: Record<string, unknown> = {};
  for (const line of header.split('\n')) {
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    meta[match[1]] = parseFrontmatterValue(match[2]);
  }
  return { meta, body };
}

function extractHeadingTitle(markdown: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match ? match[1].trim() : fallback;
}

export class VaultFileStore {
  private readonly vaultDir: string;

  constructor(vaultDir?: string) {
    const raw = vaultDir ?? process.env.NIU_VAULT_DIR ?? '~/WORKSPACE/.vault';
    this.vaultDir = path.resolve(expandHome(raw));
  }

  public getVaultDir(): string {
    return this.vaultDir;
  }

  public ensureStructure(): void {
    fs.mkdirSync(this.vaultDir, { recursive: true });
    for (const folder of DEFAULT_FOLDERS) {
      fs.mkdirSync(path.join(this.vaultDir, folder), { recursive: true });
    }
  }

  public getNotePath(note: Pick<VaultNoteRecord, 'id' | 'folder'>): string {
    const folder = sanitizeSegment(note.folder || 'Learnings', 'Learnings');
    const id = sanitizeSegment(note.id, 'note');
    return path.join(this.vaultDir, folder, `${id}.md`);
  }

  public serializeNote(note: VaultNoteRecord): string {
    const tags = parseTagsJson(note.tags_json);
    const lines = [
      '---',
      `id: ${yamlScalar(note.id)}`,
      `title: ${yamlScalar(note.title)}`,
      `folder: ${yamlScalar(note.folder || 'Learnings')}`,
      `is_proposal: ${Boolean(note.is_proposal)}`,
      `domain: ${yamlScalar(note.domain)}`,
      `project_id: ${note.project_id ? yamlScalar(note.project_id) : 'null'}`,
      `author: ${yamlScalar(note.author)}`,
      `status: ${yamlScalar(note.status)}`,
      `version: ${note.version}`,
      `tags: ${JSON.stringify(tags)}`,
      `updated_at: ${yamlScalar(note.updated_at)}`,
      '---',
      '',
      note.markdown.replace(/\r\n/g, '\n'),
    ];
    return `${lines.join('\n').trimEnd()}\n`;
  }

  public writeNote(note: VaultNoteRecord): string {
    this.ensureStructure();
    const targetPath = this.getNotePath(note);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    const serialized = this.serializeNote(note);
    const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
    if (existing !== serialized) {
      fs.writeFileSync(targetPath, serialized, 'utf8');
    }

    // Remove stale copies if the note moved to a different folder
    const safeId = `${sanitizeSegment(note.id, 'note')}.md`;
    for (const filePath of this.listMarkdownFiles()) {
      if (filePath !== targetPath && path.basename(filePath) === safeId) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore cleanup errors
        }
      }
    }

    return targetPath;
  }

  public syncAllToDisk(notes: VaultNoteRecord[]): void {
    this.ensureStructure();
    for (const note of notes) {
      this.writeNote(note);
    }
  }

  private listMarkdownFiles(dir: string = this.vaultDir): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...this.listMarkdownFiles(fullPath));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        results.push(fullPath);
      }
    }
    return results;
  }

  public syncFromDisk(db: HubDatabase): VaultNoteRecord[] {
    this.ensureStructure();
    const imported: VaultNoteRecord[] = [];

    for (const filePath of this.listMarkdownFiles()) {
      const rel = path.relative(this.vaultDir, filePath);
      const parts = rel.split(path.sep);
      const inferredFolder = parts.length > 1 ? parts[0] : 'Learnings';
      const stem = path.basename(filePath, path.extname(filePath));

      const rawContent = fs.readFileSync(filePath, 'utf8');
      const stat = fs.statSync(filePath);
      const { meta, body } = extractFrontmatter(rawContent);

      const id = sanitizeSegment(typeof meta.id === 'string' ? meta.id : stem, 'note');
      const folder = sanitizeSegment(
        typeof meta.folder === 'string' ? meta.folder : inferredFolder,
        'Learnings'
      );
      const isProposal =
        typeof meta.is_proposal === 'boolean'
          ? meta.is_proposal
          : folder.toLowerCase() === 'proposals';
      const domain: DomainName =
        typeof meta.domain === 'string' && VALID_DOMAINS.has(meta.domain as DomainName)
          ? (meta.domain as DomainName)
          : 'PERSONAL';
      const status: ProposalStatus =
        typeof meta.status === 'string' && VALID_STATUSES.has(meta.status as ProposalStatus)
          ? (meta.status as ProposalStatus)
          : isProposal
            ? 'review'
            : 'evergreen';
      const title =
        typeof meta.title === 'string' && meta.title.trim()
          ? meta.title.trim()
          : extractHeadingTitle(body, stem);
      const projectId = typeof meta.project_id === 'string' && meta.project_id ? meta.project_id : null;
      const author = typeof meta.author === 'string' && meta.author ? meta.author : 'kaiserdrake';
      const tags = Array.isArray(meta.tags)
        ? meta.tags.map(String)
        : isProposal
          ? ['proposal']
          : ['note'];

      const local = db.getVaultNote(id);
      const normalizedBody = body.trimEnd();
      if (local) {
        const localTs = parseTimestampMs(local.updated_at);
        const diskTs = Math.max(
          stat.mtimeMs,
          typeof meta.updated_at === 'string' ? parseTimestampMs(meta.updated_at) : 0
        );
        const sameContent =
          local.markdown.replace(/\r\n/g, '\n').trimEnd() === normalizedBody &&
          local.title === title &&
          local.folder === folder &&
          local.status === status;
        if (sameContent || diskTs <= localTs + 1500) {
          continue;
        }
      }

      const saved = db.saveVaultNote({
        id,
        folder,
        title,
        isProposal,
        domain,
        projectId,
        author,
        status,
        tags,
        markdown: normalizedBody,
      });
      imported.push(saved);
    }

    return imported;
  }
}
