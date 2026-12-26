/**
 * Two-way git sync of the vault with a private repository (docs/VAULT-SYNC.md).
 *
 * Git only ever works on a bare repository outside the vault: there is no work tree, so no checkout,
 * hooks, filters or symlinks can act on vault files. Node reads and writes those itself, and merges
 * happen in the object database, so a note never holds conflict markers.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../guard.js';
import { expandHome, isDomain, VAULT_DOMAINS } from '../vaultfs.js';
import { parseNote, patchFields } from './frontmatter.js';
import type { VaultService } from './service.js';
import { blobId, Changed, conflictName, MAX_SYNC_BYTES, VaultDisk, type Operation, type Plan } from './syncFs.js';

export interface VaultSyncConfig {
  enabled: boolean;
  /** `git@host:owner/repo.git` or `ssh://git@host/owner/repo.git`, on another machine. */
  remote: string;
  branch: string;
  gitDir: string;
  keyFile: string;
  knownHostsFile: string;
  /** Local changes are pushed once the vault has been quiet this long. */
  settleMinutes: number;
  remoteCheckSeconds: number;
}

export interface VaultSyncStatus {
  enabled: boolean;
  running: boolean;
  remote: string | null;
  lastAttempt: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  ahead: number;
  behind: number;
  /** Incoming deletes waiting for a person. Nothing is applied or pushed meanwhile. */
  held: { token: string; paths: string[] } | null;
  /** Paths that stay in the repository or the vault but are not mirrored, with the reason. */
  skipped: string[];
}

export interface GitSyncOptions {
  /** For tests: accept a bare repository on this disk. Deliberately not something the config file can set. */
  allowLocalRemote?: boolean;
  /** Why the configuration could not be read, shown in the status. */
  configError?: string;
  /** How long a file must be unchanged before it is committed. */
  fileSettleMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

export const VAULT_SYNC_DEFAULTS: VaultSyncConfig = {
  enabled: false,
  remote: '',
  branch: 'main',
  gitDir: '~/.local/state/niu-heimar/vault.git',
  keyFile: '~/.config/niu-heimar/vault-sync/id_ed25519',
  knownHostsFile: '~/.config/niu-heimar/vault-sync/known_hosts',
  settleMinutes: 3,
  remoteCheckSeconds: 60,
};

const HELD_COUNT = 5;
const HELD_SHARE = 0.2;
const MAX_ATTEMPTS = 3;
/** Agents that never stop writing must not postpone a push forever. */
const MAX_DIRTY_MS = 30 * 60_000;
const GIT_TIMEOUT_MS = 120_000;
/** How long a moved-aside original is watched for a program that was still writing to it. */
const LATE_WRITE_MS = 10 * 60_000;
/** `ssh://user@host[:port]/path` or `user@host:path`. Without the colon git would read a local folder. */
const SSH_REMOTE = /^(?:ssh:\/\/[A-Za-z0-9_][\w.-]*@([A-Za-z0-9][A-Za-z0-9.-]*)(?::\d+)?\/|[A-Za-z0-9_][\w.-]*@([A-Za-z0-9][A-Za-z0-9.-]*):)[\w./~-]+$/;
const LOOPBACK = /^(?:localhost(?:\.localdomain)?\.?|127(?:\.\d+){0,3}|0+(?:\.0+){0,3})$/i;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const HUB_FIELDS = ['status', 'version', 'updated_at'] as const;
/** Vim swap and backup files, its write probe, and other editors' temporaries. */
const TEMP_NAME = /(?:\.sw[a-px]|~|\.tmp|\.temp|\.part|\.crswap)$|^4913$|^#.*#$/i;

interface Entry { mode: string; oid: string; size: number }
type Tree = Map<string, Entry>;
/** What still flags a note: copies not yet deleted, and the hash of a kept text not yet changed. */
interface OpenConflict { copies: string[]; body?: string }
interface Conflict { rel: string; copy?: string }
interface Displaced { keep: string; rel: string; oid: string; at: number; discard: boolean }
interface State { lastSuccess: string | null; open: Record<string, OpenConflict>; displaced: Displaced[] }
interface Change { rel: string; before?: Entry; after?: Entry; content?: Buffer }

export function loadVaultSyncConfig(file: string): VaultSyncConfig {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...VAULT_SYNC_DEFAULTS };
    throw err;
  }
  let parsed: Partial<VaultSyncConfig>;
  try {
    parsed = JSON.parse(raw) as Partial<VaultSyncConfig>;
  } catch {
    // The parser's message quotes the file, which may hold a pasted credential.
    throw new Error('the file is not valid JSON');
  }
  const merged = { ...VAULT_SYNC_DEFAULTS, ...parsed };
  merged.enabled = parsed.enabled === true;
  for (const key of ['remote', 'branch', 'gitDir', 'keyFile', 'knownHostsFile'] as const) {
    if (typeof merged[key] !== 'string') throw new Error(`vault-sync: ${key} must be text`);
  }
  for (const key of ['settleMinutes', 'remoteCheckSeconds'] as const) {
    if (typeof merged[key] !== 'number' || !(merged[key] >= 0)) throw new Error(`vault-sync: ${key} must be a number`);
  }
  merged.remoteCheckSeconds = Math.max(10, merged.remoteCheckSeconds);
  return merged;
}

/** What the dashboard may change. `gitDir` holds the sync state, so only the file sets it. */
export type VaultSyncSettings = Omit<VaultSyncConfig, 'gitDir'>;

export function editableSettings(config: VaultSyncConfig): VaultSyncSettings {
  const { enabled, remote, branch, keyFile, knownHostsFile, settleMinutes, remoteCheckSeconds } = config;
  // A rejected address may hold a token, so it is never sent back.
  return {
    enabled, remote: usableRemote(remote) ? remote : '', branch, keyFile, knownHostsFile, settleMinutes, remoteCheckSeconds,
  };
}

function usableRemote(url: string): boolean {
  const match = SSH_REMOTE.exec(url);
  return match !== null && !LOOPBACK.test(match[1] ?? match[2]);
}

/**
 * Checks the settings and writes them to the config file, keeping its other keys. Errors name the field
 * and never quote the value, which may be a pasted credential.
 */
