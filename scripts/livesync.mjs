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
assert(s.couchDB_DBNAME === 'obsidian-vault' && s.couchDB_USER === 'niu-midgard' &&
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
// Avoid sending filenames, connection strings or CLI diagnostics to the journal.
for (const input of [child.stdout, child.stderr]) {
  createInterface({input}).on('line', line => {
    if (line.includes('[Daemon] LiveSync active')) {
      active = true;
      console.log('LiveSync active');
      void report(true);
    }
  });
}
const timer = setInterval(() => void report(active), 25000);
process.on('SIGTERM', () => spawnSync('docker', ['stop', name], {stdio:'ignore'}));
child.on('close', async code => {
  clearInterval(timer);
  await report(false);
  process.exitCode = code ?? 1;
});
