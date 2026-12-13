#!/usr/bin/env node
// Manage the screen-lock PIN on the Hub host: `npm run pin -- set|unlock|reset|status`.
// Run through `node --import tsx` so the hashing is shared with the Hub.
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { authFilePath, pinError, readAuthState, resetPin, setPin, unlockPin } from '../apps/hub/src/auth.ts';

// Same .env as the Hub, so both agree on NIU_STATE_DIR.
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Prompts twice without echo on a TTY; otherwise reads two lines from stdin. */
async function readNewPin() {
  const tty = Boolean(process.stdin.isTTY);
  let muted = false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
  if (tty) rl._writeToOutput = (s) => muted || process.stdout.write(s);
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (label) => {
    process.stdout.write(label);
    muted = true;
    const { value } = await lines.next();
    muted = false;
    process.stdout.write('\n');
    return (value ?? '').trim();
  };
  const pin = await ask('New 4-digit PIN: ');
  const invalid = pinError(pin);
  if (invalid) fail(invalid);
  const confirm = await ask('Confirm PIN: ');
  rl.close();
  if (pin !== confirm) fail('PINs do not match');
  return pin;
}

const command = process.argv[2];
if (command === 'set') {
  await setPin(await readNewPin());
  console.log('PIN set.');
} else if (command === 'unlock') {
  console.log(unlockPin() ? 'PIN unlocked; failed attempts cleared.' : 'No PIN set.');
} else if (command === 'reset') {
  resetPin();
  console.log('PIN removed. The next page load asks for a new one.');
} else if (command === 'status') {
  const state = readAuthState();
  console.log(`State file:      ${authFilePath()}`);
  console.log(`PIN set:         ${state ? 'yes' : 'no'}`);
  if (state) {
    const waiting = state.lockoutUntil && state.lockoutUntil > Date.now();
    console.log(`Failed attempts: ${state.failedAttempts}`);
    console.log(`Locked out:      ${waiting ? `until ${new Date(state.lockoutUntil).toISOString()}` : 'no'}`);
    console.log(`Hard locked:     ${state.hardLocked ? 'yes' : 'no'}`);
  }
} else {
  fail('Usage: npm run pin -- set|unlock|reset|status');
}
