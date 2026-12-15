import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { latestLeadRun } from '../src/sessionWaiting.js';
import { readRichAgentTranscript } from '../src/transcriptTailer.js';

const at = '2026-12-16T00:00:00.000Z';
const user = (content: unknown, extra = {}) => ({ type: 'user', timestamp: at, message: { content }, ...extra });
const say = (text: string, extra = {}, stop_reason = 'end_turn') =>
  ({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text }], stop_reason }, ...extra });
const use = (id: string, name: string, input: object) =>
  ({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } });
const result = (id: string, toolUseResult: object) =>
  user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }], { toolUseResult });
const notice = (id: string) =>
  `<task-notification><task-id>${id}</task-id><status>completed</status><summary>finished</summary></task-notification>`;

function latest(t: TestContext, records: object[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-pending-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lead.jsonl');
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
  return latestLeadRun(readRichAgentTranscript('claude', file, 24).blocks);
}

test('a background wait is pending until its notification, in either recorded form', (t) => {
  const start = [
    user('go'),
    use('u1', 'Bash', { command: 'hc wait t9', run_in_background: true }),
    result('u1', { stdout: '', backgroundTaskId: 'b1' }),
    say('Waiting.'),
  ];
  assert.deepEqual(latest(t, start)?.pendingTasks, ['hc wait t9']);
  for (const end of [
    user(notice('b1')),
    { type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: notice('b1') } },
  ]) {
    const run = latest(t, [...start, end, say('All done.')]);
    assert.equal(run?.pendingTasks, undefined);
    assert.equal(run?.status, 'done');
  }
});

test('a worker started through the hub, and its report, are never pending tasks', (t) => {
  const run = latest(t, [
    user('go'),
    use('u1', 'Bash', { command: 'curl -X POST /api/sessions/s/delegate' }),
    result('u1', { stdout: '{}' }),
    say('Delegated.'),
    user('<hc from="t9">report</hc>'),
    say('Done.'),
  ]);
  assert.equal(run?.pendingTasks, undefined);
  assert.equal(run?.status, 'done');
});

test('an API error ends the turn', (t) => {
  assert.equal(latest(t, [user('go'), say('Usage limit reached', { isApiErrorMessage: true }, 'stop_sequence')])?.status, 'done');
});
