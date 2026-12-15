import { assetFile, decodeImage, imageType, listAssets, readAsset, writeAsset } from './vault/assets.js';
import { isDomain, sha256 } from './vaultfs.js';
import type { HubDatabase } from './db.js';
import { normalizeBody } from './vault/frontmatter.js';
import type { RemoteOutcome, VaultService } from './vault/service.js';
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
  autosave_stamp?: string | null;
  autosave_sha?: string;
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

// Keep a failed asset from blocking unrelated images or note reconciliation.
// A note may reference an asset already attempted during the same pass.
class AssetSync {
  private readonly attempted = new Set<string>();
  private readonly errors: string[] = [];
  private readonly local = new Map<DomainName, Set<string> | undefined>();

  constructor(private readonly vault: VaultService) {}

  files(domain: DomainName) {
    if (!this.local.has(domain)) {
      try {
        this.local.set(domain, new Set(listAssets(this.vault.store, domain)));
      } catch (err) {
        this.errors.push(`list ${domain}/Assets: ${(err as Error).message}`);
        this.local.set(domain, undefined);
      }
    }
    return this.local.get(domain);
  }

  async run(key: string, task: () => Promise<boolean>): Promise<boolean> {
    if (this.attempted.has(key)) return false;
    this.attempted.add(key);
    try {
      return await task();
    } catch (err) {
      this.errors.push(`${key}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  get error(): string | null {
    return this.errors.length ? this.errors.join('; ') : null;
  }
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
  private readonly vault: VaultService;
  private readonly allowedDomains: Set<string>;
  /** Writes run one at a time so the hub never conflicts with its own pushes. */
  private queue: Promise<unknown> = Promise.resolve();

  private connected = false;
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private syncedCount = 0;
  private syncing = false;
  private dbEnsured = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: HubDatabase,
    vault: VaultService,
    options?: {
      url?: string;
      dbName?: string;
      user?: string;
      password?: string;
      intervalMs?: number;
      pushExtras?: boolean;
    }
  ) {
    this.db = db;
    this.vault = vault;
    // WORK is never on this list: the CouchDB server is personal.
    const extras = options?.pushExtras ?? process.env.COUCHDB_PUSH_EXTRAS === 'true';
    this.allowedDomains = new Set(extras ? ['PERSONAL', 'EXTRAS'] : ['PERSONAL']);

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

  private syncable(note: { domain: string; rel_path?: string | null }): boolean {
    return this.allowedDomains.has(note.domain) && !note.rel_path?.includes('.conflict-');
  }

  public pushAsset(domain: DomainName, file: string): Promise<boolean> {
    if (!this.isEnabled() || !this.syncable({ domain })) return Promise.resolve(false);
    return this.enqueue(() => this.attempt(() => this.putAsset(domain, file)));
  }

  private async putAsset(domain: DomainName, file: string) {
    if (!this.syncable({ domain })) return false;
    const bytes = readAsset(this.vault.store, domain, file);
    const _id = `asset:${domain}:${file}`;
    const res = await this.request(this.docUrl(_id), {
      method: 'PUT',
      body: JSON.stringify({
        _id, domain, type: 'vault_asset',
        _attachments: { [file]: { content_type: imageType(file), data: bytes.toString('base64') } },
      }),
    });
    if (res.status === 409) return false; // Another writer already created the immutable document.
    if (!res.ok) throw new Error(`CouchDB PUT ${_id} failed: HTTP ${res.status}`);
    return true;
  }

  private async pullAsset(domain: DomainName, file: string) {
    if (!this.syncable({ domain }) || !assetFile.test(file)) return false;
    const id = `asset:${domain}:${file}`;
    const res = await this.request(this.docUrl(id) + '?attachments=true');
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`CouchDB GET ${id} failed: HTTP ${res.status}`);
    const doc = await res.json() as {
      type: string; _id: string; domain: string; _attachments?: Record<string, { data?: string }>;
    };
    if (doc.type !== 'vault_asset' || doc._id !== id || doc.domain !== domain) {
      throw new Error('Unexpected asset document');
    }
    writeAsset(this.vault.store, domain, decodeImage(doc._attachments?.[file]?.data), file);
    return true;
  }

  private async pullReferencedAssets(doc: CouchVaultDoc, assets: AssetSync) {
    if (!this.syncable(doc) || typeof doc.markdown !== 'string' || !doc.markdown.includes('Assets/')) return;
    const local = assets.files(doc.domain);
    if (!local) return;
    for (const match of doc.markdown.matchAll(/!\[[^\]\n]*\]\((?:[^():\n]*\/)?Assets\/([^/)\n]+)\)/g)) {
      const file = match[1];
      if (!local.has(file) && assetFile.test(file)) {
        await assets.run(`pull ${doc.domain}/Assets/${file}`, () => this.pullAsset(doc.domain, file));
      }
    }
  }

  private toCouchDoc(note: VaultNoteRecord, rev: string | null): CouchVaultDoc {
    const doc: CouchVaultDoc = {
      _id: note.id,
      type: 'vault_note',
      folder: note.folder,
      title: note.title,
      is_proposal: Boolean(note.is_proposal),
      domain: note.domain as DomainName,
      project_id: note.project_id,
      author: note.author,
      status: note.status,
      version: note.version,
      autosave_stamp: note.autosave_stamp,
      autosave_sha: note.autosave_stamp ? sha256(note.markdown) : undefined,
      tags: parseTags(note.tags_json),
      markdown: note.markdown,
      updated_at: note.updated_at,
    };
    if (rev) doc._rev = rev;
    return doc;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Sends the note's current state. Notes outside the allowlist are never serialised. */
  public pushNote(id: string): Promise<boolean> {
    if (!this.isEnabled()) return Promise.resolve(false);
    return this.enqueue(async () => {
      const assets = new AssetSync(this.vault);
      const pushed = await this.doPush(id, assets);
      if (assets.error) this.lastError = [this.lastError, assets.error].filter(Boolean).join('; ');
      return pushed;
    });
  }

  /** Tombstones a note that was deleted on disk and had been pushed before. */
  public removeNote(id: string): Promise<boolean> {
    if (!this.isEnabled()) return Promise.resolve(false);
    return this.enqueue(() => this.doRemove(id));
  }

  private async attempt(task: () => Promise<boolean>): Promise<boolean> {
    try {
      await this.ensureDatabase();
      const sent = await task();
      this.connected = true;
      this.lastError = null;
      if (sent) this.lastSyncAt = new Date().toISOString();
      return sent;
    } catch (err) {
      this.connected = false;
      this.lastError = (err as Error).message;
      return false;
    }
  }

  private doPush(id: string, assets: AssetSync): Promise<boolean> {
    return this.attempt(async () => {
      let note = this.db.getVaultNote(id);
      if (!note || note.deleted_at || !this.syncable(note)) return false;
      if (note.couch_rev && note.couch_sha && note.couch_sha === note.disk_sha) return false;
      const put = (rev: string | null) =>
        this.request(this.docUrl(id), { method: 'PUT', body: JSON.stringify(this.toCouchDoc(note!, rev)) });

      let res = await put(note.couch_rev);
      if (res.status === 409) {
        const remoteRes = await this.request(this.docUrl(id), { method: 'GET' });
        if (!remoteRes.ok) {
          if (remoteRes.status !== 404) throw new Error(`CouchDB GET ${id} failed: HTTP ${remoteRes.status}`);
          res = await put(null);
        } else {
          const remote = (await remoteRes.json()) as CouchVaultDoc;
          if (!isVaultDoc(remote)) throw new Error(`CouchDB document ${id} is not a vault note`);
          // Someone else wrote it: a different text is kept as a conflict copy before ours goes up.
          const same = normalizeBody(String(remote.markdown ?? '')) === note.markdown;
          const outcome = this.applyRemoteDoc(remote, true);
          if (outcome !== 'refused') await this.pullReferencedAssets(remote, assets);
          if (outcome === 'applied') return true;
          if (outcome === 'refused' && !same) return false;
          note = this.db.getVaultNote(id)!;
          res = await put(remote._rev ?? null);
        }
      }
      if (!res.ok) throw new Error(`CouchDB PUT ${id} failed: HTTP ${res.status}`);
      const payload = (await res.json()) as { rev?: string };
      // A move during PUT can leave the file hash unchanged.
      if (payload.rev) {
        const current = this.db.getVaultNote(id);
        this.vault.setCouchState(id, payload.rev, current?.folder === note.folder ? note.disk_sha : null);
      }
      return true;
    });
  }

  private doRemove(id: string): Promise<boolean> {
    return this.attempt(async () => {
      const note = this.db.getVaultNote(id);
      if (!note?.deleted_at || !note.couch_rev || !this.allowedDomains.has(note.domain)) return false;
      const current = await this.request(this.docUrl(id), { method: 'GET' });
      if (current.ok) {
        const remote = await current.json();
        if (!isVaultDoc(remote) || remote._id !== id || (remote.domain || 'PERSONAL') !== note.domain || !remote._rev) {
          throw new Error(`Refusing to delete mismatched CouchDB note ${id}`);
        }
        if (!this.db.getVaultNote(id)?.deleted_at) return false;
        const { _rev } = remote;
        const res = await this.request(`${this.docUrl(id)}?rev=${encodeURIComponent(_rev)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`CouchDB DELETE ${id} failed: HTTP ${res.status}`);
      } else if (current.status !== 404) {
        throw new Error(`CouchDB GET ${id} failed: HTTP ${current.status}`);
      }
      this.vault.setCouchState(id, null, null);
      return true;
    });
  }

  private applyRemoteDoc(doc: CouchVaultDoc, localChanged = false): RemoteOutcome {
    const local = this.db.getVaultNote(doc._id);
    const domain = doc.domain || 'PERSONAL';
    if (!this.allowedDomains.has(domain) || (local && !this.allowedDomains.has(local.domain))) {
      return 'refused';
    }
    return this.vault.applyRemote({
      id: doc._id,
      folder: doc.folder || 'Notes',
      title: doc.title || doc._id,
      isProposal: Boolean(doc.is_proposal),
      domain,
      projectId: doc.project_id ?? null,
      author: doc.author || 'kaiserdrake',
      status: doc.status || (doc.is_proposal ? 'review' : 'evergreen'),
      tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
      markdown: typeof doc.markdown === 'string' ? doc.markdown : '',
      version: doc.version,
      // Another CouchDB editor may have changed the body but left our metadata intact.
      autosaveStamp: doc.autosave_sha && doc.autosave_sha !== sha256(String(doc.markdown ?? ''))
        ? null : doc.autosave_stamp,
      couchRev: doc._rev || '',
      updatedAt: doc.updated_at || new Date().toISOString(),
    }, { localChanged });
  }

  /** What the hub knew about each note, to tell whether it moved while a request was in flight. */
  private snapshot(): Map<string, string> {
    return new Map(this.db.listVaultNotes().map((n) => [n.id, `${n.couch_rev} ${n.version} ${n.disk_sha} ${n.folder}`]));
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
    const assets = new AssetSync(this.vault);

    try {
      await this.ensureDatabase();
      const before = this.snapshot();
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
      const remoteAssets = new Map<string, Set<string>>();
      for (const row of body.rows || []) {
        const doc = row.doc as { type?: string; _id?: string; domain?: string } | undefined;
        if (doc?.type === 'vault_asset' && doc._id === row.id && isDomain(doc.domain) && this.syncable({ domain: doc.domain })) {
          const prefix = `asset:${doc.domain}:`;
          const file = row.id.slice(prefix.length);
          if (row.id.startsWith(prefix) && assetFile.test(file)) {
            const files = remoteAssets.get(doc.domain) ?? new Set<string>();
            files.add(file);
            remoteAssets.set(doc.domain, files);
          }
        }
        if (isVaultDoc(row.doc)) {
          remoteById.set(row.doc._id, row.doc);
        }
      }

      // Queued with the pushes, so none of them is half done while the two sides are compared.
      await this.enqueue(async () => {
        const now = this.snapshot();
        // A note saved since the request was sent is newer than the answer: next round.
        const moved = (id: string) => now.has(id) && now.get(id) !== before.get(id);

        // Reconcile assets before publishing notes that may reference them.
        for (const domain of this.allowedDomains) {
          if (!isDomain(domain)) continue;
          const local = assets.files(domain);
          if (!local) continue;
          const remote = remoteAssets.get(domain) ?? new Set<string>();
          for (const file of remote) {
            if (local.has(file)) continue;
            if (await assets.run(`pull ${domain}/Assets/${file}`, () => this.pullAsset(domain, file))) pulled++;
          }
          for (const file of local) {
            if (remote.has(file)) continue;
            if (await assets.run(`push ${domain}/Assets/${file}`, () => this.putAsset(domain, file))) pushed++;
          }
        }

        // 1. Reconcile remote -> local (and push local if it changed)
        for (const [id, remoteDoc] of remoteById.entries()) {
          if (moved(id)) continue;
          const local = this.db.getVaultNote(id);
          if (local?.deleted_at) {
            if (local.couch_rev && (await this.doRemove(id))) pushed++;
            continue;
          }
          if (local && local.couch_rev === remoteDoc._rev) {
            if (await this.doPush(id, assets)) pushed++;
            continue;
          }
          const outcome = this.applyRemoteDoc(remoteDoc);
          if (outcome !== 'refused') await this.pullReferencedAssets(remoteDoc, assets);
          if (outcome === 'applied') pulled++;
          else if (outcome === 'local' && (await this.doPush(id, assets))) pushed++;
        }

        // 2. Push local-only notes to remote
        for (const local of this.db.listVaultNotes()) {
          if (remoteById.has(local.id) || moved(local.id) || !this.syncable(local)) continue;
          if (local.couch_rev) this.vault.setCouchState(local.id, null, null);
          if (await this.doPush(local.id, assets)) pushed++;
        }
      });

      this.connected = true;
      this.lastError = assets.error;
      this.lastSyncAt = new Date().toISOString();
      this.syncedCount = this.db.listVaultNotes().length;
      if (this.lastError) return { ok: false, pulled, pushed, error: this.lastError };
      return { ok: true, pulled, pushed };
    } catch (err) {
      const msg = [(err as Error).message, assets.error].filter(Boolean).join('; ');
      this.connected = false;
      this.lastError = msg;
      return { ok: false, pulled, pushed, error: msg };
    } finally {
      this.syncing = false;
    }
  }
}
