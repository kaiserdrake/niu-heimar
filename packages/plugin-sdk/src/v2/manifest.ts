// Strict validation of manifest.json. Data only: nothing from the plugin is executed.

import { commandErrors, MAX_COMMAND_TITLE, MAX_SLASH_LABEL } from '../commands.js';
import { CAPABILITIES, DOMAINS, isSemver, PLUGIN_ID, shortcutKey } from '../shared.js';
import { array, display, identifier, literal, match, object, utf8Bytes, type Check } from './check.js';
import { MANIFEST_LIMITS, PACKAGE_LIMITS } from './limits.js';
import { APP_SHORTCUTS } from './shortcuts.js';
import type { PluginManifestV2 } from './types.js';

/** A relative path that stays inside the package on every operating system. */
export function isSafePackagePath(path: unknown): path is string {
  if (typeof path !== 'string' || !path || utf8Bytes(path) > PACKAGE_LIMITS.pathLength) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(path) || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/**
 * A plain https origin with a DNS name. IP addresses and local names are refused. The host must
 * also refuse its own addresses, which this check cannot know.
 */
export function isNetworkOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 200) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:' || url.origin !== value) return false;
  const host = url.hostname;
  return /^(?=.{1,190}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)
    && !/(^|\.)(localhost|local|internal)$/.test(host);
}

/**
 * Why a plugin name or id is refused. 9hub draws the name, so it must not read as 9hub or as a
 * built-in plugin. Look-alike letters of other scripts are not caught; the id is shown as well.
 */
export function reservedName(value: string, field: 'id' | 'name' = 'name'): string | undefined {
  const plain = value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/9hub|niuheimar/.test(plain)) return 'may not use the name of 9hub';
  // The hub refuses a built-in id itself, with its own error.
  if (field === 'name' && plain === 'annotateimg') return 'is the name of a built-in plugin';
}

const id = match(PLUGIN_ID, MANIFEST_LIMITS.idLength);
const fail = (path: string, message: string) => [path + ': ' + message];
const check = (test: (value: unknown) => boolean, message: string): Check =>
  (value, path) => test(value) ? [] : fail(path, message);
const anything: Check = () => [];

const command = object(
  { id, title: display(MAX_COMMAND_TITLE) },
  {
    slash: match(/^\//, MAX_SLASH_LABEL),
    aliases: array(match(/^\//, MAX_SLASH_LABEL), MANIFEST_LIMITS.aliases),
    shortcut: match(/^(?:(?:ctrl|alt|meta|shift)\+){1,3}[A-Za-z0-9]{1,16}$/i, 40),
    // Checked by commandErrors, which the in-page API shares.
    args: anything,
  },
);

const schema = object(
  {
    id,
    name: display(MANIFEST_LIMITS.nameLength),
    version: check(value => typeof value === 'string' && value.length <= 64 && isSemver(value),
      'expected a semantic version'),
    apiVersion: literal(2),
    entry: check(value => isSafePackagePath(value) && /^[A-Za-z0-9._/-]+\.html$/.test(value),
      'expected a relative .html path'),
    domains: array(literal(...DOMAINS), DOMAINS.length),
    capabilities: array(literal(...CAPABILITIES), CAPABILITIES.length),
  },
  {
    description: display(MANIFEST_LIMITS.descriptionLength),
    network: array(check(isNetworkOrigin, 'expected an https origin such as https://example.org'),
      MANIFEST_LIMITS.network),
    commands: array(command, MANIFEST_LIMITS.commands),
    imageActions: array(object({ id, label: display(40) }), MANIFEST_LIMITS.imageActions),
    surfaces: array(object(
      { id: identifier, type: literal('card', 'window', 'panel', 'settings') },
      { title: display(80) },
    ), MANIFEST_LIMITS.surfaces),
  },
);

function duplicates(path: string, values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.flatMap(value => seen.has(value) ? fail(path, 'duplicate ' + value) : (seen.add(value), []));
}

export type ManifestResult =
  | { ok: true; manifest: PluginManifestV2 }
  | { ok: false; errors: string[] };

export function parseManifestV2(input: unknown): ManifestResult {
  const shape = schema(input, '');
  if (shape.length) return { ok: false, errors: shape };
  const manifest = input as PluginManifestV2;
  const commands = manifest.commands ?? [];
  const surfaces = manifest.surfaces ?? [];
  const shortcuts = commands.flatMap(c => c.shortcut ? [shortcutKey(c.shortcut)] : []);
  const reserved = new Set(APP_SHORTCUTS.map(shortcutKey));
  const errors = [
    ...(['id', 'name'] as const).flatMap(field => {
      const reason = reservedName(manifest[field], field);
      return reason ? fail(field, reason) : [];
    }),
    ...(manifest.domains.length ? [] : fail('domains', 'at least one domain is required')),
    ...duplicates('domains', manifest.domains),
    ...duplicates('capabilities', manifest.capabilities),
    ...duplicates('commands', commands.map(c => c.id)),
    ...duplicates('commands shortcut', shortcuts),
    ...shortcuts.filter(s => reserved.has(s)).flatMap(s => fail('commands shortcut', s + ' belongs to 9hub')),
    // A plain or shifted key would take over ordinary typing.
    ...commands.filter(c => c.shortcut && !/(ctrl|alt|meta)\+/i.test(c.shortcut))
      .flatMap(c => fail('commands shortcut', c.shortcut + ' needs Ctrl, Alt or Meta')),
    ...commandErrors(commands),
    ...duplicates('imageActions', (manifest.imageActions ?? []).map(a => a.id)),
    ...duplicates('surfaces', surfaces.map(s => s.id)),
    ...surfaces.filter(s => s.type === 'panel' && !s.title).flatMap(s => fail('surfaces', s.id + ' needs a title')),
    ...(surfaces.filter(s => s.type === 'settings').length > 1 ? fail('surfaces', 'only one settings surface') : []),
  ];
  for (const [type, capability] of [['card', 'ade:cards'], ['window', 'windows']] as const) {
    if (surfaces.some(s => s.type === type) && !manifest.capabilities.includes(capability))
      errors.push(...fail('surfaces', `a ${type} surface needs the ${capability} capability`));
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest };
}

/** Parses the bytes of manifest.json as found in a package. */
export function parseManifestText(source: string): ManifestResult {
  if (source.length > PACKAGE_LIMITS.manifestBytes || utf8Bytes(source) > PACKAGE_LIMITS.manifestBytes)
    return { ok: false, errors: ['manifest.json: too large'] };
  let input: unknown;
  try { input = JSON.parse(source); } catch { return { ok: false, errors: ['manifest.json: not valid JSON'] }; }
  return parseManifestV2(input);
}
