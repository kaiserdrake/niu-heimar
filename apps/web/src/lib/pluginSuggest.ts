// Rows and key handling for plugin commands in the prompt bar and command palette.

import { matchSlashCommand, type CommandSource } from '@9hub/plugin-sdk';
import { declaredLabels, type CommandRun, type PluginSlashCommand } from '../plugins/hostCommands';
import { matchesQuery } from './suggest';

export interface PluginCommandRow {
  id: string;
  label: string;
  desc: string;
  /** Text that Tab inserts. Absent when Tab runs the row. */
  complete?: string;
  run(source: CommandSource): CommandRun;
}

const tidy = (text: string) => text.trim().split(/\s+/).join(' ');
const fold = (text: string) => tidy(text).toLowerCase();

function describe(command: PluginSlashCommand): string {
  const hint = command.args?.hint ? ' ' + command.args.hint : '';
  const shortcut = command.shortcut ? ' (' + command.shortcut + ')' : '';
  return command.title + hint + shortcut + ' · ' + command.pluginName;
}

/** Each label of a command, followed by one row per choice. */
function labelRows(command: PluginSlashCommand, declared: string): PluginCommandRow[] {
  const label = tidy(declared);
  const choices = command.args?.choices ?? [];
  const row: PluginCommandRow = {
    id: command.id + ':' + label,
    label,
    desc: describe(command),
    complete: choices.length ? label + ' ' : undefined,
    run: source => command.run({ source, label: declared, rawArgs: '', args: [] }),
  };
  return [row, ...choices.map((choice): PluginCommandRow => ({
    id: row.id + ':' + choice.value,
    label: label + ' ' + choice.value,
    desc: choice.title + ' · ' + command.pluginName,
    complete: label + ' ' + choice.value,
    run: source => command.run({ source, label: declared, rawArgs: choice.value, args: [choice.value] }),
  }))];
}

/** Every label and choice, aliases included. Used by the prompt bar and its highlighting. */
export function promptRows(commands: readonly PluginSlashCommand[]): PluginCommandRow[] {
  return commands.flatMap(command => declaredLabels(command).flatMap(label => labelRows(command, label)));
}

/**
 * Plugin suggestions for a prompt that starts with "/". `exclusive` means the text already carries
 * arguments for a plugin command, so no other suggestion applies.
 */
export function suggestPluginRows(commands: readonly PluginSlashCommand[], text: string) {
  const query = fold(text);
  const match = matchSlashCommand(text, commands);
  if (match?.rawArgs) {
    return { exclusive: true, rows: promptRows([match.command]).filter(row => fold(row.label).startsWith(query)) };
  }
  const rows = commands.flatMap(command => declaredLabels(command).flatMap((label, index) => {
    const [row, ...choices] = labelRows(command, label);
    // Alias choices would double the list, so they wait until the alias is typed.
    return index === 0 || query.startsWith(fold(label)) ? [row, ...choices] : [row];
  })).filter(row => matchesQuery(row.label + ' ' + row.desc, query.slice(1)) || fold(row.label).startsWith(query));
  return { exclusive: false, rows };
}

/** The command a submitted prompt runs, if any. */
export function promptCommand(commands: readonly PluginSlashCommand[], text: string) {
  const match = matchSlashCommand(text, commands);
  if (!match) return null;
  const { command, label, rawArgs, args } = match;
  return () => command.run({ source: 'prompt', label, rawArgs, args });
}

/** Plain Enter on desktop runs a typed command. After Escape it stays an ordinary key. */
export function enterRunsCommand(
  key: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  state: { mobile: boolean; dismissed: boolean },
  commands: readonly PluginSlashCommand[],
  text: string,
): boolean {
  if (key.key !== 'Enter' || key.shiftKey || key.ctrlKey || key.metaKey || key.altKey) return false;
  return !state.mobile && !state.dismissed && matchSlashCommand(text, commands) !== null;
}

/**
 * Runs a command typed in a prompt. The draft is cleared only once the command starts, and comes
 * back if the command fails. Returns false if it did not start.
 */
export async function startPromptCommand(run: () => CommandRun, draft: {
  text: string;
  set(value: string): void;
  /** What the input holds now, or undefined once it is gone. */
  current(): string | undefined;
}): Promise<boolean> {
  const result = run();
  if (result === false) return false;
  draft.set('');
  if (await result) return true;
  const current = draft.current();
  // A slow failure must not overwrite a new draft.
  if (current !== undefined) draft.set(current && current !== draft.text ? draft.text + '\n' + current : draft.text);
  return true;
}

/**
 * Palette rows: the main label and its choices. `typed` is a row for a query that gives a command
 * arguments no other row offers; it belongs first.
 */
export function pluginPaletteRows(commands: readonly PluginSlashCommand[], query: string) {
  const rows = commands.flatMap(command => command.slash
    ? labelRows(command, command.slash)
    : [{ id: command.id, label: command.title, desc: describe(command),
        run: (source: CommandSource) => command.run({ source, rawArgs: '', args: [] }) }]);
  const palette = (row: PluginCommandRow) =>
    ({ id: row.id, label: row.label, desc: row.desc, run: () => row.run('palette') });

  const trimmed = query.trim();
  const line = trimmed.startsWith('/') ? trimmed : '/' + trimmed;
  const match = trimmed ? matchSlashCommand(line, commands) : null;
  let typed: ReturnType<typeof palette> | null = null;
  if (match?.rawArgs && !rows.some(row => fold(row.label) === fold(line))) {
    const { command, label, rawArgs, args } = match;
    typed = {
      id: command.id + ':typed',
      label: tidy(label) + ' ' + rawArgs,
      desc: describe(command),
      run: () => command.run({ source: 'palette', label, rawArgs, args }),
    };
  }
  return { rows: rows.map(palette), typed };
}