export function saveVaultSyncConfig(file: string, input: Record<string, unknown>, vaultDir: string): VaultSyncConfig {
  // Throws on a file that cannot be read, rather than replace what someone wrote by hand.
  const previous = loadVaultSyncConfig(file);
  const keyDir = realish(path.dirname(expandHome(VAULT_SYNC_DEFAULTS.keyFile)));
  const text = (key: string) => {
    const value = input[key];
    if (typeof value !== 'string') throw new Error(`vault-sync: ${key} must be text`);
    return value.trim();
  };
  const whole = (key: string, min: number, max: number) => {
    const value = input[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`vault-sync: ${key} must be a whole number from ${min} to ${max}`);
    }
    return value;
  };
  if (typeof input.enabled !== 'boolean') throw new Error('vault-sync: enabled must be true or false');
  const settings: VaultSyncSettings = {
    enabled: input.enabled,
    remote: text('remote'),
    branch: text('branch'),
    keyFile: text('keyFile'),
    knownHostsFile: text('knownHostsFile'),
    settleMinutes: whole('settleMinutes', 0, 1440),
    remoteCheckSeconds: whole('remoteCheckSeconds', 10, 86_400),
  };
  if ((settings.enabled || settings.remote) && !usableRemote(settings.remote)) {
    throw new Error('vault-sync: remote must be an ssh address on another machine, such as git@github.com:owner/repo.git');
  }
  if (!/^[A-Za-z0-9_][\w./-]*$/.test(settings.branch) || /\.\.|\/\/|[./]$|\.lock$/.test(settings.branch)) {
    throw new Error('vault-sync: branch is not a valid branch name');
  }
  for (const key of ['keyFile', 'knownHostsFile'] as const) {
    const full = realish(plainPath(settings[key], key));
    if (isInside(realish(vaultDir), full)) throw new Error(`vault-sync: ${key} must be outside the vault`);
    // A personal key here would let the vault go to any repository it can write to.
    if (settings[key] !== previous[key] && !isInside(keyDir, full)) {
      throw new Error(`vault-sync: ${key} must be in ${path.dirname(VAULT_SYNC_DEFAULTS.keyFile)}; set other paths in the file`);
    }
  }

  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ ...current, ...settings }, null, 2)}\n`, { mode: 0o600, flush: true });
  fs.renameSync(temp, file);
  return loadVaultSyncConfig(file);
}

/** A path inside one of the three domain folders with no traversal, dot or temporary component. */
export function syncablePath(rel: string): boolean {
  const parts = rel.split('/');
  return parts.length > 1 && isDomain(parts[0]) && parts.every(part =>
    part !== '' && !part.startsWith('.') && !TEMP_NAME.test(part) && Buffer.byteLength(part) <= 255 &&
    !/[\\\u0000-\u001f\u007f\ufffd]/.test(part));
}

const isNote = (rel: string) => rel.toLowerCase().endsWith('.md');
const isRegular = (entry: Entry) => entry.mode === '100644' || entry.mode === '100755';
const same = (a?: Entry, b?: Entry) => a?.oid === b?.oid && a?.mode === b?.mode;
/** The entry, if the vault can hold it. Anything else stays in the repository only. */
const mirrored = (entry?: Entry) => entry && isRegular(entry) && entry.size <= MAX_SYNC_BYTES ? entry : undefined;

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolves symlinks of the existing part of a path. */
function realish(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realish(parent), path.basename(target));
  }
}

/** git passes GIT_SSH_COMMAND to a shell and ssh expands `%` and splits on spaces, so only plain paths. */
function plainPath(value: string, what: string): string {
  const full = path.resolve(expandHome(value));
  if (!/^[A-Za-z0-9/_.+@-]+$/.test(full)) throw new Error(`vault-sync: ${what} may not contain spaces or special characters`);
  return full;
}

/** Keeps our status, version and updated_at whatever the incoming header says. */
function keepHubFields(incoming: Buffer, hub: Record<string, unknown>): Buffer {
  const raw = incoming.toString('utf8');
  const parsed = parseNote(raw);
  if (parsed.error) {
    // A header that cannot be parsed cannot be patched: drop the hub-owned lines, from the header only.
    const open = /^\uFEFF?---[ \t]*(?:\r?\n|$)/.exec(raw);
    if (!open || parsed.header === undefined) return incoming;
    const header = parsed.header.replace(/^(?:status|version|updated_at)[ \t]*:.*(?:\r?\n|$)/gm, '');
    return Buffer.from(open[0] + header + raw.slice(open[0].length + parsed.header.length));
  }
  const fields = Object.fromEntries(HUB_FIELDS.map(key => [key, hub[key]]));
  if (HUB_FIELDS.every(key => JSON.stringify(parsed.meta[key]) === JSON.stringify(fields[key]))) return incoming;
  return Buffer.from(patchFields(raw, fields, parsed));
}

/** For a note the hub has not indexed: a decision does not carry over to different text. */
function headerAfterEdit(previous: Buffer, incoming: Buffer): Record<string, unknown> {
  const before = parseNote(previous.toString('utf8'));
  const decided = before.meta.status === 'approved' || before.meta.status === 'changes_requested';
  return decided && parseNote(incoming.toString('utf8')).body !== before.body
    ? { ...before.meta, status: 'review' } : before.meta;
}

/** A new file may not arrive already decided: the hub's decision log is what grants approval. */
function newNoteHeader(rel: string, incoming: Buffer): Buffer {
  const raw = incoming.toString('utf8');
  const parsed = parseNote(raw);
  if (parsed.error) return keepHubFields(incoming, {});
  const proposal = parsed.meta.is_proposal === true || /(^|\/)proposals\//i.test(rel);
  const status = parsed.meta.status;
  const next = status !== undefined && (proposal ? status !== 'draft' : String(status).toLowerCase() === 'approved')
    ? 'review' : status;
  if (next === status && parsed.meta.version === undefined && parsed.meta.updated_at === undefined) return incoming;
  return Buffer.from(patchFields(raw, { status: next, version: undefined, updated_at: undefined }, parsed));
}

export class VaultGitSync {
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly fileSettleMs: number;
  private readonly gitDir: string;
  private config: VaultSyncConfig;
  private readonly vaultDir: string;
  private state: State = { lastSuccess: null, open: {}, displaced: [] };
  private readonly disk: VaultDisk;
  private readonly options: GitSyncOptions;
  private lastAttempt: string | null = null;
  private lastError: string | null = null;
  private ahead = 0;
  private behind = 0;
  private held: VaultSyncStatus['held'] = null;
  private skipped = new Set<string>();
  private confirmed: string | null = null;
  private current: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private started = false;
  private readonly abort = new AbortController();
  private fingerprint: string | null = null;
  private changedAt = 0;
  private dirtySince: number | null = null;
  private unsettled = false;
  private sshEnv: Record<string, string> = {};

  constructor(
    private readonly vault: VaultService,
    config: VaultSyncConfig,
    options: GitSyncOptions = {},
  ) {
    this.config = config;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (message => console.log(message));
    this.fileSettleMs = options.fileSettleMs ?? 2000;
    this.gitDir = path.resolve(expandHome(config.gitDir));
    this.vaultDir = vault.store.getVaultDir();
    this.disk = new VaultDisk(this.vaultDir);
    this.options = options;
    this.lastError = options.configError ?? null;
    this.readState();
  }

  // ---- lifecycle ----

  public start(): void {
    this.started = true;
    // Turned off, conflicts that are still open must still be able to finish.
    if (this.timer || this.stopped || (!this.config.enabled && !Object.keys(this.state.open).length)) return;
    const tick = () => void this.run(false);
    this.timer = setInterval(tick, this.config.remoteCheckSeconds * 1000);
    this.timer.unref?.();
    tick();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
    await this.current;
  }

  public settings(): VaultSyncSettings {
    return editableSettings(this.config);
  }

  /** Applies new settings once the running sync has ended. `gitDir` stays until the hub restarts. */
  public async reconfigure(config: VaultSyncConfig): Promise<void> {
    while (this.current) await this.current;
    if (this.stopped) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // What was learnt about one repository says nothing about another.
    if (config.remote !== this.config.remote || config.branch !== this.config.branch) {
      this.forgetHistory();
      this.state.lastSuccess = null;
      this.lastAttempt = null;
      this.ahead = 0;
      this.behind = 0;
    }
    this.config = { ...config, gitDir: this.config.gitDir };
    this.lastError = null;
    this.held = null;
    this.confirmed = null;
    this.skipped.clear();
    this.fingerprint = null;
    this.dirtySince = null;
    // Before startup has recovered and loaded the vault, it is startup that starts the sync.
    if (this.started) this.start();
  }

  /** Another repository must get the vault as it is now, not the history pushed to the previous one. */
  private forgetHistory(): void {
    if (!fs.existsSync(path.join(this.gitDir, 'niu-vault-sync'))) return;
    this.recover();
    this.sanitizeRepo();
    for (const ref of this.gitNow(['for-each-ref', '--format=%(refname)']).split('\n')) {
      if (ref) this.gitNow(['update-ref', '-d', ref]);
    }
    this.writeState();
  }

  public status(): VaultSyncStatus {
    return {
      enabled: this.config.enabled,
      running: this.current !== null,
      remote: this.displayRemote(),
      lastAttempt: this.lastAttempt,
      lastSuccess: this.state.lastSuccess,
      lastError: this.lastError,
      ahead: this.ahead,
      behind: this.behind,
      held: this.held,
      skipped: [...this.skipped],
    };
  }

  public async syncNow(): Promise<VaultSyncStatus> {
    while (this.current) await this.current;
    await this.run(true);
    return this.status();
  }

  /** The token names one remote commit and one set of paths, so later deletes are asked about again. */
  public async confirmDeletes(token: string): Promise<VaultSyncStatus> {
    while (this.current) await this.current;
    if (!this.held || this.held.token !== token) throw new Error('The held deletes changed. Refresh and check the list');
    this.confirmed = token;
    await this.run(true);
    return this.status();
  }

  private run(force: boolean): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.current) this.settle();
    if (!this.config.enabled) return Promise.resolve();
    this.current ??= this.cycle(force).catch(err => {
      this.lastError = redactSecrets((err as Error).message);
      this.log(`vault-sync: ${this.lastError}`);
    }).finally(() => { this.current = null; });
    return this.current;
  }

  // ---- git ----

  private sshCommand(): string {
    const key = plainPath(this.config.keyFile, 'keyFile');
    const hosts = plainPath(this.config.knownHostsFile, 'knownHostsFile');
    for (const [file, what] of [[key, 'keyFile'], [hosts, 'knownHostsFile']]) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) throw new Error(`vault-sync: ${what} is missing: ${file}`);
      if (isInside(realish(this.vaultDir), realish(file))) throw new Error(`vault-sync: ${what} must be outside the vault`);
    }
    if (fs.statSync(key).mode & 0o077) throw new Error(`vault-sync: keyFile must be private (chmod 600 ${key})`);
    const options = [
      'IdentitiesOnly=yes', 'IdentityAgent=none', `UserKnownHostsFile=${hosts}`, 'GlobalKnownHostsFile=/dev/null',
      'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'BatchMode=yes', 'PasswordAuthentication=no',
      'ForwardAgent=no', 'PermitLocalCommand=no', 'ClearAllForwardings=yes', 'ConnectTimeout=20',
    ];
    return ['ssh', '-F', '/dev/null', '-i', key, ...options.flatMap(option => ['-o', option])]
      .map(arg => `'${arg}'`).join(' ');
  }

  /** The remote and whether it needs ssh. A repository on this machine would run its own hooks as us. */
  private remote(): { url: string; ssh: boolean } {
    const url = this.config.remote;
    const match = SSH_REMOTE.exec(url);
    if (match) {
      if (LOOPBACK.test(match[1] ?? match[2])) throw new Error('vault-sync: remote may not be on this machine');
      return { url, ssh: true };
    }
    if (this.options.allowLocalRemote && path.isAbsolute(url) && !url.includes('\0')) {
      if (isInside(realish(this.vaultDir), realish(url))) throw new Error('vault-sync: remote may not be inside the vault');
      return { url, ssh: false };
    }
    throw new Error('vault-sync: remote must be an ssh address such as git@github.com:owner/repo.git');
  }

  /** A rejected value may be a URL with a token in it, so only an accepted one is ever shown. */
  private displayRemote(): string | null {
    if (!this.config.remote) return null;
    try {
      return this.remote().url;
    } catch {
      return 'not a usable ssh address (not shown)';
    }
  }

  private invocation(args: string[], extra: Record<string, string> = {}): { argv: string[]; env: Record<string, string> } {
    // Nothing from the caller's environment, the user's or the system's git configuration.
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: this.gitDir,
      XDG_CONFIG_HOME: this.gitDir,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'niu-heimar',
      GIT_AUTHOR_EMAIL: 'vault@niu-heimar.invalid',
      GIT_COMMITTER_NAME: 'niu-heimar',
      GIT_COMMITTER_EMAIL: 'vault@niu-heimar.invalid',
      ...extra,
    };
    const settings = [
      'core.hooksPath=/dev/null', 'core.symlinks=false', 'core.fsmonitor=false', 'core.attributesFile=/dev/null',
      'core.excludesFile=/dev/null', `attr.tree=${EMPTY_TREE}`, 'merge.renames=false', 'merge.directoryRenames=false',
      'protocol.allow=never', 'protocol.ssh.allow=always',
      `protocol.file.allow=${this.options.allowLocalRemote ? 'always' : 'never'}`,
      'transfer.fsckObjects=true', 'fetch.fsckObjects=true', 'commit.gpgSign=false', 'push.gpgSign=false',
      'gc.autoDetach=false', 'maintenance.autoDetach=false', 'fetch.recurseSubmodules=false',
    ];
    return { argv: [`--git-dir=${this.gitDir}`, ...settings.flatMap(setting => ['-c', setting]), ...args], env };
  }

  /** `durable` commands record what was already done and are not cancelled by a stopping hub. */
  private git(args: string[], options: {
    input?: Buffer | string; env?: Record<string, string>; ok?: number[]; durable?: boolean;
  } = {}):
    Promise<{ code: number; out: Buffer }> {
    const { argv, env } = this.invocation(args, options.env);
    return new Promise((resolve, reject) => {
      const signal = options.durable ? undefined : this.abort.signal;
      const child = spawn('git', argv, { env, cwd: this.gitDir, signal, timeout: GIT_TIMEOUT_MS });
      const out: Buffer[] = [];
      let errors = '';
      child.stdout.on('data', chunk => out.push(chunk));
      child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
      child.stdin.on('error', () => {});
      child.on('error', reject);
      child.on('close', code => {
        if (code !== null && (code === 0 || options.ok?.includes(code))) resolve({ code, out: Buffer.concat(out) });
        else reject(new Error(`git ${args[0]} failed: ${errors.trim() || `exit ${code}`}`));
      });
      child.stdin.end(options.input);
    });
  }

  /** For the steps inside a transaction, where nothing else may run in between. */
  private gitNow(args: string[], ok: number[] = []): string {
    const { argv, env } = this.invocation(args);
    const result = spawnSync('git', argv, { env, cwd: this.gitDir, timeout: GIT_TIMEOUT_MS, encoding: 'utf8' });
    if (result.status !== 0 && !ok.includes(result.status ?? -1)) {
      throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
    }
    return result.stdout.trim();
  }

  private async text(args: string[], options?: Parameters<VaultGitSync['git']>[1]): Promise<string> {
    return (await this.git(args, options)).out.toString('utf8').trim();
  }

  private async commitOf(ref: string): Promise<string | null> {
    const result = await this.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { ok: [1] });
    return result.code === 0 ? result.out.toString('utf8').trim() : null;
  }

  private async isAncestor(ancestor: string, of: string): Promise<boolean> {
    return (await this.git(['merge-base', '--is-ancestor', ancestor, of], { ok: [1] })).code === 0;
  }

  private async readTree(treeish: string | null): Promise<Tree> {
    const tree: Tree = new Map();
    if (!treeish) return tree;
    const out = (await this.git(['ls-tree', '-r', '-l', '-z', '--full-tree', treeish])).out.toString('utf8');
    for (const record of out.split('\0')) {
      const match = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(record);
      if (match) tree.set(match[4], { mode: match[1], oid: match[2], size: Number(match[3]) || 0 });
    }
    return tree;
  }

  private async writeBlob(content: Buffer): Promise<string> {
    return this.text(['hash-object', '-w', '--no-filters', '--stdin'], { input: content });
  }

  private async readBlob(oid: string): Promise<Buffer> {
    return (await this.git(['cat-file', 'blob', oid])).out;
  }

  /** `base` with `changes` applied, built in a throwaway index. */
  private async writeTree(base: string | null, changes: Array<[string, Entry | undefined]>): Promise<string> {
    const index = path.join(this.gitDir, `niu-index-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.git(['read-tree', base ?? EMPTY_TREE], { env });
      // Removals first, so a file can become a folder and the other way round.
      const lines = [...changes].sort((a, b) => Number(Boolean(a[1])) - Number(Boolean(b[1])))
        .map(([rel, entry]) => entry ? `${entry.mode} ${entry.oid}\t${rel}\0` : `0 ${'0'.repeat(40)}\t${rel}\0`);
      if (lines.length) await this.git(['update-index', '-z', '--index-info'], { env, input: lines.join('') });
      return await this.text(['write-tree'], { env });
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  private commitTree(tree: string, parents: string[], message: string): Promise<string> {
    return this.text(['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-m', message]);
  }

  /** The repository is ours alone; its configuration is rewritten so that nothing planted survives. */
  private async ensureRepo(): Promise<void> {
    const vault = realish(this.vaultDir);
    const git = realish(this.gitDir);
    if (isInside(vault, git) || isInside(git, vault)) throw new Error('vault-sync: gitDir must be outside the vault');
    fs.mkdirSync(this.gitDir, { recursive: true, mode: 0o700 });
    // Its configuration is overwritten below, so never adopt a folder or repository made by someone else.
    const marker = path.join(this.gitDir, 'niu-vault-sync');
    if (!fs.existsSync(marker)) {
      if (fs.readdirSync(this.gitDir).length) throw new Error('vault-sync: gitDir is not empty and was not made by vault sync');
      await this.git(['init', '--quiet', '--bare', '--template=', '--object-format=sha1']);
      fs.writeFileSync(marker, '', { mode: 0o600 });
    }
    // Older versions ignore `attr.tree`, which would let a committed .gitattributes steer merges.
    const [, major, minor] = /(\d+)\.(\d+)/.exec(await this.text(['version'])) ?? [];
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 43)) {
      throw new Error('vault-sync: git 2.43 or newer is required');
    }
    this.sanitizeRepo();
    // Left behind by a killed hub. Anything this old has no live owner.
    for (const rel of [`refs/heads/${this.config.branch}.lock`, 'packed-refs.lock']) {
      const lock = path.join(this.gitDir, rel);
      const stat = fs.statSync(lock, { throwIfNoEntry: false });
      if (stat && this.now() - stat.mtimeMs > 10 * 60_000) fs.rmSync(lock, { force: true });
    }
    await this.git(['check-ref-format', `refs/heads/${this.config.branch}`]);
    await this.git(['symbolic-ref', 'HEAD', `refs/heads/${this.config.branch}`]);
  }

  private sanitizeRepo(): void {
    fs.writeFileSync(path.join(this.gitDir, 'config'),
      '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n', { mode: 0o600 });
    for (const rel of ['hooks', 'info/attributes', 'config.worktree', 'commondir', 'remotes', 'branches',
      'objects/info/alternates']) {
      fs.rmSync(path.join(this.gitDir, rel), { recursive: true, force: true });
    }
  }

  // ---- vault files ----

  private readDisk(rel: string): Buffer | null | 'dir' | 'skip' {
    return syncablePath(rel) ? this.disk.read(rel) : 'skip';
  }

  /** Every syncable file. Throws rather than let an unreadable folder look like deletions. */
  private walk(): Map<string, fs.Stats> {
    const files = new Map<string, fs.Stats>();
    const ignored = (name: string) => name.startsWith('.') || TEMP_NAME.test(name);
    for (const domain of VAULT_DOMAINS) {
      if (!fs.lstatSync(path.join(this.vaultDir, domain), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`vault-sync: ${domain} is missing from the vault; nothing was synced`);
      }
      for (const { rel, stat } of this.disk.list(domain, ignored)) {
        if (stat.isFile() && syncablePath(rel)) files.set(rel, stat);
      }
    }
    return files;
  }

  /** ctime and inode too: an edit can keep its size and put the old mtime back. */
  private scanFingerprint(): string {
    const hash = crypto.createHash('sha1');
    for (const [rel, stat] of this.walk()) {
      hash.update(`${rel}\0${stat.ino}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}\0`);
    }
    return hash.digest('hex');
  }

  // ---- cycle ----

  /** Step 1: a commit of the settled vault files on top of the local branch. */
  private async commitLocal(): Promise<string | null> {
    this.vault.reconcile();
    const head = await this.commitOf(`refs/heads/${this.config.branch}`);
    const base = await this.readTree(head);
    const files = this.walk();
    if (!files.size && [...base].some(([rel, entry]) => syncablePath(rel) && mirrored(entry))) {
      throw new Error('vault-sync: the vault is empty but the repository is not; nothing was synced');
    }
    const changes: Array<[string, Entry | undefined]> = [];
    for (const [rel, stat] of files) {
      if (this.now() - stat.ctimeMs < this.fileSettleMs) {
        this.unsettled = true;
        continue;
      }
      const content = this.readDisk(rel);
      if (content === null || content === 'dir') continue;
      if (content === 'skip') {
        this.skipped.add(`${rel}: too large, linked or unreadable`);
        continue;
      }
      // The hub has yet to withdraw a decision from this text; publishing it now would carry it over.
      if (isNote(rel) && this.vault.awaitsReview(rel, content.toString('utf8'))) {
        this.unsettled = true;
        continue;
      }
      const oid = blobId(content);
      const known = base.get(rel);
      if (known?.oid === oid && isRegular(known)) continue;
      if (await this.writeBlob(content) !== oid) throw new Changed(rel);
      changes.push([rel, { mode: known && isRegular(known) ? known.mode : '100644', oid, size: content.length }]);
    }
    for (const [rel, entry] of base) {
      // Anything the vault cannot mirror stays in the repository untouched.
      if (files.has(rel) || !syncablePath(rel) || !mirrored(entry)) continue;
      // The hub has not accepted this deletion yet (mass-delete guard, or not seen): look again later.
      if (this.vault.holdsNote(rel)) {
        this.unsettled = true;
        continue;
      }
      const disk = this.readDisk(rel);
      if (disk === null || disk === 'dir') changes.push([rel, undefined]);
    }
    if (!changes.length) return head;
    const tree = await this.writeTree(head, changes);
    const commit = await this.commitTree(tree, head ? [head] : [], 'vault: local changes');
    await this.git(['update-ref', `refs/heads/${this.config.branch}`, commit, head ?? '0'.repeat(40)]);
    return commit;
  }

  private async fetch(url: string): Promise<string | null> {
    await this.git(['fetch', '--quiet', '--no-tags', '--prune', '--no-write-fetch-head', '--', url,
      '+refs/heads/*:refs/remotes/origin/*'], { env: this.sshEnv });
    return this.commitOf(`refs/remotes/origin/${this.config.branch}`);
  }

  private async counts(head: string | null, theirs: string | null): Promise<void> {
    const count = async (range: string) => Number(await this.text(['rev-list', '--count', range]));
    if (head && theirs) {
      const [ahead, behind] = (await this.text(['rev-list', '--left-right', '--count', `${head}...${theirs}`]))
        .split(/\s+/).map(Number);
      this.ahead = ahead;
      this.behind = behind;
    } else {
      this.ahead = head ? await count(head) : 0;
      this.behind = theirs ? await count(theirs) : 0;
    }
  }

  private async cycle(force: boolean): Promise<void> {
    if (process.platform !== 'linux') throw new Error('vault-sync: needs Linux');
    const { url, ssh } = this.remote();
    this.lastAttempt = new Date(this.now()).toISOString();
    await this.ensureRepo();
    this.recover();
    this.recoverDisplaced();
    this.sshEnv = ssh ? { GIT_SSH_COMMAND: this.sshCommand(), GIT_SSH_VARIANT: 'ssh' } : {};

    const fingerprint = this.scanFingerprint();
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint;
      this.changedAt = this.now();
      this.dirtySince ??= this.now();
    }
    let theirs = await this.fetch(url);
    let head = await this.commitOf(`refs/heads/${this.config.branch}`);
    const news = theirs !== null && (head === null || !await this.isAncestor(theirs, head));
    const settleMs = this.config.settleMinutes * 60_000;
    const due = this.dirtySince !== null &&
      (this.now() - this.changedAt >= settleMs || this.now() - this.dirtySince >= MAX_DIRTY_MS);
    if (!force && !news && !due && head !== null) {
      this.held = null;
      await this.counts(head, theirs);
      // Commits a failed push left behind.
      if (!this.ahead) {
        this.lastError = null;
        this.succeeded();
        return;
      }
    }

    for (let attempt = 1; ; attempt++) {
      this.skipped.clear();
      this.unsettled = false;
      try {
        head = await this.commitLocal();
        head = await this.merge(head, theirs);
        if (this.held) {
          await this.counts(head, theirs);
          this.lastError = 'Incoming deletes are waiting for confirmation';
          return;
        }
        if (head && head !== theirs && !(theirs && await this.isAncestor(head, theirs))) {
          // Never forced: a newer remote commit makes this fail and the next attempt merges it.
          await this.git(['push', '--quiet', '--', url, `refs/heads/${this.config.branch}:refs/heads/${this.config.branch}`],
            { env: this.sshEnv });
          await this.git(['update-ref', `refs/remotes/origin/${this.config.branch}`, head], { durable: true });
          theirs = head;
        }
        break;
      } catch (err) {
        const retry = err instanceof Changed || /\[rejected\]|non-fast-forward|fetch first|cannot lock ref/.test((err as Error).message);
        if (!retry || attempt >= MAX_ATTEMPTS || this.stopped) throw err;
        theirs = await this.fetch(url);
      }
    }
    await this.counts(head, theirs);
    if (!this.unsettled) this.dirtySince = null;
    this.lastError = null;
    this.succeeded();
  }

  /** Steps 3 and 4. Returns the new local head; leaves it where it was while deletes are held. */
  private async merge(head: string | null, theirs: string | null): Promise<string | null> {
    this.held = null;
    if (!theirs || (head && await this.isAncestor(theirs, head))) {
      this.confirmed = null;
      return head;
    }
    const ours = await this.readTree(head);
    const remote = await this.readTree(theirs);
    let mergedTree = theirs;
    /** Conflicted path to the blob both sides started from, if it had one. */
    const conflicted = new Map<string, string | undefined>();
    if (head && !await this.isAncestor(head, theirs)) {
      const result = await this.git(
        ['merge-tree', '--write-tree', '-z', '--allow-unrelated-histories', head, theirs], { ok: [1] });
      const records = result.out.toString('utf8').split('\0');
      mergedTree = records[0];
      if (result.code === 1) {
        for (const record of records.slice(1)) {
          if (!record) break;
          const match = /^\d+ ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(record);
          if (match) conflicted.set(match[3], match[2] === '1' ? match[1] : conflicted.get(match[3]));
        }
      }
    }
    const merged = await this.readTree(mergedTree);
    const final: Tree = new Map(merged);
    const set = (rel: string, entry: Entry | undefined) => entry ? final.set(rel, entry) : final.delete(rel);
    const copies: Conflict[] = [];
    const day = new Date(this.now()).toISOString().slice(0, 10);

    const tag = `${day}-${theirs.slice(0, 7)}`;

    // A file on one side and a folder on the other: merge-tree parks the file as `name~<commit>`.
    for (const rel of [...conflicted.keys()]) {
      const match: RegExpExecArray | null = new RegExp(`^([\\s\\S]+)~(${head}|${theirs})(?:_\\d+)?$`).exec(rel);
      if (!match || ours.has(rel) || remote.has(rel)) continue;
      const [, name, side]: string[] = match;
      const file = (side === theirs ? remote : ours).get(name);
      if (!file) continue;
      conflicted.delete(rel);
      final.delete(rel);
      let aside = conflictName(name, tag);
      for (let n = 2; [...final.keys()].some(key => key === aside || key.startsWith(`${aside}/`)); n++) {
        aside = conflictName(name, tag, n);
      }
      if (side === theirs) {
        // Our folder stays, their file goes beside it.
        final.set(aside, file);
      } else {
        // Our file stays, their folder goes beside it.
        for (const [inside, entry] of [...final]) {
          if (!inside.startsWith(`${name}/`)) continue;
          final.delete(inside);
          final.set(aside + inside.slice(name.length), entry);
        }
        final.set(name, file);
      }
      this.skipped.add(`${name}: a file here and a folder there; theirs is kept as ${aside}`);
    }

    // Conflicted paths never take merge-tree's text, which carries markers.
    for (const [rel, base] of conflicted) {
      const mine = ours.get(rel);
      const other = remote.get(rel);
      if (!mine && !other) throw new Error(`vault-sync: cannot merge ${rel}; resolve it in a clone and push`);
      // The hub rewrites a new copy's header. That alone must not undo resolving it by deleting it.
      if (mirrored(mine) && !other && base && isNote(rel) && /\.conflict-[^/]*$/.test(rel) &&
          parseNote((await this.readBlob(mine!.oid)).toString('utf8')).body ===
          parseNote((await this.readBlob(base)).toString('utf8')).body) {
        set(rel, undefined);
        continue;
      }
      set(rel, mine ?? other);
      if (!mine || !other || same(mine, other)) {
        copies.push({ rel });
        continue;
      }
      let copy = conflictName(rel, tag);
      for (let n = 2; final.has(copy) && final.get(copy)!.oid !== other.oid; n++) copy = conflictName(rel, tag, n);
      let entry = other;
      if (isNote(copy) && mirrored(other)) {
        const content = newNoteHeader(copy, await this.readBlob(other.oid));
        entry = { mode: other.mode, oid: await this.writeBlob(content), size: content.length };
      }
      set(copy, entry);
      copies.push({ rel, copy });
    }

    // What may not reach the vault. Our version wins where the vault holds one.
    const moved = new Set<string>();
    // Only a note the vault really held takes its values to a new name, and only to one.
    for (const [rel, entry] of ours) {
      if (!final.has(rel) && syncablePath(rel) && isNote(rel) && mirrored(entry)) moved.add(entry.oid);
    }
    for (const [rel, entry] of [...final]) {
      const mine = mirrored(ours.get(rel));
      if (same(ours.get(rel), entry) || !syncablePath(rel)) continue;
      if (!mirrored(entry)) {
        this.skipped.add(`${rel}: ${isRegular(entry) ? 'too large' : 'not a regular file'}`);
        if (mine) set(rel, mine);
        continue;
      }
      if (!isNote(rel) || copies.some(c => c.copy === rel)) continue;
      let content: Buffer;
      const incoming = await this.readBlob(entry.oid);
      if (mine) {
        const header = this.vault.hubFields(rel, incoming.toString('utf8')) ??
          headerAfterEdit(await this.readBlob(mine.oid), incoming);
        content = keepHubFields(incoming, header);
      } else if (moved.delete(entry.oid)) {
        continue; // Moved without a change: these are still our own values.
      } else {
        content = newNoteHeader(rel, incoming);
      }
      if (content !== incoming) set(rel, { mode: entry.mode, oid: await this.writeBlob(content), size: content.length });
    }

    const changes: Change[] = [];
    for (const rel of new Set([...ours.keys(), ...final.keys()])) {
      const before = mirrored(ours.get(rel));
      const after = final.get(rel);
      if (same(ours.get(rel), after)) continue;
      if (!syncablePath(rel)) {
        if (!VAULT_DOMAINS.some(domain => rel.startsWith(`${domain}/`))) continue;
        this.skipped.add(`${rel}: dot, temporary or unsafe name`);
        continue;
      }
      if (after ? !mirrored(after) : !before) continue;
      changes.push({ rel, before, after });
    }

    const deletes = changes.filter(c => !c.after && isNote(c.rel)).map(c => c.rel).sort();
    const share = VAULT_DOMAINS.some(domain => {
      const total = [...ours.keys()].filter(rel => rel.startsWith(`${domain}/`) && isNote(rel)).length;
      const gone = deletes.filter(rel => rel.startsWith(`${domain}/`)).length;
      return gone > total * HELD_SHARE;
    });
    if (deletes.length > HELD_COUNT || share) {
      const token = crypto.createHash('sha256').update([theirs, ...deletes].join('\0')).digest('hex').slice(0, 32);
      if (this.confirmed !== token) {
        this.held = { token, paths: deletes };
        return head;
      }
    }

    let tree = await this.writeTree(mergedTree, [...new Set([...merged.keys(), ...final.keys()])]
      .filter(rel => !same(merged.get(rel), final.get(rel)))
      .map((rel): [string, Entry | undefined] => [rel, final.get(rel)]));
    let next = theirs;
    const theirTree = await this.text(['rev-parse', `${theirs}^{tree}`]);
    if (tree !== theirTree || (head && !await this.isAncestor(head, theirs))) {
      next = await this.commitTree(tree, head ? [head, theirs] : [theirs], 'vault: merge remote changes');
    }

    for (const change of changes) {
      if (change.after) change.content = await this.readBlob(change.after.oid);
    }
    this.apply(changes, copies.filter(c => mirrored(final.get(c.copy ?? c.rel))), head, next);
    this.confirmed = null;
    return next;
  }

  /**
   * Step 4, without a single await: no hub mutation can interleave. Every target is compared with what
   * was committed, then all of it is applied and the branch moved, or none of it is.
   */
  private apply(changes: Change[], copies: Conflict[], head: string | null, next: string): void {
    const onDisk = changes.map(change => ({ change, disk: this.readDisk(change.rel) }));
    const removing = new Set(onDisk.filter(({ change, disk }) => !change.after && disk !== 'skip')
      .map(({ change }) => change.rel));
    const todo: Change[] = [];
    const folders: string[] = [];
    for (const { change, disk } of onDisk) {
      // Too large or linked: the vault's file is not part of the sync, so it is left as it is.
      if (disk === 'skip') {
        this.skipped.add(`${change.rel}: the file here is too large, linked or unreadable; left as it is`);
        continue;
      }
      if (change.after) this.checkParents(change.rel, removing);
      if (disk === 'dir') {
        if (!change.after) continue;
        // A file takes the folder's place only if nothing in it would be left behind.
        if (change.before || !this.disk.list(change.rel, () => false).every(file => removing.has(file.rel))) {
          throw new Error(`vault-sync: ${change.rel} is a folder here with files in it; move them, then sync again`);
        }
        folders.push(...this.disk.folders(change.rel));
        todo.push(change);
        continue;
      }
      const oid = disk === null ? undefined : blobId(disk);
      if (oid === change.after?.oid) continue;
      if (oid !== change.before?.oid) throw new Changed(change.rel);
      todo.push(change);
    }

    const random = () => crypto.randomBytes(6).toString('hex');
    const ops = todo.map((change): Operation => {
      const [domain, ...rest] = change.rel.split('/');
      return {
        rel: change.rel,
        before: change.before?.oid,
        after: change.after?.oid,
        staged: change.after && `${domain}/.trash/sync-staging/${random()}`,
        // A deleted note goes where the hub's Trash keeps them.
        keep: change.before && (!change.after && isNote(change.rel)
          ? `${domain}/.trash/deleted-${random()}/${rest.join('/')}`
          : `${domain}/.trash/sync-displaced/${random()}`),
      };
    });
    const plan: Plan = { ops, folders };
    const removed = ops.filter(op => !op.staged && isNote(op.rel)).map(op => ({ rel: op.rel, trashPath: op.keep! }));
    try {
      todo.forEach((change, i) => {
        if (change.after) this.disk.stage(ops[i].staged!, change.content!, change.rel);
      });
      this.writeJson(this.journalFile(), { vault: this.vaultDir, branch: this.config.branch, next, plan });
      for (const op of ops) {
        if (!op.keep) continue;
        const discard = Boolean(op.staged) || !isNote(op.rel);
        this.state.displaced.push({ keep: op.keep, rel: op.rel, oid: op.before!, at: this.now(), discard });
      }
      this.writeState();
      this.disk.execute(plan);
      for (const { rel, trashPath } of removed) this.vault.markTrashed(rel, trashPath);
      // The commit point.
      this.gitNow(['update-ref', `refs/heads/${this.config.branch}`, next, head ?? '0'.repeat(40)]);
    } catch (err) {
      this.disk.rollback(plan);
      for (const { rel } of removed) this.vault.markTrashed(rel, null);
      fs.rmSync(this.journalFile(), { force: true });
      throw err;
    }
    this.disk.discardStaged(plan);
    fs.rmSync(this.journalFile(), { force: true });

    const notes = copies.filter(c => isNote(c.rel) && syncablePath(c.rel));
    // Report before the hub reads the files, so a kept note is not treated as deleted.
    this.vault.reportConflicts(notes.map(c => c.rel));
    this.vault.ingestSynced(todo.filter(c => c.after && isNote(c.rel)).map(c => c.rel), removed);
    this.settleConflicts(notes);
  }

  /** A file where a folder is needed, and not one that is about to go. */
  private checkParents(rel: string, removing: ReadonlySet<string>): void {
    const parts = rel.split('/');
    for (let i = 2; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      const found = this.readDisk(parent);
      if (found === null || found === 'dir' || removing.has(parent)) continue;
      // Readable means not committed yet, which the next attempt does.
      if (Buffer.isBuffer(found)) throw new Changed(parent);
      throw new Error(`vault-sync: ${parent} is a file here and a folder in the repository; move it, then sync again`);
    }
  }

  /** Finishes or undoes a transaction a stopped hub left half way. Run before the hub reads the vault. */
  public recover(): void {
    let journal: { vault: string; branch?: string; next: string; plan: Plan };
    try {
      journal = JSON.parse(fs.readFileSync(this.journalFile(), 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    if (journal.vault !== this.vaultDir) throw new Error('vault-sync: an unfinished sync belongs to another vault');
    this.sanitizeRepo();
    const head = this.gitNow(['rev-parse', '--verify', '--quiet', `refs/heads/${journal.branch ?? this.config.branch}`], [1]);
    if (head === journal.next) {
      this.disk.discardStaged(journal.plan);
    } else {
      this.disk.rollback(journal.plan);
      for (const op of journal.plan.ops) if (!op.staged && isNote(op.rel)) this.vault.markTrashed(op.rel, null);
    }
    fs.rmSync(this.journalFile(), { force: true });
  }

  /** A program that was still writing to a file the sync replaced gets its text back as a copy. */
  private recoverDisplaced(): void {
    if (!this.state.displaced.length) return;
    const waiting: Displaced[] = [];
    const late: Conflict[] = [];
    for (const item of this.state.displaced) {
      const content = this.disk.read(item.keep);
      if (content === null) continue;
      if (Buffer.isBuffer(content) && blobId(content) !== item.oid) {
        const target = this.disk.restore(item.keep, item.rel, item.oid);
        if (target && isNote(item.rel)) late.push(target === item.rel ? { rel: item.rel } : { rel: item.rel, copy: target });
      } else if (this.now() - item.at < LATE_WRITE_MS) {
        waiting.push(item);
      } else if (item.discard) {
        this.disk.unlink(item.keep);
      }
    }
    this.state.displaced = waiting;
    this.vault.reportConflicts(late.map(c => c.rel));
    this.settleConflicts(late);
    this.writeState();
  }

  /** Clears finished conflicts. Only reads the vault, so it works offline and with sync turned off. */
  private settle(): void {
    // Not while a transaction is unfinished: a file moved aside would look resolved.
    if (!Object.keys(this.state.open).length || !fs.existsSync(this.gitDir) || fs.existsSync(this.journalFile())) return;
    try {
      this.settleConflicts([]);
    } catch (err) {
      this.log(`vault-sync: ${redactSecrets((err as Error).message)}`);
    }
  }

  /**
   * Records new conflicts and clears finished ones. A note stays flagged until every copy is gone and,
   * for a kept edit-versus-delete, its text has changed again; or until it is removed itself. The text,
   * not the file, because the hub rewrites headers on its own.
   */
  private settleConflicts(added: Conflict[]): void {
    const bodyOf = (disk: Buffer) => crypto.createHash('sha256').update(parseNote(disk.toString('utf8')).body).digest('hex');
    const before = JSON.stringify(this.state.open);
    for (const { rel, copy } of added) {
      const open = this.state.open[rel] ??= { copies: [] };
      if (copy) {
        if (!open.copies.includes(copy)) open.copies.push(copy);
      } else {
        const disk = this.readDisk(rel);
        if (Buffer.isBuffer(disk)) open.body = bodyOf(disk);
      }
    }
    const resolved: string[] = [];
    for (const [rel, open] of Object.entries(this.state.open)) {
      if (added.some(c => c.rel === rel)) continue;
      // An unmounted vault must not read as everything resolved.
      if (!fs.lstatSync(path.join(this.vaultDir, rel.split('/')[0]), { throwIfNoEntry: false })?.isDirectory()) continue;
      const disk = this.readDisk(rel);
      open.copies = open.copies.filter(copy => this.readDisk(copy) !== null);
      if (Buffer.isBuffer(disk) && open.body !== undefined && bodyOf(disk) !== open.body) delete open.body;
      if (disk === null || (!open.copies.length && open.body === undefined)) resolved.push(rel);
    }
    for (const rel of resolved) delete this.state.open[rel];
    if (resolved.length) this.vault.reportConflicts([], resolved);
    if (before !== JSON.stringify(this.state.open)) this.writeState();
  }

  private stateFile(): string {
    return path.join(this.gitDir, 'niu-sync.json');
  }

  private journalFile(): string {
    return path.join(this.gitDir, 'niu-apply.json');
  }

  private readState(): void {
    try {
      const saved = JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')) as Partial<State>;
      this.state = { lastSuccess: saved.lastSuccess ?? null, open: saved.open ?? {}, displaced: saved.displaced ?? [] };
    } catch {
      // No state yet.
    }
  }

  private writeState(): void {
    this.writeJson(this.stateFile(), this.state);
  }

  private writeJson(file: string, value: unknown): void {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600, flush: true });
    fs.renameSync(`${file}.tmp`, file);
  }

  private succeeded(): void {
    this.state.lastSuccess = new Date(this.now()).toISOString();
    this.writeState();
  }
}
