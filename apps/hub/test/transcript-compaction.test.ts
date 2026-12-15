import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readRichAgentTranscript } from '../src/transcriptTailer.js';

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const user = (s: number, content: string, extra = {}) => ({ type: 'user', timestamp: at(s), message: { content }, ...extra });
const reply = (s: number, stop: string) => ({
  type: 'assistant',
  timestamp: at(s),
  message: { id: `m${s}`, stop_reason: stop, content: [{ type: 'text', text: 'ok' }] },
});
const compacted = (s: number) => user(s, 'This session is being continued', { isCompactSummary: true });

async function runs(records: object[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-compact-'));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
  try {
    const { blocks } = readRichAgentTranscript('claude', file);
    return blocks.filter((b) => b.kind === 'run');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('compaction while idle does not leave a run working', async () => {
  const got = await runs([user(0, 'hi'), reply(1, 'end_turn'), compacted(60)]);
  assert.deepEqual(got.map((r) => r.status), ['done', 'done']);
});

test('compaction during a turn keeps that run working', async () => {
  const got = await runs([user(0, 'hi'), reply(1, 'tool_use'), compacted(2)]);
  assert.deepEqual(got.map((r) => r.status), ['running']);
});
