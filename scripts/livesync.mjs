import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, statSync, mkdirSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const expand = path => resolve(path.replace(/^~\//, homedir() + '/'));
const config = read('config/livesync.json');
const data = expand(config.data);
const vault = expand(config.vault);
const settings = data + '/settings.json';
const s = read(settings);
assert.equal(statSync(settings).mode & 0o077, 0);
assert(typeof s.couchDB_DBNAME === 'string' && s.couchDB_DBNAME.trim() &&
  typeof s.couchDB_USER === 'string' && s.couchDB_USER.trim() &&
  s.couchDB_URI.startsWith('https://') && s.couchDB_PASSWORD && s.passphrase &&
  s.encrypt === true && s.E2EEAlgorithm === 'v2' && s.usePathObfuscation === true &&
  !s.acceptUnencryptedContent && !s.syncInternalFiles && !s.usePluginSync, 'Unsafe LiveSync settings');
for (const domain of ['PERSONAL', 'WORK', 'EXTRAS']) assert(statSync(vault + '/' + domain).isDirectory());
mkdirSync(vault + '/.livesync', {recursive:true, mode:0o700});
copyFileSync('config/livesync.ignore', vault + '/.livesync/ignore');
const image = read('config/dependencies.json').dependencies.find(d => d.id === 'livesync-cli')
  .checkCmd.match(/ghcr\.io\/vrtmrz\/livesync-cli@sha256:[a-f0-9]{64}/)[0];
const name = 'niu-livesync';
const child = spawn('docker', ['run', '--rm', '--name', name, '--log-driver=none',
  '--user', process.getuid() + ':' + process.getgid(), '-v', data + ':/data',
  '-v', vault + ':/vault', image, '--settings', '/data/settings.json', '--vault', '/vault', 'daemon']);
let active = false;
async function report(running) {
  for (const domain of ['PERSONAL', 'WORK', 'EXTRAS']) {
    try {
      const result = await fetch('http://127.0.0.1:' + Number(config.hubPort) + '/api/vault/livesync', {
        method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(2000),
        body:JSON.stringify({domain, running, conflicts:[]})
      });
      if (!result.ok) throw Error();
    } catch { console.error('Hub heartbeat failed for ' + domain); }
  }
}
// Avoid sending filenames, connection strings or raw CLI diagnostics to the journal;
// only emit fixed, redacted error summaries for known failure patterns.
const safeDiagnostics = [
  [/\b401\b.*Unauthorized/i, 'LiveSync remote authentication failed (401 Unauthorized) — check CouchDB credentials in settings.json'],
  [/\b403\b.*Forbidden/i, 'LiveSync remote access denied (403 Forbidden) — check CouchDB database permissions'],
  [/\b404\b.*Not Found/i, 'LiveSync remote database not found (404 Not Found)'],
  [/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed/i, 'LiveSync could not reach remote CouchDB server (network/DNS error)'],
  [/(decrypt|passphrase).*(fail|error|invalid|mismatch)|invalid passphrase/i, 'LiveSync encryption/passphrase error — verify E2EE passphrase in settings.json'],
  [/Initial replication failed/i, 'LiveSync initial replication failed'],
];
let lastError = '';
for (const input of [child.stdout, child.stderr]) {
  createInterface({input}).on('line', line => {
    if (line.includes('[Daemon] LiveSync active')) {
      active = true;
      lastError = '';
      console.log('LiveSync active');
      void report(true);
      return;
    }
    for (const [pattern, message] of safeDiagnostics) {
      if (pattern.test(line)) {
        if (lastError !== message) {
          lastError = message;
          console.error(message);
        }
        break;
      }
    }
  });
}
const timer = setInterval(() => void report(active), 25000);
process.on('SIGTERM', () => spawnSync('docker', ['stop', name], {stdio:'ignore'}));
child.on('close', async code => {
  clearInterval(timer);
  if (code && code !== 0 && !lastError) {
    console.error(`LiveSync container exited with code ${code}`);
  }
  await report(false);
  process.exitCode = code ?? 1;
});
