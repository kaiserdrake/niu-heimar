#!/usr/bin/env node
// Run with node --import tsx scripts/pair.mjs [code|list|revoke|status].
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  createPairingCode, listPairedClients, listPendingCodes, pairingFilePath,
  pairingMode, revokeAllClients, revokeClient,
} from '../apps/hub/src/pairing.ts';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });

function publicUrl() {
  if (process.env.NIU_PUBLIC_URL) return process.env.NIU_PUBLIC_URL;
  try {
    const status = execFileSync('tailscale', ['status', '--json'], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const host = JSON.parse(status).Self?.DNSName?.replace(/\.$/, '');
    if (host) return `https://${host}:${process.env.TAILSCALE_SERVE_PORT || 9082}`;
  } catch {
    // Tailscale Serve is optional.
  }
  return `http://localhost:${process.env.HUB_PORT || 8765}`;
}

const date = ms => new Date(ms).toISOString();
const usage = 'Usage: npm run pair -- [code [--ttl <minutes>] [--label <name>] | list | revoke <id|all> | status]';

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: { ttl: { type: 'string' }, label: { type: 'string' } },
  });
  const [command = 'code', id] = positionals;
  if (positionals.length > (command === 'revoke' ? 2 : 1) || (command !== 'code' && Object.keys(values).length)) {
    throw new Error(usage);
  }
  if (command === 'code') {
    const { code, expiresAt } = await createPairingCode({
      ttlMinutes: Number(values.ttl ?? 10), label: values.label,
    });
    console.log(`Pairing code: ${code}\nExpires:      ${date(expiresAt)}\nOpen:         ${publicUrl()}`);
  } else if (command === 'list') {
    const clients = listPairedClients();
    const codes = listPendingCodes();
    console.log(`Paired clients (${clients.length})`);
    for (const c of clients) {
      console.log(`  ${c.id}  ${JSON.stringify(c.label)}  ${c.remoteIp}  last seen ${date(c.lastSeenAt)}`);
    }
    console.log(`Pending codes (${codes.length})`);
    for (const c of codes) console.log(`  ${JSON.stringify(c.label ?? 'Unlabeled')}  expires ${date(c.expiresAt)}`);
  } else if (command === 'revoke' && id) {
    if (id === 'all') console.log(`Revoked ${await revokeAllClients()} clients.`);
    else if (await revokeClient(id)) console.log(`Revoked ${id}.`);
    else throw new Error('Unknown client id');
  } else if (command === 'status') {
    console.log(`State file:     ${pairingFilePath()}`);
    console.log(`Mode:           ${pairingMode()}`);
    console.log(`Paired clients: ${listPairedClients().length}`);
    console.log(`Pending codes:  ${listPendingCodes().length}`);
  } else throw new Error(usage);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
