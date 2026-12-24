import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';

test('usage breakdowns by model, agent type and session are sorted by tokens', t => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'));
  const db = new HubDatabase(dir);
  t.after(() => { db.db.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (provider: any, model: string, role: string | null, session: string | null, inTok: number, outTok: number) =>
    db.recordUsageEvent({ provider, model, role, sessionId: session, domain: 'PERSONAL', inputTokens: inTok, outputTokens: outTok, costUsd: 0, durationMs: 1 });
  add('claude', 'sonnet', 'orchestrator', 's1', 100, 50);
  add('codex', 'gpt-6.3-astra', 'implementer-complex', 's1', 900, 300);
  add('codex', 'gpt-6.3-astra', 'implementer-complex', 's2', 100, 100);
  add('claude', 'opus', null, null, 10, 5);
  const r = db.getUsageReport(30);
  assert.deepEqual(r.byModel.map(m => [m.key, m.label, m.inputTokens + m.outputTokens, m.requests]),
    [['codex/gpt-6.3-astra', 'gpt-6.3-astra', 1400, 2], ['claude/sonnet', 'sonnet', 150, 1], ['claude/opus', 'opus', 15, 1]]);
  assert.deepEqual(r.byRole.map(m => m.key), ['implementer-complex', 'orchestrator', 'unknown']);
  assert.deepEqual(r.bySession.map(m => m.key), ['s1', 's2', 'external:other']);
});
