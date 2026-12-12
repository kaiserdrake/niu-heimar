import type { HubDatabase } from './db.js';
import type { CouchVaultSyncStatus, DomainName, ProposalStatus, VaultNoteRecord } from './types.js';

export interface CouchVaultDoc {
  _id: string;
  _rev?: string;
  type: 'vault_note';
  folder: string;
  title: string;
  is_proposal: boolean;
  domain: DomainName;
  project_id: string | null;
  author: string;
  status: ProposalStatus;
  version: number;
  tags: string[];
  markdown: string;
  updated_at: string;
}

export interface CouchSyncResult {
  ok: boolean;
  pulled: number;
  pushed: number;
  error?: string;
}

function parseTimestampMs(ts: string | undefined): number {
  if (!ts) return 0;
  const normalized = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function parseTags(tagsJson: string): string[] {
  try {
    const parsed = JSON.parse(tagsJson);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function isVaultDoc(doc: unknown): doc is CouchVaultDoc {
  if (!doc || typeof doc !== 'object') return false;
  const d = doc as Record<string, unknown>;
  return typeof d._id === 'string' && !d._id.startsWith('_design/') && d.type === 'vault_note';
}

export class CouchVaultSync {
  private readonly baseUrl: string | null;
  private readonly dbName: string;
  private readonly authHeader: string | null;
  private readonly intervalMs: number;
  private readonly db: HubDatabase;
  private readonly onRemoteUpdate?: (note: VaultNoteRecord) => void;

  private connected = false;
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private syncedCount = 0;
  private syncing = false;
  private dbEnsured = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: HubDatabase,
    options?: {
      url?: string;
      dbName?: string;
      user?: string;
      password?: string;
      intervalMs?: number;
      onRemoteUpdate?: (note: VaultNoteRecord) => void;
    }
  ) {
    this.db = db;
    this.onRemoteUpdate = options?.onRemoteUpdate;

    const rawUrl = (options?.url ?? process.env.COUCHDB_URL ?? '').trim();
    this.baseUrl = rawUrl ? rawUrl.replace(/\/+$/, '') : null;
    this.dbName = (options?.dbName ?? process.env.COUCHDB_DB ?? 'niu-vault').trim() || 'niu-vault';

    const user = options?.user ?? process.env.COUCHDB_USER ?? '';
    const password = options?.password ?? process.env.COUCHDB_PASSWORD ?? '';
    this.authHeader =
      user || password ? `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` : null;

    const envInterval = Number(process.env.COUCHDB_SYNC_INTERVAL_MS);
    this.intervalMs =
      options?.intervalMs ?? (Number.isFinite(envInterval) && envInterval >= 0 ? envInterval : 30_000);
  }

  public isEnabled(): boolean {
    return this.baseUrl !== null;
  }

  public getStatus(): CouchVaultSyncStatus {
    return {
      enabled: this.isEnabled(),
      url: this.baseUrl,
      db: this.dbName,
      connected: this.connected,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      syncedCount: this.syncedCount,
    };
  }

  public start(): void {
    if (!this.isEnabled()) return;
    void this.syncAll();
    if (this.intervalMs > 0 && !this.timer) {
      this.timer = setInterval(() => {
        void this.syncAll();
      }, this.intervalMs);
      this.timer.unref?.();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private docUrl(docId?: string): string {
    const dbPart = encodeURIComponent(this.dbName);
    if (!docId) return `${this.baseUrl}/${dbPart}`;
    return `${this.baseUrl}/${dbPart}/${encodeURIComponent(docId)}`;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.authHeader) {
      headers.set('Authorization', this.authHeader);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      return await fetch(url, { ...init, headers, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async ensureDatabase(): Promise<void> {
    if (this.dbEnsured) return;
    const headRes = await this.request(this.docUrl(), { method: 'HEAD' });
    if (headRes.ok) {
      this.dbEnsured = true;
      return;
    }
    if (headRes.status === 404) {
      const createRes = await this.request(this.docUrl(), { method: 'PUT' });
      if (!createRes.ok && createRes.status !== 412) {
        throw new Error(`Failed to create CouchDB database "${this.dbName}": HTTP ${createRes.status}`);
      }
      this.dbEnsured = true;
      return;
    }
    throw new Error(`CouchDB check failed for "${this.dbName}": HTTP ${headRes.status}`);
  }

  private toCouchDoc(note: VaultNoteRecord, revOverride?: string | null): CouchVaultDoc {
    const doc: CouchVaultDoc = {
      _id: note.id,
      type: 'vault_note',
      folder: note.folder,
      title: note.title,
      is_proposal: Boolean(note.is_proposal),
      domain: note.domain,
      project_id: note.project_id,
      author: note.author,
      status: note.status,
      version: note.version,
      tags: parseTags(note.tags_json),
      markdown: note.markdown,
      updated_at: note.updated_at,
    };
    const rev = revOverride ?? note.couch_rev;
    if (rev) doc._rev = rev;
    return doc;
  }

  public async pushNote(note: VaultNoteRecord): Promise<boolean> {
    if (!this.isEnabled()) return false;
    try {
      await this.ensureDatabase();
      const doc = this.toCouchDoc(note);
      let res = await this.request(this.docUrl(note.id), {
        method: 'PUT',
        body: JSON.stringify(doc),
      });

      if (res.status === 409) {
        const remoteRes = await this.request(this.docUrl(note.id), { method: 'GET' });
        if (remoteRes.ok) {
          const remoteDoc = (await remoteRes.json()) as CouchVaultDoc;
          const localTs = parseTimestampMs(note.updated_at);
          const remoteTs = parseTimestampMs(remoteDoc.updated_at);

          if (remoteTs > localTs && isVaultDoc(remoteDoc) && remoteDoc._rev) {
            const updated = this.applyRemoteDoc(remoteDoc);
            this.onRemoteUpdate?.(updated);
            this.connected = true;
            this.lastError = null;
            return true;
          }

          if (remoteDoc._rev) {
            res = await this.request(this.docUrl(note.id), {
              method: 'PUT',
              body: JSON.stringify(this.toCouchDoc(note, remoteDoc._rev)),
            });
          }
        }
      }

      if (!res.ok) {
        throw new Error(`CouchDB PUT ${note.id} failed: HTTP ${res.status}`);
      }

      const payload = (await res.json()) as { ok?: boolean; rev?: string };
      if (payload.rev) {
        this.db.setVaultNoteCouchRev(note.id, payload.rev);
      }
      this.connected = true;
      this.lastError = null;
      this.lastSyncAt = new Date().toISOString();
      return true;
    } catch (err) {
      this.connected = false;
      this.lastError = (err as Error).message;
      return false;
    }
  }

  private applyRemoteDoc(doc: CouchVaultDoc): VaultNoteRecord {
    return this.db.upsertVaultNoteFromRemote({
      id: doc._id,
      folder: doc.folder || 'Learnings',
      title: doc.title || doc._id,
      isProposal: Boolean(doc.is_proposal),
      domain: doc.domain || 'PERSONAL',
      projectId: doc.project_id ?? null,
      author: doc.author || 'kaiserdrake',
      status: doc.status || (doc.is_proposal ? 'review' : 'evergreen'),
      version: Number.isFinite(doc.version) ? doc.version : 1,
      tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
      markdown: typeof doc.markdown === 'string' ? doc.markdown : '',
      couchRev: doc._rev || '',
      updatedAt: doc.updated_at || new Date().toISOString(),
    });
  }

  public async syncAll(): Promise<CouchSyncResult> {
    if (!this.isEnabled()) {
      return { ok: false, pulled: 0, pushed: 0, error: 'COUCHDB_URL is not configured' };
    }
    if (this.syncing) {
      return { ok: true, pulled: 0, pushed: 0 };
    }

    this.syncing = true;
    let pulled = 0;
    let pushed = 0;

    try {
      await this.ensureDatabase();
      const res = await this.request(`${this.docUrl()}/_all_docs?include_docs=true`, {
        method: 'GET',
      });
      if (!res.ok) {
        throw new Error(`CouchDB _all_docs failed: HTTP ${res.status}`);
      }

      const body = (await res.json()) as {
        rows?: Array<{ id: string; doc?: unknown }>;
      };
      const remoteById = new Map<string, CouchVaultDoc>();
      for (const row of body.rows || []) {
        if (isVaultDoc(row.doc)) {
          remoteById.set(row.doc._id, row.doc);
        }
      }

      const localNotes = this.db.listVaultNotes();
      const localById = new Map<string, VaultNoteRecord>();
      for (const n of localNotes) {
        localById.set(n.id, n);
      }

      // 1. Reconcile remote -> local (and push local if local is newer)
      for (const [id, remoteDoc] of remoteById.entries()) {
        const local = localById.get(id);
        if (!local) {
          const inserted = this.applyRemoteDoc(remoteDoc);
          this.onRemoteUpdate?.(inserted);
          pulled++;
          continue;
        }

        if (local.couch_rev === remoteDoc._rev) {
          continue;
        }

        const localTs = parseTimestampMs(local.updated_at);
        const remoteTs = parseTimestampMs(remoteDoc.updated_at);

        if (remoteTs > localTs || (remoteTs === localTs && (remoteDoc.version ?? 0) >= local.version)) {
          const updated = this.applyRemoteDoc(remoteDoc);
          this.onRemoteUpdate?.(updated);
          pulled++;
        } else {
          const ok = await this.pushNote({ ...local, couch_rev: remoteDoc._rev ?? local.couch_rev });
          if (ok) pushed++;
        }
      }

      // 2. Push local-only notes to remote
      for (const local of localNotes) {
        if (!remoteById.has(local.id)) {
          const ok = await this.pushNote(local);
          if (ok) pushed++;
        }
      }

      this.connected = true;
      this.lastError = null;
      this.lastSyncAt = new Date().toISOString();
      this.syncedCount = this.db.listVaultNotes().length;
      return { ok: true, pulled, pushed };
    } catch (err) {
      const msg = (err as Error).message;
      this.connected = false;
      this.lastError = msg;
      return { ok: false, pulled, pushed, error: msg };
    } finally {
      this.syncing = false;
    }
  }
}
