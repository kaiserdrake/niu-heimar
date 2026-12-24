// Installed plugin packages: registry, versions, domain switches and asset tokens.
// Everything lives under $NIU_STATE_DIR/plugins. Package files are written once and never edited.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DOMAINS, normalizeLabel, shortcutKey, type DomainName, type PluginManifestV2,
} from '@9hub/plugin-sdk/v2';
import { BUILTIN_PLUGIN_IDS } from '../pluginRoutes.js';
import { extractArchive } from './archive.js';
import { downloadPackage, parsePackageUrl, type Transport } from './download.js';
import { PluginError } from './errors.js';
import { copyFolder, fingerprintFiles, inspectFolder, readLinkedManifest, resolveFolder, sha256 } from './folder.js';
import { ownNetworkOrigins, type Resolve } from './netguard.js';

export type PluginSource =
  | { type: 'url'; url: string }
  | { type: 'folder'; path: string }
  | { type: 'link'; path: string };

export type SourceInput = { url: string } | { path: string; link?: boolean };

interface Release {
  /** Folder under packages/<id>. Null for a linked plugin, whose files stay where they are. */
  dir: string | null;
  manifest: PluginManifestV2;
  source: PluginSource;
  fingerprint: string;
  archiveSha256?: string;
  files: number;
  unpackedBytes: number;
  /** Unguessable asset addresses, one with the manifest's network hosts and one without. */
  tokens: { net: string; noNet: string };
  installedAt: string;
}

interface Entry {
  current: Release;
  previous: Release | null;
  pending: Release | null;
  enabled: boolean;
  /** The user has enabled or approved `current`. Until then an update just replaces it. */
  approved: boolean;
  /** PERSONAL and EXTRAS switches. Null until first enabled or chosen. */
  domains: DomainName[] | null;
  /** The separate WORK switch. */
  allowedInWork: boolean;
  /** The plugin enabled first keeps a contested command name. */
  enabledAt: number | null;
  installedAt: string;
  updatedAt: string;
}

interface Registry {
  version: 1;
  plugins: Record<string, Entry>;
  /** Removed plugins whose saved preferences every browser should delete. */
  purged: Record<string, string>;
}

export interface PermissionChanges {
  name: string[];
  source: string[];
  capabilities: string[];
  network: string[];
  domains: string[];
  commands: string[];
  shortcuts: string[];
  imageActions: string[];
}

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  manifest: PluginManifestV2;
  source: PluginSource;
  /** False for a linked plugin. */
  pinned: boolean;
  fingerprint: string;
  archiveSha256?: string;
  files: number;
  unpackedBytes: number;
  enabled: boolean;
  enabledAt: number | null;
  domains: DomainName[];
  allowedInWork: boolean;
  status: 'ok' | 'broken';
  error?: string;
  /** Base address of the plugin's files for each domain it is currently on in. */
  assetBase: Partial<Record<DomainName, string>>;
  pending: (Pick<Release, 'manifest' | 'source' | 'fingerprint' | 'archiveSha256' | 'files' | 'unpackedBytes'>
    & { version: string; changes: PermissionChanges }) | null;
  previous: { version: string; fingerprint: string } | null;
  installedAt: string;
  updatedAt: string;
}

export interface StatePatch {
  enabled?: boolean;
  domains?: DomainName[];
  allowedInWork?: boolean;
  /** Required to enable: the fingerprint shown on the review screen. */
  fingerprint?: string;
}

export interface StoreOptions {
  stateDir: string;
  transport?: Transport;
  resolve?: Resolve;
  onChange?: (id: string) => void;
}

export const ASSET_PREFIX = '/plugin-assets/';

const added = (from: readonly string[], to: readonly string[]) => to.filter(value => !from.includes(value));

function commandNames(manifest: PluginManifestV2) {
  return (manifest.commands ?? []).flatMap(command => [command.slash, ...(command.aliases ?? [])]
    .filter((label): label is string => !!label)
    // Accepting text takes more from the prompt, so it counts as a new name.
    .flatMap(label => [normalizeLabel(label), ...(command.args ? [normalizeLabel(label) + ' <text>'] : [])]));
}

