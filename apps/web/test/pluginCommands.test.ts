import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { labelHead, type CommandInvocation, type PluginManifest } from '@9hub/plugin-sdk';
import {
  enterRunsCommand, pluginPaletteRows, promptCommand, promptRows, startPromptCommand, suggestPluginRows,
} from '../src/lib/pluginSuggest';
import {
  ownedCommands, pluginSlashCommand, RESERVED_COMMAND_NAMES, skillCommandNames, skillHiddenLabels,
  type DeclaredCommand,
} from '../src/plugins/hostCommands';
import { BUILTINS, mergePlugins } from '../src/plugins/registry';
import type { SkillRecord } from '../src/types';

const calls: CommandInvocation[] = [];
const command = (fields: Partial<DeclaredCommand> & { id: string }, plugin = 'kanjilearn') =>
  pluginSlashCommand({ id: plugin, name: plugin }, { title: 'Study kanji', ...fields },
    invocation => { calls.push(invocation); return Promise.resolve(true); });
const kanji = command({
  id: 'kanji', slash: '/kanji', aliases: ['/kj'],
  args: { hint: '[next|quiz]', choices: [{ value: 'next', title: 'Next kanji' }, { value: 'quiz', title: 'Quiz' }] },
});
const annotate = command({ id: 'open', slash: '/annotate', title: 'Mark up' }, 'annotateimg');
const commands = [kanji, annotate];
const labels = (text: string) => suggestPluginRows(commands, text).rows.map(row => row.label);

/** The invocation a callback produced. */
function invoked(run: () => unknown) {
  calls.length = 0;
  run();
  assert.equal(calls.length, 1);
  return calls[0];
}

test('the prompt, its rows and the palette pass the same arguments', () => {
  const typed = invoked(promptCommand(commands, '/kanji next')!);
  assert.deepEqual(typed, { source: 'prompt', label: '/kanji', rawArgs: 'next', args: ['next'] });
  const row = suggestPluginRows(commands, '/kanji n').rows[0];
  assert.deepEqual(invoked(() => row.run('prompt')), typed);
  for (const query of ['/kanji next', 'kanji next']) {
    const { rows, typed: extra } = pluginPaletteRows(commands, query);
    assert.equal(extra, null);
    assert.deepEqual(invoked(rows.find(r => r.label === '/kanji next')!.run), { ...typed, source: 'palette' });
  }
});

test('only commands that declare args take text', () => {
  assert.equal(promptCommand(commands, '/annotate some text'), null);
  assert.equal(promptCommand(commands, '/kanji next\nmore'), null);
  assert.equal(invoked(promptCommand(commands, ' /ANNOTATE ')!).rawArgs, '');
  assert.equal(pluginPaletteRows(commands, 'annotate some text').typed, null);
});

test('suggestions list choices, narrow with arguments and stop for unknown ones', () => {
  assert.deepEqual(labels('/kanji'), ['/kanji', '/kanji next', '/kanji quiz', '/kj']);
  assert.deepEqual(labels('/kj'), ['/kj', '/kj next', '/kj quiz']);
  assert.equal(suggestPluginRows(commands, '/kanji n').exclusive, true);
  assert.deepEqual(labels('/kanji  n'), ['/kanji next']);
  assert.deepEqual(labels('/kanji foo'), []);
  assert.equal(suggestPluginRows(commands, '/kanji foo').exclusive, true);
  assert.equal(suggestPluginRows(commands, '/annotate some text').exclusive, false);
  // Tab completes commands with choices and runs the others.
  const [main, next] = suggestPluginRows(commands, '/kanji').rows;
  assert.equal(main.complete, '/kanji ');
  assert.equal(next.complete, '/kanji next');
  assert.equal(suggestPluginRows(commands, '/annotate').rows[0].complete, undefined);
  assert.equal(new Set(promptRows(commands).map(r => r.id)).size, promptRows(commands).length);
});

test('the palette hides aliases and puts typed arguments first', () => {
  assert.deepEqual(pluginPaletteRows(commands, '').rows.map(r => r.label),
    ['/kanji', '/kanji next', '/kanji quiz', '/annotate']);
  const { typed } = pluginPaletteRows(commands, 'kj add "two words"');
  assert.equal(typed!.label, '/kj add "two words"');
  assert.match(typed!.desc, /kanjilearn/);
  assert.deepEqual(invoked(typed!.run).args, ['add', 'two words']);
  const untitled = pluginPaletteRows([command({ id: 'x', title: 'No slash' })], '').rows[0];
  assert.equal(untitled.label, 'No slash');
  assert.equal(invoked(untitled.run).label, undefined);
});

