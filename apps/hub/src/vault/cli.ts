import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HubDatabase, expandHome } from '../db.js';
import { VaultFileStore } from '../vaultfs.js';
import { migrationPreview } from './maintenance.js';
import { VaultService } from './service.js';

// Require explicit locations so a fixture run cannot fall back to the user's vault.
const state = process.env.NIU_STATE_DIR;
const vaultDir = process.env.NIU_VAULT_DIR;
if (!state || !vaultDir) throw Error('Set NIU_STATE_DIR and NIU_VAULT_DIR explicitly');
const args = process.argv.slice(2).join(' ');
if (args === 'migrate --dry-run') {
  const db = new DatabaseSync(path.join(expandHome(state), 'hub.db'), { readOnly: true });
  try {
    const report = migrationPreview(db, new VaultFileStore(vaultDir));
    console.log(JSON.stringify(report, null, 2));
    if (report.issues.length) process.exitCode = 1;
  } finally {
    db.close();
  }
} else if (args === 'rebuild') {
  const db = new HubDatabase(state, 'vault');
  try {
    console.log(JSON.stringify(new VaultService(db, { vaultDir }).rebuildIndex()));
  } finally {
    db.db.close();
  }
} else throw Error('Expected rebuild or migrate --dry-run');