/** Where a release is downloaded from, if it has an address. */
const address = (source?: PluginSource) => source?.type === 'url' ? new URL(source.url).href : undefined;

/** What `to` asks for that `from` did not. Any entry needs the user's approval again. */
export function permissionChanges(
  from: PluginManifestV2, to: PluginManifestV2, fromSource?: PluginSource, toSource?: PluginSource,
): PermissionChanges {
  const shortcuts = (m: PluginManifestV2) => (m.commands ?? []).flatMap(c => c.shortcut ? [shortcutKey(c.shortcut)] : []);
  return {
    name: from.name === to.name ? [] : [from.name + ' → ' + to.name],
    // The same site can hold anyone's releases, so a new address is the user's to approve.
    source: address(toSource) && address(toSource) !== address(fromSource) ? [address(toSource)!] : [],
    capabilities: added(from.capabilities, to.capabilities),
    network: added(from.network ?? [], to.network ?? []),
    domains: added(from.domains, to.domains),
    commands: added(commandNames(from), commandNames(to)),
    shortcuts: added(shortcuts(from), shortcuts(to)),
    imageActions: added((from.imageActions ?? []).map(a => a.id), (to.imageActions ?? []).map(a => a.id)),
  };
}

const needsApproval = (changes: PermissionChanges) => Object.values(changes).some(list => list.length);
const newToken = () => randomBytes(24).toString('base64url');
const now = () => new Date().toISOString();
const notFound = () => new PluginError(404, 'not_found', 'Unknown plugin');
const linkedOnly = () => new PluginError(409, 'linked', 'A linked plugin follows its folder; reload to pick up a new build');

interface Staged { release: Omit<Release, 'dir'>; staging: string | null }

export class PluginStore {
  readonly root: string;
  private readonly registryFile: string;
  private readonly packagesDir: string;
  private readonly stagingDir: string;
  private queue: Promise<unknown> = Promise.resolve();
  private cached?: { key: string; registry: Registry };

  constructor(private readonly options: StoreOptions) {
    fs.mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
    this.root = path.join(options.stateDir, 'plugins');
    this.registryFile = path.join(this.root, 'registry.json');
    this.packagesDir = path.join(this.root, 'packages');
    this.stagingDir = path.join(this.root, 'staging');
  }

  // Registry file

  private read(): Registry {
    let text: string;
    try { text = fs.readFileSync(this.registryFile, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, plugins: {}, purged: {} };
      throw error;
    }
    // A damaged registry is never overwritten.
    const registry = JSON.parse(text) as Registry;
    if (registry?.version !== 1 || !registry.plugins || !registry.purged)
      throw new PluginError(500, 'registry', 'The plugin registry is damaged: ' + this.registryFile);
    return registry;
  }

  /** For asset requests, which arrive many at a time. */
  private readCached(): Registry {
    const stat = fs.statSync(this.registryFile, { bigint: true, throwIfNoEntry: false });
    const key = stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : '';
    if (this.cached?.key !== key) this.cached = { key, registry: this.read() };
    return this.cached.registry;
  }

  private save(registry: Registry) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const tmp = this.registryFile + '.' + newToken();
    try {
      fs.writeFileSync(tmp, JSON.stringify(registry, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, this.registryFile);
    } finally { fs.rmSync(tmp, { force: true }); }
    this.cached = undefined;
  }

