import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commandClaims, definePlugin, labelHead, matchSlashCommand, parseCommandArgs, validateManifest,
  type PluginCommand, type PluginCommandContext,
} from '../src/index.js';
import { createFakeHost } from '../src/testing.js';

const run = () => {};
const kanji: PluginCommand = { id: 'kanji', title: 'Kanji', slash: '/kanji', args: {}, run };
const annotate: PluginCommand = { id: 'annotate', title: 'Annotate', slash: '/annotate', run };
const commands = [kanji, annotate];
const match = (text: string, list: readonly PluginCommand[] = commands) => {
  const hit = matchSlashCommand(text, list);
  return hit && { label: hit.label, rawArgs: hit.rawArgs, args: hit.args };
};

test('spec examples', () => {
  assert.deepEqual(match('/kanji'), { label: '/kanji', rawArgs: '', args: [] });
  assert.deepEqual(match('/KANJI   Next'), { label: '/kanji', rawArgs: 'Next', args: ['Next'] });
  assert.deepEqual(match('/kanji foo')?.args, ['foo']);
  assert.deepEqual(match('/kanji add "hello world"')?.args, ['add', 'hello world']);
  assert.deepEqual(match('/kanji ""')?.args, ['']);
  assert.deepEqual(match('/kanji "open end')?.args, ['"open', 'end']);
  const next = { ...kanji, id: 'next', slash: '/kanji next' };
  assert.deepEqual(match('/kanji next 3', [kanji, next]), { label: '/kanji next', rawArgs: '3', args: ['3'] });
  assert.deepEqual(match('/kanji next 3', [next, kanji]), { label: '/kanji next', rawArgs: '3', args: ['3'] });
  assert.equal(match('/kanji next\nsecond line'), null);
  assert.equal(match('kanji'), null);
  assert.equal(match('/kanjix'), null);
  assert.equal(match('/kanji/next'), null);
  assert.equal(match('/'), null);
  assert.deepEqual(match('/kanji\u3000next')?.args, ['next']);
});

test('only commands that declare args accept text', () => {
  assert.deepEqual(match('/annotate'), { label: '/annotate', rawArgs: '', args: [] });
  assert.equal(match('/annotate this'), null);
  assert.equal(match('/annotate the login page is broken'), null);
  // A longer label without args steps aside for a shorter one that takes text.
  const next = { id: 'next', title: 'Next', slash: '/kanji next', run };
  assert.equal(match('/kanji next', [kanji, next])?.label, '/kanji next');
  assert.deepEqual(match('/kanji next 3', [kanji, next]), { label: '/kanji', rawArgs: 'next 3', args: ['next', '3'] });
});

test('aliases and empty labels', () => {
  const aliased = { ...kanji, aliases: ['/kj', ''] };
  assert.equal(match('/kj next', [aliased])?.label, '/kj');
  assert.equal(match('/x', [{ ...kanji, slash: undefined }]), null);
});

test('parser never fails', () => {
  assert.deepEqual(parseCommandArgs('a "b \\"c\\" \\\\" d'), ['a', 'b "c" \\', 'd']);
  assert.deepEqual(parseCommandArgs('a"b c" \'d e\' --f'), ['a"b', 'c"', "'d", "e'", '--f']);
  assert.deepEqual(parseCommandArgs('   '), []);
});

const manifest = (list: unknown[]) => ({
  id: 'p', name: 'P', version: '1.0.0', apiVersion: 1, domains: ['PERSONAL'], capabilities: [], commands: list,
});
const errors = (patch: object, others: object[] = []) =>
  validateManifest(manifest([{ id: 'c', title: 'C', slash: '/c', run, ...patch }, ...others]));

test('label and args validation', () => {
  assert.deepEqual(errors({ args: {} }), []);
  assert.deepEqual(errors({ slash: '/view ade', args: { hint: '[x]', choices: [{ value: 'a', title: 'A' }] } }), []);
  for (const patch of [
    { slash: '/' }, { slash: 'c' }, { slash: '/é' }, { slash: '/a.b' }, { slash: '/' + 'a'.repeat(70) },
    { aliases: ['nope'] }, { aliases: '/x' },
    { title: '' }, { title: 'a\u202eb' }, { title: 'x'.repeat(81) },
    { slash: undefined, args: {} },
    { args: [] }, { args: { extra: 1 } }, { args: { hint: '' } }, { args: { hint: 'a\nb' } },
    { args: { choices: {} } }, { args: { choices: [null] } },
    { args: { choices: [{ value: 'two words', title: 'A' }] } },
    { args: { choices: [{ value: 'q"', title: 'A' }] } },
    { args: { choices: [{ value: 'a', title: '' }] } },
    { args: { choices: [{ value: 'a', title: 'A' }, { value: 'A', title: 'B' }] } },
    { args: { choices: Array.from({ length: 21 }, (_, i) => ({ value: 'v' + i, title: 'V' })) } },
  ]) assert.ok(errors(patch).length, JSON.stringify(patch));
});

test('collisions cover whitespace and label-and-choice claims', () => {
  assert.ok(errors({ slash: '/a  b' }, [{ id: 'd', title: 'D', slash: '/A b', run }]).length);
  assert.ok(errors({ args: { choices: [{ value: 'Next', title: 'N' }] } },
    [{ id: 'd', title: 'D', slash: '/c next', run }]).length);
  assert.ok(errors({ aliases: ['/C'] }).length);
  assert.deepEqual(commandClaims({ slash: '/C', aliases: ['/d  e'], args: { choices: [{ value: 'F', title: 'f' }] } }),
    ['/c', '/c f', '/d e', '/d e f']);
  assert.equal(labelHead('  /View ade'), '/view');
});

test('run({ host }) still compiles and invocation is delivered', () => {
  let seen: PluginCommandContext['invocation'];
  const plugin = definePlugin({
    id: 'p', name: 'P', version: '1.0.0', apiVersion: 1, domains: ['PERSONAL'], capabilities: [],
    commands: [{ id: 'c', title: 'C', slash: '/c', args: {}, run({ invocation }) { seen = invocation; } }],
  });
  const host = createFakeHost();
  plugin.commands[0].run({ host });
  assert.equal(seen, undefined);
  const hit = matchSlashCommand('/c one two', plugin.commands)!;
  plugin.commands[0].run({ host, invocation: { source: 'prompt', label: hit.label, rawArgs: hit.rawArgs, args: hit.args } });
  assert.deepEqual(seen, { source: 'prompt', label: '/c', rawArgs: 'one two', args: ['one', 'two'] });
});
