import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { HcTerminalInfo } from '../src/herdr.js';
import type { ProjectConfig, SessionRecord } from '../src/types.js';
import { splitWikiWork, summarizeWikiWork } from '../src/vault/wikiJobs.js';
import { copyWikiSession } from '../src/vault/wikiSessionContext.js';
import { captureWikiSession, wikiTranscript } from '../src/vault/wikiSnapshot.js';
import { setup } from './vaultHelpers.js';

const project: ProjectConfig = {
  id: 'pw', name: 'Work repository', path: '~/WORKSPACE/WORK/project', type: 'ssh', host: 'remote',
  machineId: 'work-host', domain: 'WORK', vcs: 'gitlab', allowPersonalMcps: false,
};
const session: SessionRecord = {
  id: 'w1', project_id: 'pw', project_domain: 'WORK', title: 'Prepare release', description: 'PASSWORD=private',
  worktree_enabled: 1, worktree_branch: 'wt/release', worktree_path: '/remote/.worktrees/release',
  status: 'active', created_at: '2026-12-15 00:00:00', updated_at: '2026-12-16 00:00:00',
};
const event = { action: 'archive', sessionId: 'w1', title: session.title, capturedAt: '2026-12-16T00:10:00.000Z' } as const;

for (const provider of ['claude', 'gemini-neon', 'codex'] as const) {
  test(`SSH WORK captures ${provider} before cleanup, marking only terminal fallback partial`, async t => {
    const e = setup();
    t.after(e.cleanup);
    const work = e.vault.create({ domain: 'WORK', sessionId: 'w1', title: 'Work release', folder: '', markdown: 'Approved rollback.' });
    const personal = e.vault.create({ domain: 'PERSONAL', sessionId: 's1', title: 'Private note', folder: '', markdown: 'PERSONAL sentinel' });
    // Even a stale or corrupt session-note link cannot bypass the exact domain check.
    e.db.db.prepare("INSERT INTO vault_note_links VALUES (?, 'w1', 'referenced', ?)").run(personal.id, event.capturedAt);
    const term: HcTerminalInfo = {
      address: 't5', name: 'Lead', labels: { session: 'w1', domain: 'WORK', provider },
      argv: [provider], cwd: e.tmp, state: 'live', turn: 1, created_ms: 1,
    };
    const file = path.join(e.tmp, 'host.jsonl');
    const content = 'Implemented rollback. TOKEN=sensitive';
    fs.writeFileSync(file, JSON.stringify(provider === 'claude'
      ? { type: 'user', message: { content } }
      : { type: 'USER_INPUT', content }) + '\n');
    let removed = false;
    const context = await copyWikiSession({
      db: e.db,
      herdr: {
        listTerminalsByLabel: async () => [term, { ...term, address: 't6', labels: { session: 's1' } }],
        getTerminal: async address => address === 't5' && !removed ? term : null,
        readTerminalText: async address => {
          assert.equal(address, 't5');
          assert.equal(removed, false);
          assert.equal(provider, 'codex');
          return content;
        },
      },
      transcriptResolver: { resolveTerminal: (address, current, kind, owner) => {
        assert.deepEqual([address, current, kind, owner], ['t5', term, provider, session.id]);
        assert.equal(removed, false);
        return { file, kind: provider === 'claude' ? 'claude' : 'agy', live: true };
      } },
      workspace: { runCommand: async (p, _cmd, cwd) => {
        assert.equal(p, project);
        assert.equal(cwd, session.worktree_path);
        return { exitCode: 0, stderr: '', stdout: 'wt/release\n\n--NIU-COMMITS--\n123abc Rollback\n\n--NIU-CHANGES--\n1 file changed' };
      } },
      cleanTerminal: text => text,
    }, session, project, event);
    removed = true;
    assert.equal(context.failed, false);
    assert.deepEqual(context.snapshot.partial, provider === 'codex'
      ? ['Some conversation is available only as recent terminal text'] : []);
    const text = JSON.stringify(context.snapshot);
    assert.match(text, /Implemented rollback\. TOKEN=\[REDACTED\]/);
    assert.match(text, /PASSWORD=\[REDACTED\]/);
    assert.match(text, /123abc Rollback/);
    assert.ok(context.snapshot.evidence.some(item => item.source.endsWith(work.id)));
    assert.doesNotMatch(text, /PERSONAL sentinel|sensitive|PASSWORD=private/);
  });
}

test('a read error preserves completed capture and a deadline ignores late source updates', async () => {
  let latePublish: (() => void) | undefined;
  const result = await captureWikiSession(session, project, event, [
    { label: 'notes', async read(publish) { publish([{ source: 'Note', text: 'Captured reason' }]); } },
    { label: 'Git', async read() { throw new Error('private details'); } },
    { label: 'terminal', async read(publish, signal) {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => {
        latePublish = () => publish([{ source: 'Terminal', text: 'Late' }]);
        resolve();
      }, { once: true }));
    } },
  ], 15);
  latePublish?.();
  assert.equal(result.failed, true);
  assert.deepEqual(result.snapshot.evidence, [{ source: 'Note', text: 'Captured reason' }]);
  assert.deepEqual(result.snapshot.partial, ['Could not capture Git', 'Timed out capturing terminal']);
});

test('Claude and Antigravity transcript copies retain ordered turns', async t => {
  const e = setup();
  t.after(e.cleanup);
  for (const [kind, records] of [
    ['claude', [
      { type: 'user', message: { content: 'Why rollback?' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Maintain compatibility.' }] } },
    ]],
    ['agy', [
      { type: 'USER_INPUT', content: 'Why rollback?' },
      { type: 'PLANNER_RESPONSE', content: 'Maintain compatibility.' },
    ]],
  ] as const) {
    const file = path.join(e.tmp, kind + '.jsonl');
    fs.writeFileSync(file, records.map(row => JSON.stringify(row)).join('\n'));
    const capture = await wikiTranscript({ file, kind, live: true }, kind);
    assert.equal(capture.truncated, false);
    assert.deepEqual(capture.evidence.map(item => item.text), ['Why rollback?', 'Maintain compatibility.']);
  }
});

test('long session parts stay ordered and are summarized before the final merge', async () => {
  const input = 'Opening context 🦉\n' + 'x'.repeat(82_000) + '\nClosing outcome.';
  const parts = splitWikiWork(input);
  assert.equal(parts.join(''), input);
  assert.ok(parts.length > 2);
  assert.ok(parts.every(part => part.length <= 40_000));
  const seen: string[] = [];
  const summary = await summarizeWikiWork(input, async prompt => {
    seen.push(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)).source);
    return JSON.stringify({ summary: `Part ${seen.length} TOKEN=secret` });
  });
  assert.deepEqual(seen, parts);
  assert.match(summary, /^Part 1 TOKEN=\[REDACTED\]/);
  assert.match(summary, new RegExp(`Part ${parts.length} TOKEN=\\[REDACTED\\]$`));
});

test('summary length has headroom for model overshoot but remains bounded', async () => {
  const input = 'x'.repeat(40_001);
  const summary = 'a'.repeat(2900);
  const result = await summarizeWikiWork(input, async () => JSON.stringify({ summary }));
  assert.equal(result, [summary, summary].join('\n\n'));
  await assert.rejects(summarizeWikiWork(input, async () =>
    JSON.stringify({ summary: 'x'.repeat(6001) })), /exceeds 6000/);
  await assert.rejects(summarizeWikiWork(input, async () => 'null'), /empty summary/);
});
