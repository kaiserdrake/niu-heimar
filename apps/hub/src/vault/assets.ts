import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DomainName } from '../types.js';
import { isDomain, VaultPathError, type VaultFileStore } from '../vaultfs.js';
import { VaultError } from './service.js';

export const assetFile = /^[a-f0-9]{16}\.(png|jpg|gif|webp)$/;
const limit = 5 * 1024 * 1024;

export function decodeImage(data: unknown): Buffer {
  if (typeof data !== 'string') throw new VaultError(400, 'Expected base64 image data');
  if (data.length > Math.ceil(limit / 3) * 4) throw new VaultError(413, 'Image exceeds 5 MB');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data) throw new VaultError(400, 'Invalid base64');
  return bytes;
}

function extension(bytes: Buffer) {
  const header = bytes.subarray(0, 12).toString('hex');
  if (header.startsWith('89504e470d0a1a0a')) return 'png';
  if (header.startsWith('ffd8ff')) return 'jpg';
  if (/^47494638(37|39)61/.test(header)) return 'gif';
  if (/^52494646.{8}57454250/.test(header)) return 'webp';
  throw new VaultError(415, 'Expected PNG, JPEG, GIF or WebP');
}

export function imageName(bytes: Buffer): string {
  if (bytes.length > limit) throw new VaultError(413, 'Image exceeds 5 MB');
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '.' + extension(bytes);
}

export function imageType(file: string) {
  return file.endsWith('.jpg') ? 'image/jpeg' : 'image/' + path.extname(file).slice(1);
}

// Check both ancestors before creating anything, including on a Couch pull.
function directory(store: VaultFileStore, domain: DomainName, create = false) {
  if (!isDomain(domain)) throw new VaultPathError('Invalid asset domain');
  let dir = fs.realpathSync.native(store.getVaultDir());
  for (const part of [domain, 'Assets']) {
    dir = path.join(dir, part);
    if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir);
    if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) {
      throw new VaultPathError('Unsafe asset directory');
    }
  }
  return dir;
}

export function listAssets(store: VaultFileStore, domain: DomainName): string[] {
  try {
    return fs.readdirSync(directory(store, domain)).filter((name) => assetFile.test(name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export function readAsset(store: VaultFileStore, domain: DomainName, file: string): Buffer {
  if (!assetFile.test(file)) throw new VaultPathError('Invalid asset name');
  const target = path.join(directory(store, domain), file);
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || fs.realpathSync.native(target) !== target) {
    throw new VaultPathError('Unsafe asset file');
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new VaultPathError('Asset changed');
    const bytes = fs.readFileSync(fd);
    if (imageName(bytes) !== file) throw new VaultPathError('Asset hash mismatch');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

export function writeAsset(store: VaultFileStore, domain: DomainName, bytes: Buffer, expected?: string) {
  const file = imageName(bytes);
  if (expected !== undefined && expected !== file) throw new VaultPathError('Asset hash mismatch');
  const target = path.join(directory(store, domain, true), file);
  try {
    fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    if (!readAsset(store, domain, file).equals(bytes)) throw new VaultPathError('Asset collision');
  }
  return file;
}

export function assetMarkdown(relPath: string, file: string, name: string) {
  const alt = name.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').replace(/[\[\]\x00-\x1f|]/g, ' ').trim().slice(0, 150);
  const prefix = '../'.repeat(relPath.split('/').length - 2);
  return `![${alt || 'image'}](${prefix}Assets/${file})`;
}
