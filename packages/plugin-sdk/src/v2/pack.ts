// Node only: checks a built plugin folder and writes the .tgz that 9hub installs.
// Layout: manifest.json, the entry page and its assets at the root of the archive.

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PACKAGE_LIMITS } from './limits.js';
import { isSafePackagePath, parseManifestText } from './manifest.js';
import type { PluginManifestV2 } from './types.js';

export interface CheckedPlugin {
  manifest: PluginManifestV2;
  files: { path: string; size: number }[];
  unpackedBytes: number;
}

export async function checkPluginDirectory(directory: string): Promise<CheckedPlugin> {
  const files: CheckedPlugin['files'] = [];
  let unpackedBytes = 0;
  async function walk(folder: string) {
    for (const name of (await readdir(join(directory, folder))).sort()) {
      const path = folder ? folder + '/' + name : name;
      if (!isSafePackagePath(path)) throw new Error('Unsafe or too long path: ' + path);
      const stat = await lstat(join(directory, path));
      if (stat.isDirectory()) await walk(path);
      else if (!stat.isFile()) throw new Error('Links and special files are not allowed: ' + path);
      else {
        unpackedBytes += stat.size;
        files.push({ path, size: stat.size });
        if (files.length > PACKAGE_LIMITS.files) throw new Error('More than ' + PACKAGE_LIMITS.files + ' files');
        if (unpackedBytes > PACKAGE_LIMITS.unpackedBytes) throw new Error('Unpacked size is over the limit');
      }
    }
  }
  await walk('');
  if (!files.some(file => file.path === 'manifest.json')) throw new Error('Missing manifest.json in ' + directory);
  const result = parseManifestText(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (!result.ok) throw new Error('Invalid manifest.json:\n  ' + result.errors.join('\n  '));
  if (!files.some(file => file.path === result.manifest.entry))
    throw new Error('Missing entry page: ' + result.manifest.entry);
  return { manifest: result.manifest, files, unpackedBytes };
}

/** A ustar header. Owner and time are fixed so that the same files give the same archive. */
function header(path: string, size: number): Buffer {
  let name = path;
  let prefix = '';
  for (let at = path.indexOf('/'); Buffer.byteLength(name) > 100 && at !== -1; at = path.indexOf('/', at + 1)) {
    prefix = path.slice(0, at);
    name = path.slice(at + 1);
  }
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('Path too long: ' + path);
  const block = Buffer.alloc(512);
  const octal = (value: number, at: number, width: number) =>
    block.write(value.toString(8).padStart(width - 1, '0') + '\0', at, 'ascii');
  block.write(name, 0);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  block.fill(' ', 148, 156);
  block.write('0', 156, 'ascii');
  block.write('ustar\x0000', 257, 'ascii');
  block.write(prefix, 345);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return block;
}

export interface PackResult extends CheckedPlugin {
  file: string;
  /** Fingerprint of the archive. */
  sha256: string;
}

export async function packPlugin(directory: string, { outDir = '.' } = {}): Promise<PackResult> {
  const out = resolve(outDir);
  const inside = relative(resolve(directory), out);
  if (inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside))
    throw new Error('Write the archive outside the packed folder (use --out)');
  const checked = await checkPluginDirectory(directory);
  const blocks: Buffer[] = [];
  for (const { path, size } of checked.files) {
    const content = await readFile(join(directory, path));
    if (content.length !== size) throw new Error('File changed while packing: ' + path);
    blocks.push(header(path, size), content, Buffer.alloc((512 - size % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const archive = gzipSync(Buffer.concat(blocks), { level: 9 });
  if (archive.length > PACKAGE_LIMITS.compressedBytes) throw new Error('Compressed size is over the limit');
  await mkdir(out, { recursive: true });
  const file = join(out, `${checked.manifest.id}-${checked.manifest.version}.tgz`);
  await writeFile(file, archive);
  return { ...checked, file, sha256: createHash('sha256').update(archive).digest('hex') };
}
