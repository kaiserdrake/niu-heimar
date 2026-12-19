import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import type { HubDatabase } from '../db.js';
import { redactSecrets } from '../guard.js';
import type { DomainName, MemoryType } from '../types.js';
import type { SemanticFallbackFn } from './retrieval.js';
import type { VaultService } from './service.js';

type EmbeddingConfig = { baseUrl: string; model: string };
type Endpoint = { baseUrl?: string; allowDomains?: DomainName[]; embeddingModel?: string };

function httpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

export function isLocalOrLanUrl(rawUrl: string): boolean {
  const host = httpUrl(rawUrl)?.hostname;
  if (host === 'localhost' || host === '[::1]' || host === '127.0.0.1') return true;
  if (!host || !isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (a === 100 && b >= 64 && b <= 127);
}

export function resolveOllamaEmbeddingConfig(domain: DomainName): EmbeddingConfig | null {
  try {
    const file = new URL('../../../../config/ollama.json', import.meta.url);
    const config = JSON.parse(readFileSync(file, 'utf8')) as { endpoints?: Endpoint[] };
    for (const endpoint of config.endpoints ?? []) {
      const { allowDomains, baseUrl, embeddingModel } = endpoint;
      if (domain === 'WORK' || allowDomains !== undefined) {
        if (!Array.isArray(allowDomains) || !allowDomains.includes(domain)) continue;
      }
      if (!baseUrl || !httpUrl(baseUrl) || (domain === 'WORK' && !isLocalOrLanUrl(baseUrl))) continue;
      return { baseUrl: baseUrl.replace(/\/+$/, ''), model: embeddingModel?.trim() || 'nomic-embed-text' };
    }
  } catch {
    // Missing or malformed configuration disables optional embeddings.
  }
  return null;
}

export function normalizeVector(values: number[]): Float32Array {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum);
  if (!norm || !Number.isFinite(norm)) return new Float32Array(values.length);
  return Float32Array.from(values, value => value / norm);
}

export function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

interface EmbeddingOptions {
  db: HubDatabase;
  vault: VaultService;
  resolveConfig?: (domain: DomainName) => EmbeddingConfig | null;
  fetchImpl?: typeof fetch;
  queryTimeoutMs?: number;
  indexTimeoutMs?: number;
}

export class VaultEmbeddingService {
  private readonly pending = new Set<string>();
  private timer?: NodeJS.Timeout;
  private running = false;
  private disposed = false;

  constructor(private readonly options: EmbeddingOptions) {}

  async embedText(domain: DomainName, text: string, timeoutMs: number): Promise<{
    model: string; vector: Float32Array;
  } | null> {
    try {
      if (this.disposed || !text.trim()) return null;
      const config = (this.options.resolveConfig ?? resolveOllamaEmbeddingConfig)(domain);
      if (!config) return null;
      const { baseUrl, model } = config;
      const url = baseUrl.replace(/\/+$/, '') + '/api/embed';
      if (domain === 'WORK' && !isLocalOrLanUrl(url)) return null;
      const response = await (this.options.fetchImpl ?? fetch)(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: redactSecrets(text) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return null;
      const data = await response.json() as { embeddings?: number[][]; embedding?: number[] };
      const values = data.embeddings?.[0] ?? data.embedding;
      if (!Array.isArray(values) || !values.every(Number.isFinite)) return null;
      const vector = normalizeVector(values);
      return vector.some(value => value !== 0) ? { model, vector } : null;
    } catch {
      return null;
    }
  }

  private eligibleNote(id: string) {
    const note = this.options.db.getVaultNote(id);
    if (!note || note.deleted_at || note.domain === 'UNASSIGNED' || note.memory_status !== 'active'
      || !note.memory_type || !note.header_hash) return null;
    return {
      domain: note.domain, projectId: note.project_id, hash: note.header_hash,
      title: note.title, summary: note.summary ?? '', type: note.memory_type,
    };
  }

  enqueueNote(noteId: string): void {
    if (this.disposed) return;
    try {
      const note = this.eligibleNote(noteId);
      if (!note || this.options.db.getNoteEmbedding(noteId)?.header_hash === note.hash) return;
      this.pending.add(noteId);
      this.schedule();
    } catch {
      // Indexing must never interrupt vault updates.
    }
  }

  private schedule(): void {
    if (this.disposed || this.running || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const id = this.pending.values().next().value;
      if (!id) return;
      this.pending.delete(id);
      this.running = true;
      void this.indexNote(id).catch(() => {}).finally(() => {
        this.running = false;
        this.schedule();
      });
    }, 50);
    this.timer.unref();
  }

  private async indexNote(id: string): Promise<void> {
    const { db, indexTimeoutMs = 10_000 } = this.options;
    const note = this.eligibleNote(id);
    if (!note || db.getNoteEmbedding(id)?.header_hash === note.hash) return;
    const headings = db.listNoteSections(id).map(section => section.heading);
    const input = [note.title, note.summary, headings.join('\n')].join('\n');
    const result = await this.embedText(note.domain, input, indexTimeoutMs);
    if (!result || this.disposed) return;
    // A newer edit or domain change may have landed while Ollama was running.
    const current = this.eligibleNote(id);
    if (current?.hash !== note.hash || current.domain !== note.domain) return;
    db.upsertNoteEmbedding({
      note_id: id, header_hash: note.hash, model: result.model, dims: result.vector.length,
      vector: new Uint8Array(result.vector.buffer), updated_at: new Date().toISOString(),
    });
  }

  private async matches(domain: DomainName, projectId: string | undefined, text: string,
    threshold: number, limit: number, types?: MemoryType[]): Promise<Array<{ id: string; score: number }>> {
    try {
      const rows = this.options.db.listNoteEmbeddings(domain, projectId);
      if (!rows.length || limit <= 0) return [];
      const result = await this.embedText(domain, text, this.options.queryTimeoutMs ?? 1_500);
      if (!result || this.disposed) return [];
      const hits = [];
      for (const row of rows) {
        if (row.model !== result.model || row.dims !== result.vector.length
          || row.vector.byteLength !== result.vector.byteLength) continue;
        const bytes = row.vector;
        const vector = bytes.byteOffset % 4 === 0
          ? new Float32Array(bytes.buffer, bytes.byteOffset, row.dims)
          : new Float32Array(Uint8Array.from(bytes).buffer);
        const score = dotProduct(result.vector, vector);
        if (!Number.isFinite(score) || score < threshold) continue;
        const note = this.eligibleNote(row.note_id);
        if (!note || note.domain !== domain || note.hash !== row.header_hash) continue;
        if (projectId !== undefined && note.projectId !== projectId) continue;
        if (types?.length && !types.includes(note.type)) continue;
        hits.push({ id: row.note_id, score });
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, limit);
    } catch {
      return [];
    }
  }

  readonly semanticFallback: SemanticFallbackFn = ({ domain, projectId, query, types, limit }) =>
    this.matches(domain, projectId ?? undefined, query, 0.72, limit, types);

  async findDuplicateSummary(domain: DomainName, projectId: string, summary: string): Promise<string | null> {
    const hits = await this.matches(domain, projectId, summary, 0.82, 1);
    return hits[0]?.id ?? null;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.pending.clear();
  }
}
