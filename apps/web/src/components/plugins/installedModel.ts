// What the Plugins page says about an installed plugin. Pure, so it can be tested without a browser.

import { commandClaims, labelHead, shortcutKey, type DomainName } from '@9hub/plugin-sdk/v2';
import type { PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import { RESERVED_COMMAND_NAMES, skillCommandNames } from '../../plugins/hostCommands';
import type {
  InstalledPlugin, PermissionChanges, PluginManagement, PluginSource, SourceInput,
} from '../../plugins/installedApi';
import type { SkillRecord } from '../../types';

export const CAPABILITY_TEXT: Record<string, string> = {
  'agents:send': 'See agent names and status, and ask to message an agent. You confirm each message.',
  attachments: 'Upload attachments, and use or delete the ones it uploaded or was given.',
  'skills:read': 'See the skills that are on in the current domain.',
  storage: 'Save preferences in this browser.',
  'ade:cards': 'Show cards in the ADE.',
  windows: 'Open floating windows.',
  'prompt:attach': 'Add text and attachments to your prompt. You send it.',
  'files:save': 'Save a file to your downloads when you click in the plugin or run its command.',
  'links:open': 'Ask to open a web link. You see the address and confirm it.',
};

/**
 * The network limits are browser rules plus a script guard. Neither is complete, so no text here
 * may promise that a plugin cannot send data out.
 */
export function networkText(hosts: readonly string[]): string {
  return hosts.length
    ? '9hub limits the plugin to these hosts. It can send them anything it can see, including text you type after its commands.'
    : 'The plugin asks for no network hosts, and 9hub blocks ordinary requests from it.';
}

export const NETWORK_CAVEAT = 'This limit is not airtight. Browsers leave ways around it: 9hub removes WebRTC '
  + 'with a script guard, which reduces that risk but is not a guarantee. A page can also ask the browser to look '
  + 'up or connect to a host early (dns-prefetch, preconnect); whether that is stopped has not been tested. '
  + 'Enable only plugins whose author you trust.';

export function sourceText(source: PluginSource): string {
  if (source.type === 'url') return 'Release link: ' + source.url;
  return (source.type === 'link' ? 'Linked folder: ' : 'Copy of folder: ') + source.path;
}

/** The add form's input, or why it cannot be sent. */
export function sourceInput(kind: 'url' | 'folder', value: string, link: boolean): SourceInput | { error: string } {
  const text = value.trim();
  if (kind === 'url') {
    return /^https:\/\/\S+$/i.test(text) ? { url: text } : { error: 'Enter an https:// link to a .tgz release.' };
  }
  return /^(\/|~(\/|$))/.test(text) ? { path: text, link }
    : { error: 'Enter a folder on the hub machine, starting with / or ~.' };
}

export function managementText(management: PluginManagement | null): string | null {
  if (!management || management.available) return null;
  return management.reason === 'pairing_disabled'
    ? 'Browser pairing is turned off, so plugins cannot be added, changed or removed. Set NIU_PAIRING_MODE to '
      + '"all" or "remote", restart the hub and pair this browser.'
    : 'This browser is not paired, so it cannot add, change or remove plugins. Pair it first. In "remote" '
      + 'pairing mode, a browser on the hub machine is not asked to pair: open 9hub at its network address instead.';
}

/** The switches shown on the review screen. WORK is never on unless it was switched on before. */
export function defaultSwitches(plugin: InstalledPlugin): { domains: DomainName[]; work: boolean } {
  const chosen = plugin.domains.filter(domain => domain !== 'WORK');
  return {
    domains: chosen.length ? chosen : plugin.manifest.domains.filter(domain => domain !== 'WORK'),
    work: plugin.allowedInWork,
  };
}

/** The full list of switches, as the hub expects it. */
export function switchList(domains: readonly DomainName[], work: boolean): DomainName[] {
  const list = domains.filter(domain => domain !== 'WORK');
  return work ? [...list, 'WORK'] : list;
}

export interface NameOwner {
  name: string;
  commands: readonly { slash?: string; aliases?: readonly string[]; shortcut?: string }[];
}

const names = (commands: NameOwner['commands']) =>
  [...new Set(commands.flatMap(command => commandClaims(command).map(labelHead)))];
const shortcuts = (commands: NameOwner['commands']) =>
  commands.flatMap(command => command.shortcut ? [shortcutKey(command.shortcut)] : []);

export interface Conflict {
  /** `blocks`: the whole plugin does not run. `hides`: one name is hidden in some domains. */
  effect: 'blocks' | 'hides';
  text: string;
}

/** Every command name and shortcut of `manifest` that something else holds. */
export function nameConflicts(
  manifest: PluginManifestV2, others: readonly NameOwner[], skills: readonly SkillRecord[],
): Conflict[] {
  const commands = manifest.commands ?? [];
  const conflicts: Conflict[] = [];
  for (const name of names(commands)) {
    if (RESERVED_COMMAND_NAMES.has(name)) {
      conflicts.push({ effect: 'blocks', text: name + ' is reserved by 9hub. The plugin cannot run.' });
      continue;
    }
    for (const other of others) if (names(other.commands).includes(name)) conflicts.push({
      effect: 'blocks',
      text: name + ' is also used by ' + other.name + '. Built-in plugins keep their names, otherwise the one '
        + 'enabled first does, and the later plugin does not run.',
    });
    const hidden = manifest.domains.filter(domain => skillCommandNames(skills, domain).has(name));
    if (hidden.length) conflicts.push({
      effect: 'hides',
      text: name + ' is used by a skill in ' + hidden.join(', ') + '. The skill wins while it is on.',
    });
  }
  for (const key of new Set(shortcuts(commands))) {
    for (const other of others) if (shortcuts(other.commands).includes(key)) conflicts.push({
      effect: 'blocks', text: 'Shortcut ' + key + ' is also used by ' + other.name + '. Only one of them runs.',
    });
  }
  return conflicts;
}

const CHANGE_LABELS: Record<keyof PermissionChanges, string> = {
  name: 'Name',
  source: 'Downloaded from',
  capabilities: 'Capabilities',
  network: 'Network hosts',
  domains: 'Domains',
  commands: 'Command names',
  shortcuts: 'Shortcuts',
  imageActions: 'Image buttons',
};

/** What a waiting update asks for that the current version does not. */
export function changeLines(changes: PermissionChanges): { label: string; values: string[] }[] {
  return (Object.keys(CHANGE_LABELS) as (keyof PermissionChanges)[])
    .filter(key => changes[key].length)
    .map(key => ({ label: CHANGE_LABELS[key], values: changes[key] }));
}
