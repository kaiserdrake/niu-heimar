// Plugin folders on the hub machine: copying, reading a linked one and fingerprinting.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSafePackagePath, PACKAGE_LIMITS, parseManifestText, type PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import { checkPluginDirectory, type CheckedPlugin } from '@9hub/plugin-sdk/pack';
import { expandHome } from '../db.js';
import { PluginError } from './errors.js';

const invalid = (message: string) => new PluginError(400, 'invalid_package', message);
const contains = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** The real path of a folder the user typed. It must be separate from the hub's own plugin store. */
export function resolveFolder(input: string, stateDir: string): string {
  const expanded = expandHome(input.trim());
  if (!path.isAbsolute(expanded)) throw new PluginError(400, 'bad_request', 'Enter an absolute folder path');
  let real: string;
  try { real = fs.realpathSync.native(expanded); } catch { throw invalid('Folder not found: ' + input); }
  if (!fs.statSync(real).isDirectory()) throw invalid('Not a folder: ' + input);
  const state = fs.realpathSync.native(stateDir);
  // The state folder holds pairing data and attachments, which must never be served.
  if (contains(state, real) || contains(real, state)) throw invalid('This folder overlaps the hub\'s own state folder');
  return real;
}

/** Copies a plugin folder, refusing links and special files. */
export function copyFolder(source: string, target: string): void {
  let files = 0;
  let bytes = 0;
  function walk(folder: string) {
    for (const name of fs.readdirSync(path.join(source, folder))) {
      const relative = folder ? folder + '/' + name : name;
      if (!isSafePackagePath(relative)) throw invalid('Unsafe or too long path: ' + relative);
      const from = path.join(source, relative);
      const stat = fs.lstatSync(from);
      if (stat.isDirectory()) {
        fs.mkdirSync(path.join(target, relative), { recursive: true });
        walk(relative);
        continue;
      }
      if (!stat.isFile()) throw invalid('Links and special files are not allowed: ' + relative);
      if (++files > PACKAGE_LIMITS.files) throw invalid('More than ' + PACKAGE_LIMITS.files + ' files');
      if ((bytes += stat.size) > PACKAGE_LIMITS.unpackedBytes)
        throw new PluginError(400, 'too_large', 'The unpacked size is over the limit');
      const fd = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.size !== stat.size) throw invalid('File changed while copying: ' + relative);
        fs.writeFileSync(path.join(target, relative), fs.readFileSync(fd), { flag: 'wx', mode: 0o600 });
      } finally { fs.closeSync(fd); }
    }
  }
  walk('');
}

/** The full package checks, shared with `9hub-plugin check`. */
export async function inspectFolder(directory: string): Promise<CheckedPlugin> {
  try {
    return await checkPluginDirectory(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw invalid('Could not read the plugin folder');
    throw invalid((error as Error).message.replaceAll(directory, 'the package'));
  }
}

/** Identifies the installed files, whatever they were installed from. */
export function fingerprintFiles(directory: string, files: CheckedPlugin['files']): string {
  const hash = createHash('sha256');
  for (const file of files.map(entry => entry.path).sort())
    hash.update(file + '\0' + sha256(fs.readFileSync(path.join(directory, file))) + '\n');
  return hash.digest('hex');
}

/** manifest.json of a linked folder, read again on each listing so that new builds show up. */
export function readLinkedManifest(folder: string): { manifest: PluginManifestV2; fingerprint: string } {
  const regular = (file: string) => {
    const stat = fs.lstatSync(path.join(folder, file), { throwIfNoEntry: false });
    return stat?.isFile() ? stat : undefined;
  };
  const stat = regular('manifest.json');
  if (!stat || stat.size > PACKAGE_LIMITS.manifestBytes) throw invalid('manifest.json is missing or too large');
  const text = fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8');
  const result = parseManifestText(text);
  if (!result.ok) throw invalid('Invalid manifest.json: ' + result.errors.join('; '));
  if (!regular(result.manifest.entry)) throw invalid('Missing entry page: ' + result.manifest.entry);
  return { manifest: result.manifest, fingerprint: sha256(text) };
}