test('plain Enter runs on desktop only, and not after Escape', () => {
  const enter = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
  const desktop = { mobile: false, dismissed: false };
  assert.ok(enterRunsCommand(enter, desktop, commands, '/kanji foo'));
  assert.ok(!enterRunsCommand(enter, desktop, commands, '/annotate some text'));
  assert.ok(!enterRunsCommand(enter, { ...desktop, mobile: true }, commands, '/kanji foo'));
  assert.ok(!enterRunsCommand(enter, { ...desktop, dismissed: true }, commands, '/kanji foo'));
  for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey'])
    assert.ok(!enterRunsCommand({ ...enter, [modifier]: true }, desktop, commands, '/kanji foo'));
});

test('the draft clears once a command starts and returns if it fails', async () => {
  async function play(run: Parameters<typeof startPromptCommand>[0], typedMeanwhile = '') {
    let value: string | undefined = '/kanji foo';
    const started = await startPromptCommand(run, {
      text: value, set: next => { value = next; }, current: () => value && value + typedMeanwhile,
    });
    return { started, value };
  }
  assert.deepEqual(await play(() => false), { started: false, value: '/kanji foo' });
  assert.deepEqual(await play(() => Promise.resolve(true)), { started: true, value: '' });
  assert.deepEqual(await play(() => Promise.resolve(false)), { started: true, value: '/kanji foo' });

  let value = '/kanji foo';
  await startPromptCommand(async () => { value = 'new draft'; return false; },
    { text: '/kanji foo', set: next => { if (next) value = next; }, current: () => value });
  assert.equal(value, '/kanji foo\nnew draft');
});

test('skills take a name from a plugin, but not its shortcut', () => {
  const skill = (slug: string, extra: Partial<SkillRecord> = {}) =>
    ({ slug, enabled: 1, verified: 1, domains_json: '["PERSONAL","WORK"]', ...extra }) as SkillRecord;
  const skills = [skill('/kanji'), skill('/annotate', { enabled: 0 }), skill('/kj', { verified: 0 })];
  assert.deepEqual([...skillCommandNames(skills, 'PERSONAL')], ['/kanji', '/kj']);
  assert.deepEqual([...skillCommandNames(skills, 'WORK')], ['/kanji']);
  assert.deepEqual([...skillCommandNames(skills, 'EXTRAS')], []);
  assert.deepEqual([...skillCommandNames(skills, null)], []);
  const names = skillCommandNames(skills, 'WORK');
  assert.deepEqual(ownedCommands(commands, names).map(c => c.slash), ['/kj', '/annotate']);
  assert.deepEqual(ownedCommands(commands, skillCommandNames(skills, 'PERSONAL')), [{ ...annotate, aliases: [] }]);
  assert.deepEqual(skillHiddenLabels(commands, names), ['/kanji']);
});

test('reserved and taken names make a plugin incompatible', () => {
  const editor = BUILTINS[0];
  const plugin = (id: string, fields: Partial<DeclaredCommand>): PluginManifest => ({
    ...editor, id, name: id, commands: [{ id, title: id, run() {}, ...fields }],
  });
  const merge = (state: Record<string, { enabled: boolean }>, ...plugins: PluginManifest[]) =>
    mergePlugins({ state }, 'PERSONAL', plugins).map(row => row.incompatible);
  for (const slash of ['/run nightly', '/brief summary', '/btw', '/Model'])
    assert.match(merge({}, plugin('a', { slash }))[0]!, /reserved by 9hub/);
  // The first word has one owner, even when the full labels differ.
  const first = plugin('first', { slash: '/kanji' });
  const second = plugin('second', { slash: '/kanji next' });
  assert.deepEqual(merge({}, first, second), [undefined, 'Duplicate slash /kanji, already used by first']);
  // A disabled plugin holds no name.
  assert.deepEqual(merge({ first: { enabled: false } }, first, second),
    ['Duplicate slash /kanji, already used by second', undefined]);
});

test('every built-in slash command name is reserved', () => {
  const sources = ['../src/App.tsx', '../src/views/ResearchView.tsx']
    .map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
  const builtin = [...sources.matchAll(/label: ['`](\/[a-z-]+)/g)].map(m => labelHead(m[1]));
  assert.ok(builtin.includes('/view') && builtin.includes('/clear'));
  assert.deepEqual(builtin.filter(name => !RESERVED_COMMAND_NAMES.has(name)), []);
});
