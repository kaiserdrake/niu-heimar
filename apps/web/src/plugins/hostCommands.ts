// Who owns a slash command name, and the command shape every prompt and palette matches against.
// The first word of a label has one owner: 9hub, then a skill, then one plugin.

import {
  commandClaims, labelHead,
  type CommandInvocation, type DomainName, type PluginCommand, type SlashCommandLike,
} from '@9hub/plugin-sdk';
import type { SkillRecord } from '../types';

const APP_COMMANDS = [
  'automation', 'brief', 'btw', 'delegate', 'healthcheck', 'instructions', 'note', 'notes',
  'notifications', 'plugins', 'providers', 'pty', 'refresh', 'research', 'route', 'run', 'save',
  'session', 'skills', 'spawn', 'terminal', 'tui', 'view', 'wiki-bootstrap', 'wiki-update',
];

// Agent CLI commands. 9hub passes them through, so no plugin may take them.
const AGENT_COMMANDS = [
  'clear', 'compact', 'config', 'context', 'cost', 'effort', 'exit', 'fast', 'help', 'init', 'login',
  'logout', 'mcp', 'memory', 'model', 'permissions', 'plan', 'quit', 'resume', 'rewind', 'status', 'usage',
];

export const RESERVED_COMMAND_NAMES: ReadonlySet<string> =
  new Set([...APP_COMMANDS, ...AGENT_COMMANDS].map(name => '/' + name));

/**
 * Whether the command actually started: `false` if the session or plugin changed first, otherwise
 * a promise that resolves to `false` when the command failed.
 */
export type CommandRun = false | Promise<boolean>;

export type DeclaredCommand = Pick<PluginCommand, 'id' | 'title' | 'slash' | 'aliases' | 'shortcut' | 'args'>;

/** One plugin command, whether it runs in the page (API v1) or in a sandboxed frame (v2). */
export interface PluginSlashCommand extends Omit<DeclaredCommand, 'id'> {
  /** `plugin:<pluginId>:<commandId>` */
  id: string;
  pluginId: string;
  pluginName: string;
  run(invocation: CommandInvocation): CommandRun;
}

export function pluginSlashCommand(
  plugin: { id: string; name: string }, command: DeclaredCommand, run: PluginSlashCommand['run'],
): PluginSlashCommand {
  const { title, slash, aliases, shortcut, args } = command;
  return { id: 'plugin:' + plugin.id + ':' + command.id, pluginId: plugin.id, pluginName: plugin.name,
    title, slash, aliases, shortcut, args, run };
}

export function declaredLabels({ slash, aliases }: SlashCommandLike): string[] {
  return [slash, ...aliases ?? []].filter((label): label is string => Boolean(label));
}

/**
 * Claims a plugin's command names in `owners` (first word to plugin name). Returns why the plugin
 * cannot have them, in which case nothing is claimed. Call in the order plugins were enabled.
 */
export function claimCommandNames(
  pluginName: string, commands: readonly SlashCommandLike[], owners: Map<string, string>,
): string | undefined {
  const names = [...new Set(commands.flatMap(command => commandClaims(command).map(labelHead)))];
  const reserved = names.find(name => RESERVED_COMMAND_NAMES.has(name));
  if (reserved) return 'Slash command ' + reserved + ' is reserved by 9hub';
  const taken = names.find(name => owners.has(name));
  if (taken) return 'Duplicate slash ' + taken + ', already used by ' + owners.get(taken);
  for (const name of names) owners.set(name, pluginName);
}

/** Command names held by skills that are enabled in `domain`. */
export function skillCommandNames(skills: readonly SkillRecord[], domain: DomainName | null): Set<string> {
  const names = new Set<string>();
  for (const skill of skills) {
    if (!domain || !skill.enabled || (domain === 'WORK' && !skill.verified)) continue;
    try {
      const domains: unknown = JSON.parse(skill.domains_json);
      if (!Array.isArray(domains) || !domains.includes(domain)) continue;
    } catch { continue; }
    names.add(labelHead(skill.slug.startsWith('/') ? skill.slug : '/' + skill.slug));
  }
  return names;
}

/** Labels that a skill takes away from these commands. */
export function skillHiddenLabels(
  commands: readonly SlashCommandLike[], skillNames: ReadonlySet<string>,
): string[] {
  return commands.flatMap(declaredLabels).filter(label => skillNames.has(labelHead(label)));
}

/** Drops labels owned by skills. A command that loses every label leaves the slash menu and palette. */
export function ownedCommands<T extends SlashCommandLike>(
  commands: readonly T[], skillNames: ReadonlySet<string>,
): T[] {
  return commands.flatMap(command => {
    const labels = declaredLabels(command);
    if (!labels.length) return [command];
    const [slash, ...aliases] = labels.filter(label => !skillNames.has(labelHead(label)));
    return slash ? [{ ...command, slash, aliases }] : [];
  });
}