  /** One change at a time. Unreferenced package folders are deleted after the registry is saved. */
  private mutate<T>(fn: (registry: Registry) => T | Promise<T>): Promise<T> {
    const run = async () => {
      const registry = this.read();
      const before = JSON.stringify(registry);
      const result = await fn(registry);
      if (JSON.stringify(registry) !== before) {
        this.save(registry);
        this.collectGarbage(registry);
      }
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private collectGarbage(registry: Registry) {
    if (!fs.existsSync(this.packagesDir)) return;
    for (const id of fs.readdirSync(this.packagesDir)) {
      const entry = Object.hasOwn(registry.plugins, id) ? registry.plugins[id] : undefined;
      const keep = new Set([entry?.current.dir, entry?.previous?.dir, entry?.pending?.dir]);
      const folder = path.join(this.packagesDir, id);
      for (const dir of fs.readdirSync(folder))
        if (!keep.has(dir)) fs.rmSync(path.join(folder, dir), { recursive: true, force: true });
      if (!entry) fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  private entry(registry: Registry, id: string): Entry {
    if (!Object.hasOwn(registry.plugins, id)) throw notFound();
    return registry.plugins[id];
  }

  // Staging

  private cleanStaging() {
    if (!fs.existsSync(this.stagingDir)) return;
    for (const name of fs.readdirSync(this.stagingDir)) {
      const folder = path.join(this.stagingDir, name);
      // Leftovers of a stopped hub. Recent ones may belong to an install in progress.
      if (Date.now() - fs.statSync(folder).mtimeMs > 3_600_000) fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  private async refuseOwnHosts(manifest: PluginManifestV2, requestHost?: string) {
    const own = await ownNetworkOrigins(manifest.network ?? [], requestHost, this.options.resolve);
    if (own.length) throw new PluginError(400, 'network_refused',
      'The plugin asks for network access to this machine: ' + own.join(', '));
  }

  /** Downloads or copies a package and checks it, without touching the registry. */
  private async stage(source: PluginSource, requestHost?: string): Promise<Staged> {
    this.cleanStaging();
    let staging: string | null = null;
    const newStaging = () => {
      staging = path.join(this.stagingDir, newToken());
      fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
      return staging;
    };
    try {
      let archiveSha256: string | undefined;
      let folder: string;
      if (source.type === 'url') {
        const data = await downloadPackage(source.url, { transport: this.options.transport });
        archiveSha256 = sha256(data);
        folder = newStaging();
        await extractArchive(data, folder);
      } else if (source.type === 'folder') {
        folder = newStaging();
        copyFolder(source.path, folder);
      } else folder = source.path;
      const { manifest, files, unpackedBytes } = await inspectFolder(folder);
      if (BUILTIN_PLUGIN_IDS.includes(manifest.id))
        throw new PluginError(409, 'builtin_id', `"${manifest.id}" is the id of a built-in plugin`);
      await this.refuseOwnHosts(manifest, requestHost);
      return {
        staging,
        release: {
          manifest, source, files: files.length, unpackedBytes, archiveSha256,
          fingerprint: source.type === 'link' ? readLinkedManifest(folder).fingerprint : fingerprintFiles(folder, files),
          tokens: { net: newToken(), noNet: newToken() },
          installedAt: now(),
        },
      };
    } catch (error) {
      if (staging) fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  private commit({ release, staging }: Staged): Release {
    if (!staging) return { ...release, dir: null };
    const dir = newToken();
    const folder = path.join(this.packagesDir, release.manifest.id);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.renameSync(staging, path.join(folder, dir));
    return { ...release, dir };
  }

  private discardStaging(staged: Staged) {
    if (staged.staging) fs.rmSync(staged.staging, { recursive: true, force: true });
  }

  private sourceOf(input: SourceInput): PluginSource {
    if ('url' in input) {
      parsePackageUrl(input.url.trim());
      return { type: 'url', url: input.url.trim() };
    }
    return { type: input.link ? 'link' : 'folder', path: resolveFolder(input.path, this.options.stateDir) };
  }

  // Views

  private activeDomains(entry: Entry): DomainName[] {
    const declared = entry.current.manifest.domains;
    return DOMAINS.filter(domain => declared.includes(domain)
      && (domain === 'WORK' ? entry.allowedInWork : entry.domains?.includes(domain)));
  }

  private view(id: string, entry: Entry, error?: string): InstalledPlugin {
    const { current, pending, previous } = entry;
    if (!error && current.dir && !fs.existsSync(path.join(this.packagesDir, id, current.dir)))
      error = 'The installed files are missing';
    const domains = this.activeDomains(entry);
    const assetBase: InstalledPlugin['assetBase'] = {};
    if (entry.enabled && !error) for (const domain of domains)
      assetBase[domain] = ASSET_PREFIX + (domain === 'WORK' ? current.tokens.noNet : current.tokens.net) + '/';
    return {
      id,
      name: current.manifest.name,
      version: current.manifest.version,
      manifest: current.manifest,
      source: current.source,
      pinned: current.source.type !== 'link',
      fingerprint: current.fingerprint,
      archiveSha256: current.archiveSha256,
      files: current.files,
      unpackedBytes: current.unpackedBytes,
      enabled: entry.enabled,
      enabledAt: entry.enabledAt,
      domains,
      allowedInWork: entry.allowedInWork,
      status: error ? 'broken' : 'ok',
      error,
      assetBase,
      pending: pending && {
        version: pending.manifest.version,
        manifest: pending.manifest,
        source: pending.source,
        fingerprint: pending.fingerprint,
        archiveSha256: pending.archiveSha256,
        files: pending.files,
        unpackedBytes: pending.unpackedBytes,
        changes: permissionChanges(current.manifest, pending.manifest, current.source, pending.source),
      },
      previous: previous && { version: previous.manifest.version, fingerprint: previous.fingerprint },
      installedAt: entry.installedAt,
      updatedAt: entry.updatedAt,
    };
  }

  /** Makes `release` current. An approved current version is kept for rollback. */
  private apply(entry: Entry, release: Release, approved: boolean) {
    entry.previous = entry.approved ? entry.current : null;
    entry.current = release;
    entry.pending = null;
    entry.approved = approved;
    this.trimSwitches(entry);
  }

  private trimSwitches(entry: Entry) {
    const declared = entry.current.manifest.domains;
    entry.domains = entry.domains && entry.domains.filter(domain => declared.includes(domain));
    // A version that drops WORK and a later one that adds it again needs the switch again.
    if (!declared.includes('WORK')) entry.allowedInWork = false;
    entry.updatedAt = now();
  }

  /** Re-reads the manifest of a linked folder. New permissions wait for approval. */
  private refreshLinked(id: string, entry: Entry): string | undefined {
    const { current } = entry;
    if (current.source.type !== 'link') return;
    try {
      const { manifest, fingerprint } = readLinkedManifest(current.source.path);
      if (manifest.id !== id) return 'The folder now holds a different plugin: ' + manifest.id;
      if (fingerprint === current.fingerprint) entry.pending = null;
      else if (entry.approved && needsApproval(permissionChanges(current.manifest, manifest))) {
        if (entry.pending?.fingerprint !== fingerprint)
          entry.pending = { ...current, manifest, fingerprint, installedAt: now() };
      } else {
        entry.current = { ...current, manifest, fingerprint };
        entry.pending = null;
        this.trimSwitches(entry);
      }
    } catch (error) {
      return error instanceof PluginError ? error.message : 'The linked folder cannot be read';
    }
  }

  // Operations

  async list(): Promise<{ plugins: InstalledPlugin[]; purged: { id: string; at: string }[] }> {
    return this.mutate(registry => ({
      plugins: Object.entries(registry.plugins)
        .map(([id, entry]) => {
          const error = this.refreshLinked(id, entry);
          return this.view(id, entry, error);
        })
        // Enabled ones first, in the order they claimed their command names.
        .sort((a, b) => (a.enabledAt ?? Infinity) - (b.enabledAt ?? Infinity) || a.installedAt.localeCompare(b.installedAt)),
      purged: Object.entries(registry.purged).map(([id, at]) => ({ id, at })),
    }));
  }

  async get(id: string): Promise<InstalledPlugin> {
    return this.mutate(registry => {
      const entry = this.entry(registry, id);
      const error = this.refreshLinked(id, entry);
      return this.view(id, entry, error);
    });
  }

  private async changed<T>(id: string, result: Promise<T>): Promise<T> {
    const value = await result;
    this.options.onChange?.(id);
    return value;
  }

  async install(input: SourceInput, requestHost?: string): Promise<InstalledPlugin> {
    const staged = await this.stage(this.sourceOf(input), requestHost);
    const { id } = staged.release.manifest;
    try {
      return await this.changed(id, this.mutate(registry => {
        if (Object.hasOwn(registry.plugins, id))
          throw new PluginError(409, 'duplicate_id', `"${id}" is already installed. Update it, or remove it first.`);
        const at = now();
        const entry: Entry = {
          current: this.commit(staged), previous: null, pending: null, enabled: false, approved: false,
          domains: null, allowedInWork: false, enabledAt: null, installedAt: at, updatedAt: at,
        };
        registry.plugins[id] = entry;
        return this.view(id, entry);
      }));
    } finally { this.discardStaging(staged); }
  }

  async setState(id: string, patch: StatePatch, requestHost?: string): Promise<InstalledPlugin> {
    return this.changed(id, this.mutate(async registry => {
      const entry = this.entry(registry, id);
      const linkError = this.refreshLinked(id, entry);
      const { manifest, fingerprint } = entry.current;
      const enabling = patch.enabled === true && !entry.enabled;

      const wanted = patch.domains;
      if (wanted?.some(domain => !manifest.domains.includes(domain)))
        throw new PluginError(400, 'domain_not_declared', 'The plugin does not support that domain');
      let work = patch.allowedInWork ?? (wanted ? wanted.includes('WORK') && entry.allowedInWork : entry.allowedInWork);
      if (wanted?.includes('WORK') && !(patch.allowedInWork ?? entry.allowedInWork))
        throw new PluginError(400, 'work_not_allowed', 'WORK is a separate switch: also send allowedInWork');
      if (work && !manifest.domains.includes('WORK'))
        throw new PluginError(400, 'domain_not_declared', 'The plugin does not declare WORK');

      if (enabling) {
        if (linkError || this.view(id, entry).status === 'broken')
          throw new PluginError(409, 'broken', linkError ?? 'The installed files are missing');
        if (patch.fingerprint !== fingerprint)
          throw new PluginError(409, 'fingerprint_mismatch', 'The plugin changed since it was reviewed. Review it again.');
        await this.refuseOwnHosts(manifest, requestHost);
        entry.approved = true;
        entry.enabledAt = Date.now();
        entry.domains ??= manifest.domains.filter(domain => domain !== 'WORK');
      }
      if (patch.enabled !== undefined) entry.enabled = patch.enabled;
      if (patch.enabled === false) entry.enabledAt = null;
      if (wanted) entry.domains = wanted.filter(domain => domain !== 'WORK');
      entry.allowedInWork = work;
      entry.updatedAt = now();
      return this.view(id, entry, linkError);
    }));
  }

  /** Fetches the same source again, or a new release of it. New permissions wait for approval. */
  async update(id: string, input: SourceInput | undefined, requestHost?: string):
    Promise<{ plugin: InstalledPlugin; applied: boolean; unchanged: boolean }> {
    const { current: before, pending } = this.entry(this.read(), id);
    if (before.source.type === 'link') throw linkedOnly();
    // With no new address, check the latest one known: a waiting update is not dropped by looking again.
    const source = input ? this.sourceOf(input) : (pending ?? before).source;
    // Another source could hand this id, with its saved data and approval, to someone else's code.
    const sameSource = before.source.type === 'url'
      ? source.type === 'url' && new URL(source.url).origin === new URL(before.source.url).origin
      : source.type === 'folder' && source.path === before.source.path;
    if (!sameSource) throw new PluginError(409, 'other_source',
      'An update must come from the same site or folder. Remove the plugin to install it from elsewhere.');
    const staged = await this.stage(source, requestHost);
    try {
      if (staged.release.manifest.id !== id)
        throw new PluginError(409, 'id_mismatch', 'The package holds a different plugin: ' + staged.release.manifest.id);
      return await this.changed(id, this.mutate(registry => {
        const entry = this.entry(registry, id);
        if (staged.release.fingerprint === entry.current.fingerprint) {
          // The same files from another address: later updates would follow it, so ask first.
          if (entry.approved && address(source) !== address(entry.current.source)) {
            entry.pending = { ...entry.current, source };
            return { plugin: this.view(id, entry), applied: false, unchanged: false };
          }
          entry.current.source = source;
          entry.pending = null;
          return { plugin: this.view(id, entry), applied: false, unchanged: true };
        }
        const release = this.commit(staged);
        const wait = entry.approved && needsApproval(
          permissionChanges(entry.current.manifest, release.manifest, entry.current.source, release.source));
        if (wait) entry.pending = release;
        // Without new permissions an approved plugin stays approved.
        else this.apply(entry, release, entry.approved);
        return { plugin: this.view(id, entry), applied: !wait, unchanged: false };
      }));
    } finally { this.discardStaging(staged); }
  }

  async approve(id: string, fingerprint: string, requestHost?: string): Promise<InstalledPlugin> {
    return this.changed(id, this.mutate(async registry => {
      const entry = this.entry(registry, id);
      this.refreshLinked(id, entry);
      const { pending } = entry;
      if (!pending) throw new PluginError(409, 'nothing_pending', 'There is no update waiting for approval');
      if (pending.fingerprint !== fingerprint)
        throw new PluginError(409, 'fingerprint_mismatch', 'The update changed since it was reviewed. Review it again.');
      await this.refuseOwnHosts(pending.manifest, requestHost);
      // Identical files keep the previous version as it is.
      if (pending.source.type === 'link' || pending.fingerprint === entry.current.fingerprint) {
        entry.current = pending;
        entry.pending = null;
        this.trimSwitches(entry);
      } else this.apply(entry, pending, true);
      return this.view(id, entry);
    }));
  }

  async discard(id: string): Promise<InstalledPlugin> {
    return this.changed(id, this.mutate(registry => {
      const entry = this.entry(registry, id);
      if (entry.current.source.type === 'link') throw linkedOnly();
      entry.pending = null;
      return this.view(id, entry);
    }));
  }

  /** Swaps back to the previous version. Both were approved, so this can be undone the same way. */
  async rollback(id: string): Promise<InstalledPlugin> {
    return this.changed(id, this.mutate(registry => {
      const entry = this.entry(registry, id);
      const { previous } = entry;
      if (!previous) throw new PluginError(409, 'no_previous', 'There is no previous version');
      this.apply(entry, previous, true);
      return this.view(id, entry);
    }));
  }

  /** Deletes the hub's copy only; a linked or source folder is never touched. */
  async remove(id: string, deletePreferences: boolean): Promise<void> {
    await this.changed(id, this.mutate(registry => {
      this.entry(registry, id);
      delete registry.plugins[id];
      if (deletePreferences) registry.purged[id] = now();
    }));
  }

  /** The folder behind an asset token, or null when the plugin is off for what the token stands for. */
  asset(token: string): { root: string; linked: boolean; network: string[] } | null {
    for (const [id, entry] of Object.entries(this.readCached().plugins)) {
      const { current } = entry;
      const work = current.tokens.noNet === token;
      if (!work && current.tokens.net !== token) continue;
      const domains = this.activeDomains(entry);
      if (!entry.enabled || !domains.some(domain => (domain === 'WORK') === work)) return null;
      const linked = current.source.type === 'link';
      return {
        root: current.source.type === 'link' ? current.source.path : path.join(this.packagesDir, id, current.dir!),
        linked,
        network: work ? [] : current.manifest.network ?? [],
      };
    }
    return null;
  }
}
