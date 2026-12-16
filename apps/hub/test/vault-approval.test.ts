import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanFeedback, notifyApproval, notifyFeedback, type ApprovalDeps } from '../src/vault/approval.js';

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

test('rejection and change requests carry the typed details to the owner lead on one line', async () => {
  const sent: string[][] = [];
  const d = deps({ a: { address: 't1', blocked: false } }, sent);
  const text = cleanFeedback('Too big.\n\nSplit phase 1\r\n and drop the \u0007iframe part');
  assert.equal(text, 'Too big. Split phase 1 and drop the iframe part');
  assert.match(await notifyFeedback(note, 'changes_requested', text, d), /Told the lead of "a"/);
  assert.match(await notifyFeedback(note, 'rejected', '', d), /Rejected\. Told the lead/);
  assert.equal(sent.length, 2);
  assert.ok(sent.every(([, m]) => !m.includes('\n')));
  assert.match(sent[0][1], /requested changes.*User feedback: Too big\. Split phase 1.*planner worker/);
  assert.match(sent[1][1], /rejected the proposal.*Do not implement.*No details were given/);
});

test('feedback is not typed into a blocked lead and is capped', async () => {
  const sent: string[][] = [];
  assert.match(await notifyFeedback(note, 'rejected', 'x', deps({ a: { address: 't1', blocked: true } }, sent)), /waiting on a prompt/);
  assert.equal(sent.length, 0);
  assert.equal(cleanFeedback('y'.repeat(5000)).length, 2000);
  assert.equal(cleanFeedback(42), '');
});

test('feedback points the planner to the original intake path for edits', async () => {
  const sent: string[][] = [];
  const d = { ...deps({ a: { address: 't1', blocked: false } }, sent), proposalEditPath: () => 'PERSONAL/Proposals/p.md' };
  const filed = { ...note, folder: 'Wiki/Projects/Project/proposals', relPath: 'PERSONAL/Wiki/Projects/Project/proposals/p.md' };
  await notifyFeedback(filed, 'changes_requested', 'Split the work', d);
  assert.match(sent[0][1], /File: \/vault\/PERSONAL\/Wiki\/Projects\/Project\/proposals\/p\.md/);
  assert.match(sent[0][1], /Revise at \/vault\/PERSONAL\/Proposals\/p\.md with the same note id, p/);
});
