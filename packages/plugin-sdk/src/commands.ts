// Slash command arguments: types, parser, matcher and validation.
// Shared by the in-page API (v1) and the sandboxed protocol (v2), so it needs no React.

import { isDisplayText, UNSAFE_TEXT } from './shared.js';

export const MAX_SLASH_LABEL = 64;
export const MAX_COMMAND_TITLE = 80;
export const MAX_ARGS_HINT = 80;
export const MAX_CHOICES = 20;
export const MAX_CHOICE_VALUE = 32;
export const MAX_CHOICE_TITLE = 80;

export interface PluginCommandChoice {
  /** One word, e.g. "next". Used for suggestions only; the host does not enforce it. */
  value: string;
  title: string;
}

/** Declaring this object, even empty, opts a command into receiving text after its label. */
export interface PluginCommandArgs {
  /** Short usage text, e.g. "[show|next|quiz]". */
  hint?: string;
  choices?: readonly PluginCommandChoice[];
}

export type CommandSource = 'prompt' | 'palette' | 'shortcut';

export interface CommandInvocation {
  source: CommandSource;
  /** Declared slash or alias that matched. Absent for a command with no slash. */
  label?: string;
  /** Text after the label, trimmed, with case and quotes unchanged. */
  rawArgs: string;
  args: readonly string[];
}

export interface SlashCommandLike {
  slash?: string;
  aliases?: readonly string[];
  args?: PluginCommandArgs;
}

export interface SlashMatch<T> {
  command: T;
  /** The declared label that matched, as written in the manifest. */
  label: string;
  rawArgs: string;
  args: string[];
}

const words = (value: string) => value.trim().split(/\s+/).filter(Boolean);

const labelPattern = /^\/[A-Za-z0-9_-]+(?: [A-Za-z0-9_-]+)*$/;

/** The comparison form of a label: single spaces, lower case. */
export function normalizeLabel(label: string): string {
  return words(label).join(' ').toLowerCase();
}

/** The first word of a label. It belongs to one owner (9hub, a skill or one plugin). */
export function labelHead(label: string): string {
  return words(label)[0]?.toLowerCase() ?? '';
}

export function isValidSlashLabel(label: unknown): label is string {
  if (typeof label !== 'string' || label.length > MAX_SLASH_LABEL || UNSAFE_TEXT.test(label)) return false;
  return labelPattern.test(words(label).join(' '));
}

function labelsOf(command: SlashCommandLike): string[] {
  const aliases = Array.isArray(command.aliases) ? command.aliases : [];
  return [command.slash, ...aliases].filter((label): label is string => typeof label === 'string');
}

/**
 * Every name a command occupies: each label, plus each label followed by each choice.
 * Two commands conflict when their claims intersect.
 */
export function commandClaims(command: SlashCommandLike): string[] {
  const rawChoices: unknown = command.args?.choices;
  const choices = Array.isArray(rawChoices) ? rawChoices : [];
  const claims = new Set<string>();
  for (const label of labelsOf(command)) {
    const base = normalizeLabel(label);
    if (!base) continue;
    claims.add(base);
    for (const choice of choices) {
      if (typeof choice?.value === 'string' && choice.value) claims.add(base + ' ' + choice.value.toLowerCase());
    }
  }
  return [...claims];
}

function argsErrors(args: unknown): string[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ['Invalid command args'];
  const { hint, choices, ...rest } = args as Record<string, unknown>;
  const errors: string[] = [];
  if (Object.keys(rest).length) errors.push('Unknown command args field');
  if (hint !== undefined && !isDisplayText(hint, MAX_ARGS_HINT)) errors.push('Invalid args hint');
  if (choices === undefined) return errors;
  if (!Array.isArray(choices) || choices.length > MAX_CHOICES) return [...errors, 'Invalid args choices'];
  const seen = new Set<string>();
  for (const choice of choices as Array<Partial<PluginCommandChoice> | null>) {
    const value = choice?.value;
    if (typeof value !== 'string' || value.length > MAX_CHOICE_VALUE || !/^[^\s"]+$/.test(value)
        || UNSAFE_TEXT.test(value)) {
      errors.push('Invalid choice value');
      continue;
    }
    if (!isDisplayText(choice?.title, MAX_CHOICE_TITLE)) errors.push('Invalid choice title');
    if (seen.has(value.toLowerCase())) errors.push('Duplicate choice ' + value.toLowerCase());
    seen.add(value.toLowerCase());
  }
  return errors;
}

/** Slash, alias, args and name-collision errors for one plugin's commands. */
export function commandErrors(commands: readonly (SlashCommandLike | null | undefined)[]): string[] {
  const errors: string[] = [];
  const claimed = new Set<string>();
  for (const command of commands) {
    if (!command || typeof command !== 'object') continue;
    const { slash, aliases, args } = command;
    if (slash !== undefined && !isValidSlashLabel(slash)) errors.push('Invalid slash');
    if (Array.isArray(aliases) && !aliases.every(isValidSlashLabel)) errors.push('Invalid slash');
    if (args !== undefined) {
      if (slash === undefined) errors.push('Command args require a slash');
      errors.push(...argsErrors(args));
    }
    // A label repeated inside one command is a mistake too; commandClaims() would hide it.
    const own = new Set<string>();
    for (const label of labelsOf(command).map(normalizeLabel)) {
      if (own.has(label)) errors.push('Duplicate slash ' + label);
      own.add(label);
    }
    for (const claim of commandClaims(command)) {
      if (claimed.has(claim)) errors.push('Duplicate slash ' + claim);
      claimed.add(claim);
    }
  }
  return errors;
}

/** Splits text into arguments. Double quotes group words. Never fails. */
export function parseCommandArgs(raw: string): string[] {
  const args: string[] = [];
  for (const match of raw.matchAll(/"((?:\\.|[^"\\])*)"(?=\s|$)|\S+/g)) {
    args.push(match[1] === undefined ? match[0] : match[1].replace(/\\(["\\])/g, '$1'));
  }
  return args;
}

/**
 * Finds the command for a one-line prompt. The longest matching label wins. When text follows a
 * label, only commands that declare `args` are considered.
 */
export function matchSlashCommand<T extends SlashCommandLike>(
  text: string,
  commands: readonly T[],
): SlashMatch<T> | null {
  const line = text.trim();
  if (!line.startsWith('/') || /[\r\n\u2028\u2029]/.test(line)) return null;

  let best: { command: T; label: string; size: number; rawArgs: string } | null = null;
  for (const command of commands) {
    for (const label of labelsOf(command)) {
      const parts = words(label);
      if (!parts.length || (best && parts.length <= best.size)) continue;
      let at = 0;
      const matched = parts.every(part => {
        const word = /^\s*(\S+)/.exec(line.slice(at));
        if (!word || word[1].toLowerCase() !== part.toLowerCase()) return false;
        at += word[0].length;
        return true;
      });
      if (!matched) continue;
      const rawArgs = line.slice(at).trim();
      if (rawArgs && !command.args) continue;
      best = { command, label, size: parts.length, rawArgs };
    }
  }
  if (!best) return null;
  const { command, label, rawArgs } = best;
  return { command, label, rawArgs, args: parseCommandArgs(rawArgs) };
}
