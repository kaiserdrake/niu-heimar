import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notifyApproval, type ApprovalDeps } from '../src/vault/approval.js';

const note: any = { id: 'p', title: 'Plan\nrm -rf', version: 3, relPath: 'PERSONAL/Proposals/p.md' };

function deps(leads: Record<string, { address: string; blocked: boolean } | null>, sent: string[][]): ApprovalDeps {
  return {
    vaultDir: '/vault',
    sessions: () => Object.keys(leads).map((id) => ({ id, title: id })),
    lead: async (id) => leads[id],
    send: async (address, message) => (sent.push([address, message]), true),
  };
}

test('approval is sent to the owner, on one line', async () => {
  const sent: string[][] = [];
  const notice = await notifyApproval(note, deps({ a: { address: 't1', blocked: false }, b: { address: 't2', blocked: false } }, sent));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 't1');
  assert.ok(!sent[0][1].includes('\n'));
  assert.ok(sent[0][1].includes('/vault/PERSONAL/Proposals/p.md'));
  assert.match(notice, /"a"/);
});

test('an unreachable owner is never replaced by another session', async () => {
  const sent: string[][] = [];
  const other = { address: 't2', blocked: false };
  assert.match(await notifyApproval(note, deps({ a: { address: 't1', blocked: true }, b: other }, sent)), /waiting on a prompt/);
  assert.match(await notifyApproval(note, deps({ a: null, b: other }, sent)), /no running lead/);
  assert.equal(sent.length, 0);
});

test('a file name with control characters is not typed into a terminal', async () => {
  const sent: string[][] = [];
  const bad = { ...note, relPath: 'PERSONAL/Proposals/p\nrm.md' };
  assert.match(await notifyApproval(bad, deps({ a: { address: 't1', blocked: false } }, sent)), /control characters/);
  assert.equal(sent.length, 0);
});
