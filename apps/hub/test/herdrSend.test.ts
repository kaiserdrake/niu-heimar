import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentRunRecord, SkillRecord } from '../src/types.js';
import { HerdrCoreBridge, mapHcTerminalStatus, markLostAgent, sessionSendTarget, withPickedSkill, type HcTerminalInfo } from '../src/herdr.js';

test('a live terminal refusing hc send never launches headless', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-send-'));
  const { PATH, HOME } = process.env;
  t.after(() => {
    Object.assign(process.env, { PATH, HOME });
    fs.rmSync(dir, { recursive: true });
  });
  process.env.HOME = process.env.PATH = dir;
  fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\necho ran > ran\n', { mode: 0o700 });
  const bridge = new HerdrCoreBridge('/bin/false');
  const fallback = { cwd: dir, provider: 'claude' as const, model: 'test' };
  for (const state of ['blocked', 'idle', 'unknown']) {
    bridge.listTerminals = async (_, strict) => {
      assert.equal(strict, true);
      if (state === 'unknown') throw new Error('offline');
      return [{ address: 't1', state: 'live', status: { state }, labels: {}, cwd: dir, argv: [] }];
    };
    await assert.rejects(bridge.sendMessage('t1', 'test', fallback), /hc send failed/);
    assert.equal(fs.existsSync(path.join(dir, 'ran')), false);
  }
  bridge.listTerminals = async () => [];
  assert.equal((await bridge.sendMessage('t1', 'test', fallback)).deliveredVia, 'headless');
  assert.ok(fs.existsSync(path.join(dir, 'ran')));
});


test('send requires the session record and matching terminal, including domain when labelled', () => {
  const nodes = [{ session_id: 'one', herdr_id: 't1' }] as AgentRunRecord[];
  const terminal = { address: 't1', labels: { session: 'one', domain: 'PERSONAL' } } as HcTerminalInfo;
  assert.equal(sessionSendTarget(nodes, 'one', 'PERSONAL', 't1', terminal), nodes[0]);
  assert.equal(sessionSendTarget(nodes, 'one', 'WORK', 't1', terminal), undefined);
  assert.equal(sessionSendTarget(nodes, 'two', 'PERSONAL', 't1', terminal), undefined);
  assert.equal(sessionSendTarget([], 'one', 'PERSONAL', 't1', terminal), undefined);
  assert.equal(sessionSendTarget(nodes, 'one', 'PERSONAL', 't1', null), undefined);
  for (const labels of [{}, { session: 'two' }]) {
    assert.equal(sessionSendTarget(nodes, 'one', 'PERSONAL', 't1', { ...terminal, labels }), undefined);
  }
});

test('only an enabled, explicitly picked skill in the session domain expands', () => {
  const skill = { slug: '/develop', enabled: 1, domains_json: '["PERSONAL"]', name: 'Dev', prompt_template: 'expanded' } as SkillRecord;
  for (const text of ['[Page annotation] /develop', 'Comment /develop']) {
    assert.equal(withPickedSkill(text, undefined, 'PERSONAL', [skill]), text);
    assert.equal(withPickedSkill(text, skill.slug, 'PERSONAL', [skill]), text + '\n\n---\n[Skill /develop — Dev]\nexpanded');
    assert.equal(withPickedSkill(text, skill.slug, 'WORK', [skill]), null);
    assert.equal(withPickedSkill(text, skill.slug, 'PERSONAL', [{ ...skill, enabled: 0 }]), null);
  }
});

test('an agent terminal recovered as a plain shell counts as terminated', () => {
  const shell = {
    address: 't1', state: 'live', status: null, cwd: '/', argv: ['/usr/bin/zsh'],
    labels: { session: 'one', provider: 'claude', role: 'orchestrator' },
    foreground: { name: 'zsh', argv: ['/usr/bin/zsh'] },
  } as HcTerminalInfo;
  const lost = markLostAgent(shell);
  assert.equal(lost.state, 'finished');
  assert.equal(lost.reason, 'lost');
  assert.equal(mapHcTerminalStatus(lost), 'done');
  for (const change of [
    { argv: ['claude', '--model', 'x'] },
    { argv: ['/usr/bin/zsh', '-c', 'claude --resume x'] },
    { labels: { 'niu.pty': 'x' } },
    { status: { state: 'idle' } },
    { foreground: { name: 'claude', argv: ['claude'] } },
    { foreground: { name: 'node', argv: ['node', '/usr/bin/codex'] } },
  ]) {
    const term = { ...shell, ...change } as HcTerminalInfo;
    assert.equal(markLostAgent(term), term);
  }
});
