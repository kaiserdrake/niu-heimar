import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expandHome, VAULT_DOMAINS } from '../vaultfs.js';
import { VaultError, type VaultService } from './service.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const defaults = { vault: '~/WORKSPACE/.vault', data: '~/.config/niu-livesync/data', hubPort: 8765 };
const unit = 'niu-livesync.service';
const execute = promisify(execFile);

export interface LiveSyncInput {
  couchDB_URI?: string;
  couchDB_DBNAME?: string;
  couchDB_USER?: string;
  couchDB_PASSWORD?: string;
  passphrase?: string;
}

function readObject(file: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    if (!(error instanceof SyntaxError)) throw error;
  }
  // JSON parser errors can contain fragments of credentials.
  throw new VaultError(500, 'Invalid LiveSync configuration file');
}

function settingsFile() {
  const config = { ...defaults, ...readObject(resolve(root, 'config/livesync.json')) };
  if (typeof config.data !== 'string' || !config.data.trim()) throw new VaultError(500, 'Invalid LiveSync data directory');
  return resolve(root, expandHome(config.data), 'settings.json');
}

const stringValue = (value: unknown) => typeof value === 'string' ? value : '';

function validUri(uri: string) {
  if (!uri.startsWith('https://')) return false;
  try {
    const url = new URL(uri);
    return !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// Only diagnostics emitted by scripts/livesync.mjs may cross the API boundary.
const diagnostics = new Set([
  'LiveSync remote authentication failed (401 Unauthorized) — check CouchDB credentials in settings.json',
  'LiveSync remote access denied (403 Forbidden) — check CouchDB database permissions',
  'LiveSync remote database not found (404 Not Found)',
  'LiveSync could not reach remote CouchDB server (network/DNS error)',
  'LiveSync encryption/passphrase error — verify E2EE passphrase in settings.json',
  'LiveSync initial replication failed',
]);

async function serviceStatus() {
  const [show, journal] = await Promise.all([
    execute('systemctl', ['--user', 'show', unit, '-p', 'ActiveState,SubState,NRestarts'], { timeout: 3000 })
      .then(result => result.stdout).catch(() => ''),
    execute('journalctl', ['--user', '-u', unit, '-n', '20', '--no-pager', '-o', 'cat'], { timeout: 3000 })
      .then(result => result.stdout).catch(() => ''),
  ]);
  const fields = Object.fromEntries(show.split('\n').map(line => line.split('=')));
  const lastError = journal.split(/\r?\n/).reverse().find(line =>
    diagnostics.has(line) || /^LiveSync container exited with code \d{1,3}$/.test(line));
  return {
    available: !!fields.ActiveState,
    activeState: fields.ActiveState || 'unknown',
    subState: fields.SubState || 'unknown',
    restarts: Number(fields.NRestarts) || 0,
    lastError: lastError ?? null,
  };
}

export type LiveSyncConfigResponse = Awaited<ReturnType<typeof getLiveSyncConfig>>;

export async function getLiveSyncConfig(vault?: VaultService) {
  const file = settingsFile();
  const saved = readObject(file);
  const uri = stringValue(saved.couchDB_URI).trim();
  const db = stringValue(saved.couchDB_DBNAME).trim();
  const user = stringValue(saved.couchDB_USER).trim();
  const hasPassword = !!stringValue(saved.couchDB_PASSWORD);
  const hasPassphrase = !!stringValue(saved.passphrase);
  const home = homedir();
  const service = await serviceStatus();
  return {
    configured: !!(validUri(uri) && db && user && hasPassword && hasPassphrase),
    settingsPath: file.startsWith(home + '/') ? '~' + file.slice(home.length) : file,
    couchDB_URI: validUri(uri) ? uri : '',
    couchDB_DBNAME: db,
    couchDB_USER: user,
    hasPassword,
    hasPassphrase,
    encrypt: saved.encrypt === true,
    E2EEAlgorithm: stringValue(saved.E2EEAlgorithm),
    usePathObfuscation: saved.usePathObfuscation === true,
    service,
    domains: vault?.liveSyncStates() ?? VAULT_DOMAINS.map(domain => ({ domain, running: false })),
  };
}

function secret(value: unknown, saved: unknown) {
  return stringValue(value === undefined || value === '' ? saved : value);
}

export async function saveLiveSyncConfig(input: LiveSyncInput, vault?: VaultService) {
  const uri = stringValue(input?.couchDB_URI).trim();
  const db = stringValue(input?.couchDB_DBNAME).trim();
  const user = stringValue(input?.couchDB_USER).trim();
  if (!validUri(uri)) throw new VaultError(400, 'Expected an HTTPS CouchDB URL without credentials, query or fragment');
  if (!db || !user) throw new VaultError(400, 'CouchDB database and username are required');
  const file = settingsFile();
  const saved = readObject(file);
  const password = secret(input.couchDB_PASSWORD, saved.couchDB_PASSWORD);
  const passphrase = secret(input.passphrase, saved.passphrase);
  if (!password || !passphrase) throw new VaultError(400, 'CouchDB password and encryption passphrase are required');
  const settings = {
    ...saved,
    couchDB_URI: uri, couchDB_DBNAME: db, couchDB_USER: user, couchDB_PASSWORD: password, passphrase,
    encrypt: true, E2EEAlgorithm: 'v2', usePathObfuscation: true,
    acceptUnencryptedContent: false, syncInternalFiles: false, usePluginSync: false,
  };

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return getLiveSyncConfig(vault);
}

type ConnectionResult = { ok: boolean; status: number | null; message: string };

export async function testLiveSyncConnection(input?: LiveSyncInput): Promise<ConnectionResult> {
  const saved = readObject(settingsFile());
  const savedUri = stringValue(saved.couchDB_URI).trim();
  const uri = stringValue(input?.couchDB_URI ?? savedUri).trim();
  const db = stringValue(input?.couchDB_DBNAME ?? saved.couchDB_DBNAME).trim();
  const user = stringValue(input?.couchDB_USER ?? saved.couchDB_USER).trim();
  if (!validUri(uri)) return { ok: false, status: null, message: 'Expected an HTTPS CouchDB URL without credentials, query or fragment' };
  const sameOrigin = validUri(savedUri) && new URL(uri).origin === new URL(savedUri).origin;
  const password = secret(input?.couchDB_PASSWORD, sameOrigin ? saved.couchDB_PASSWORD : '');
  if (!db || !user || !password) {
    return {
      ok: false,
      status: null,
      message: !sameOrigin && !input?.couchDB_PASSWORD
        ? 'Enter the CouchDB password when testing a different host'
        : 'CouchDB database, username and password are required',
    };
  }

  try {
    const response = await fetch(`${uri.replace(/\/+$/, '')}/${encodeURIComponent(db)}`, {
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64'),
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    void response.body?.cancel().catch(() => {});
    const { status } = response;
    const messages: Record<number, string> = {
      200: `Connected to CouchDB database "${db}"`,
      401: '401 Unauthorized — check CouchDB username or password',
      403: `403 Forbidden — user lacks permission for database "${db}"`,
      404: `404 Not Found — database "${db}" does not exist`,
    };
    return { ok: status === 200, status, message: messages[status] ?? `CouchDB returned HTTP ${status}` };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { ok: false, status: null, message: timeout ? 'CouchDB connection timed out' : 'Could not reach CouchDB — check network and TLS settings' };
  }
}

export async function restartLiveSyncService(vault: VaultService): Promise<{
  ok: boolean; message: string; config: LiveSyncConfigResponse;
}> {
  const ok = await execute('systemctl', ['--user', 'restart', unit], { timeout: 10000 })
    .then(() => true).catch(() => false);
  return {
    ok,
    message: ok ? 'LiveSync service restarted' : 'Could not restart LiveSync — check the systemd user service',
    config: await getLiveSyncConfig(vault),
  };
}
