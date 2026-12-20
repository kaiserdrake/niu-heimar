#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import dotenv from 'dotenv';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });
const exec = promisify(execFile);

async function offline(options) {
  const { DatabaseSync } = await import('node:sqlite');
  const { tsImport } = await import('tsx/esm/api');
  const { cleanupOffline } = await tsImport('../apps/hub/src/cleanup.ts', import.meta.url);
  const { HcRpc } = await tsImport('../apps/hub/src/hcRpc.ts', import.meta.url);
  const dir = process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide';
  const file = path.join(dir.replace(/^~(?=\/|$)/, os.homedir()), 'hub.db');
  const hc = async (...args) => {
    const { stdout } = await exec(process.env.HERDR_BIN || 'hc', args, { timeout: 5000 });
    return stdout;
  };
  const herdr = {
    listTerminals: () => new HcRpc().terminalList(),
    async killTerminal(address) {
      await hc('kill', address);
      return true;
    },
    async removeTerminal(address) {
      await hc('rm', address);
      return true;
    },
  };
  const db = existsSync(file) ? new DatabaseSync(file, { readOnly: options.dryRun }) : undefined;
  try {
    return await cleanupOffline({ herdr, db: db && { db } }, options);
  } finally {
    db?.close();
  }
}

async function cleanup(options) {
  const port = Number(process.env.HUB_PORT || 8765);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/admin/cleanup-agents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options), redirect: 'manual',
    });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.message === 'fetch failed') return offline(options);
    throw error;
  }
  if (!response.ok) throw new Error(`Hub cleanup failed (HTTP ${response.status})`);
  const body = await response.json();
  return body.summary ?? body;
}

try {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, 'include-ptys': { type: 'boolean' }, session: { type: 'string' },
    offline: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/cleanup-agents.mjs [--dry-run] [--session <id>] [--include-ptys] [--offline] [--json] [--help]');
    console.log('Unlabeled terminals are included. PTYs, sessionless Herdr spaces and their descendants are spared unless --include-ptys is set. Offline mode cannot close hub PTYs or pause jobs.');
  } else {
    if (values.session !== undefined && !values.session.trim()) throw new Error('Expected a session ID');
    const options = { dryRun: !!values['dry-run'], sessionId: values.session, includePtys: !!values['include-ptys'] };
    const result = await (values.offline ? offline(options) : cleanup(options));
    if (values.json) console.log(JSON.stringify(result));
    else {
      console.log(`${result.mode}${result.dryRun ? ' dry run' : ''} — ${result.stoppedAutomations} automations, ` +
        `${result.closedPtys} PTY closures, ${result.killedTerminals} kills, ` +
        `${result.removedTerminals} removals, ${result.updatedAgents} agent updates`);
      for (const error of result.errors) console.error(error);
    }
    if (result.errors.length) process.exitCode = 1;
  }
} catch (error) {
  console.error(process.argv.includes('--json') ? JSON.stringify({ errors: [error.message] }) : error.message);
  process.exitCode = 1;
}
