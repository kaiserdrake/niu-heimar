import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReactElement } from 'react';
import { validateManifest, type AgentMessage, type PluginHost, type PluginImage } from '@9hub/plugin-sdk';
import { createFakeHost } from '@9hub/plugin-sdk/testing';
import { annotationMessage, deliver, selectable, type Owner } from '../../../vendor/annotateimg/src/message';
import { presets } from '../../../vendor/annotateimg/src/presets';
import lock from '../../../vendor/annotateimg.lock.json';
import { createHost, type HostState } from '../src/plugins/hostApi';
import { activePlugins, matchesShortcut, slashCommands } from '../src/plugins/registry';

const config = { plugins: [], state: {} };
const owner = { id: 'session', domain: 'WORK' } as const;
const file = new File(['edited'], 'annotation.png', { type: 'image/png' });

test('pinned AnnotateImg opens from Alt+A, both slashes and the chip in every domain', async () => {
  for (const domain of ['WORK', 'PERSONAL', 'EXTRAS'] as const) {
    const row = activePlugins(config, domain).find(r => r.manifest.id === 'annotateimg')!;
    const { manifest } = row;
    assert.equal(row.source, 'builtin');
    assert.equal(manifest.sourceRevision, lock.commit);
    assert.equal(row.version, lock.version);
    assert.deepEqual(validateManifest(manifest), []);
    const commands = [...manifest.commands!];
    const shortcut = commands.find(c => c.shortcut && matchesShortcut({
      key: 'a', code: 'KeyA', keyCode: 65, altKey: true, shiftKey: false,
      metaKey: false, ctrlKey: false, isComposing: false, repeat: false,
    }, c.shortcut));
    assert.ok(shortcut);
    const host = createFakeHost({ domain });
    for (const label of ['/annotate', '/annotateimg']) {
      const command = slashCommands(commands).find(c => c.label === label)!;
      assert.equal(command.run, shortcut.run);
      await command.run({ host });
      assert.ok(host.dialog?.());
      host.closeDialog();
    }
    const image = { file, name: file.name, attachmentId: 'original' };
    await manifest.imageActions!.find(a => a.label === 'Annotate')!.run({ host, image });
    const element = host.dialog!() as ReactElement<{ host: PluginHost; owner: Owner; image: PluginImage }>;
    assert.equal(typeof element.type, 'function');
    assert.equal(element.props.image, image);
    assert.equal(element.props.host, host);
    assert.deepEqual(element.props.owner, host.session());
  }
});

test('WORK host checks the skill, target and session and cleans up only after delivery', async () => {
  const { manifest } = activePlugins(config, 'WORK').find(r => r.manifest.id === 'annotateimg')!;
  const fake = createFakeHost({ session: owner });
  const agent = { session_id: owner.id, herdr_id: 't1', provider: 'codex', hc_state: 'live', status: 'busy' };
  const events: string[] = [];
  const sends: AgentMessage[] = [];
  let failed = true;
  const state: HostState = {
    session: owner, theme: fake.theme, notify: fake.notify,
    agents: [agent, { ...agent, herdr_id: 't2', status: 'blocked' }] as HostState['agents'],
    skills: ['WORK', 'PERSONAL'].map(domain => ({
      id: domain, slug: domain.toLowerCase(), name: domain, enabled: 1, domains_json: JSON.stringify([domain]),
    })) as HostState['skills'],
    async send(id, input) {
      assert.equal(id, 't1');
      if (failed) throw new Error('refused');
      sends.push(input);
      events.push('sent');
    },
  };
  const host = createHost(manifest, () => state, fake, undefined, {} as Storage);
  host.uploadAttachment = fake.uploadAttachment;
  host.deleteAttachment = async id => { events.push('delete ' + id); };
  const [target, blocked] = host.agents();
  assert.equal(selectable(blocked), false);
  assert.deepEqual(host.skills().map(s => s.slug), ['work']);
  const message = annotationMessage({ width: 640, height: 480 }, [], '', presets[1]);
  const send = () => deliver(host, owner, target, file, message, 'work', 'original');
  await assert.rejects(deliver(host, owner, blocked, file, message), /Target/);
  await assert.rejects(deliver(host, owner, target, file, message, 'personal'), /Skill/);
  assert.equal(fake.uploads.length, 0);
  await assert.rejects(send(), /refused/);
  assert.deepEqual(events, []);
  failed = false;
  await send();
  assert.deepEqual(events, ['sent', 'delete original']);
  assert.equal(sends[0].skillSlug, 'work');
  assert.match(sends[0].message, /Instruction: Fix this UI bug/);
  assert.equal(sends[0].attachments[0].id, fake.uploads[1].attachment.id);
  const pending = send();
  state.session = { ...owner, id: 'other' };
  await assert.rejects(pending, /session changed/i);
  assert.equal(host.session(), null);
  assert.equal(events.length, 2);
});

test('offline verifier rejects changed files, manifest drift and incompatible API or SDK', t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'verify-annotateimg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = 'scripts/verify-vendor.mjs';
  for (const path of [script, 'vendor/annotateimg', 'vendor/annotateimg.lock.json',
    'packages/plugin-sdk/package.json', 'packages/plugin-sdk/src/index.ts']) {
    cpSync(join(root, path), join(dir, path), { recursive: true });
  }
  function check(error?: RegExp) {
    const result = spawnSync(process.execPath, [join(dir, script)], { encoding: 'utf8' });
    assert.equal(result.status, error ? 1 : 0, result.stderr);
    if (error) assert.match(result.stderr, error);
  }
  check();
  const writeLock = (changes: object) =>
    writeFileSync(join(dir, 'vendor/annotateimg.lock.json'), JSON.stringify({ ...lock, ...changes }));
  writeLock({ version: '0.0.1' });
  check(/Manifest version/);
  writeLock({ apiVersion: 2 });
  check(/apiVersion/);
  writeLock({});
  writeFileSync(join(dir, 'packages/plugin-sdk/package.json'), '{"version":"2.0.0"}');
  check(/Incompatible SDK/);
  cpSync(join(root, 'packages/plugin-sdk/package.json'), join(dir, 'packages/plugin-sdk/package.json'));
  appendFileSync(join(dir, 'vendor/annotateimg/src/Editor.tsx'), '\n');
  check(/SHA-256 mismatch: src\/Editor.tsx/);
});
