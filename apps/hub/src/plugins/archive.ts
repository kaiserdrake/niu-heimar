// Unpacks a release .tgz. The tar library only parses; every path is checked and written here.

import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { isSafePackagePath, PACKAGE_LIMITS } from '@9hub/plugin-sdk/v2';
import { Parser, type ReadEntry } from 'tar';
import { PluginError } from './errors.js';

const invalid = (message: string) => new PluginError(400, 'invalid_package', message);
const isGzip = (data: Buffer) => data[0] === 0x1f && data[1] === 0x8b;
const isZstd = (data: Buffer) => data.subarray(0, 4).equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]));

export async function extractArchive(data: Buffer, directory: string, limits = PACKAGE_LIMITS as {
  compressedBytes: number; unpackedBytes: number; files: number;
}): Promise<void> {
  if (data.length > limits.compressedBytes) throw new PluginError(400, 'too_large', 'The archive is over the size limit');
  if (!isGzip(data)) throw invalid('Not a .tgz file');
  let tar: Buffer;
  try {
    // Headers and padding cost at most about 2 KB a file on top of the content.
    tar = await promisify(gunzip)(data, { maxOutputLength: limits.unpackedBytes + limits.files * 2048 + 65536 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new PluginError(400, 'too_large', 'The unpacked size is over the limit');
    throw invalid('The archive is damaged');
  }
  // The parser would unpack a second layer by itself, outside the size limit above.
  if (isGzip(tar) || isZstd(tar)) throw invalid('Nested compression is not allowed');

  let files = 0;
  let entries = 0;
  let bytes = 0;
  let failure: Error | undefined;
  function read(entry: ReadEntry) {
    const chunks: Buffer[] = [];
    entry.on('data', (chunk: Buffer) => { if (!failure) chunks.push(chunk); });
    entry.on('end', () => {
      if (failure) return;
      try {
        // `tar -C dist .` names entries "./index.html".
        const name = entry.path.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
        const isDirectory = entry.type === 'Directory';
        if (++entries > limits.files * 2) throw invalid('Too many entries');
        if (isDirectory && (name === '' || name === '.')) return;
        if (!isDirectory && entry.type !== 'File' && entry.type !== 'OldFile')
          throw invalid('Links and special files are not allowed: ' + name);
        if (!isSafePackagePath(name)) throw invalid('Unsafe or too long path: ' + entry.path);
        const target = path.join(directory, name);
        if (isDirectory) return void fs.mkdirSync(target, { recursive: true });
        const content = Buffer.concat(chunks);
        if (++files > limits.files) throw invalid('More than ' + limits.files + ' files');
        if ((bytes += content.length) > limits.unpackedBytes)
          throw new PluginError(400, 'too_large', 'The unpacked size is over the limit');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // "wx": a repeated path is refused, not overwritten.
        fs.writeFileSync(target, content, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        failure = error instanceof PluginError ? error : invalid('The archive has conflicting paths');
      }
    });
  }

  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({ strict: true, brotli: false, zstd: false, onReadEntry: read });
    parser.on('ignoredEntry', (entry: ReadEntry) => {
      failure ??= invalid('Links and special files are not allowed: ' + entry.path);
    });
    parser.on('error', () => reject(invalid('The archive is damaged')));
    parser.on('end', () => resolve());
    parser.end(tar);
  });
  if (failure) throw failure;
}
