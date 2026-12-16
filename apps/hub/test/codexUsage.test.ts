import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCodexRollout } from '../src/codexUsage';

const line = (timestamp: string, type: string, payload: object) => JSON.stringify({ timestamp, type, payload });
const count = (input: number, cached: number, output: number) =>
  line('2026-12-15T05:44:00.000Z', 'event_msg', {
    type: 'token_count',
    info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } },
  });

test('a Codex rollout counts its last cumulative total, with cached input left out', () => {
  const text = [
    line('2026-12-15T05:43:47.000Z', 'session_meta', { id: 'abc', cwd: '/work/app' }),
    line('2026-12-15T05:43:48.000Z', 'turn_context', { model: 'gpt-6-luna', cwd: '/work/app' }),
    count(100, 40, 10),
    count(300, 100, 25),
  ].join('\n');
  const run = parseCodexRollout(text, 'fallback');
  assert.deepEqual(run, {
    id: 'abc', cwd: '/work/app', model: 'gpt-6-luna', inputTokens: 200, outputTokens: 25,
    startedAt: Date.parse('2026-12-15T05:43:47.000Z'), endedAt: Date.parse('2026-12-15T05:44:00.000Z'),
  });
});

test('a rollout without token counts yields nothing', () => {
  assert.equal(parseCodexRollout(line('2026-12-15T05:43:47.000Z', 'session_meta', { id: 'x' }), 'x'), null);
});
