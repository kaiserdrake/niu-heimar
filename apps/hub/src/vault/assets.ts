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
  const ext = path.extname(file).slice(1).toLowerCase();
  return /^(png|jpe?g|gif|webp)$/.test(ext) ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext) : 'application/octet-stream';
}

// Check each ancestor before creating anything.
function directory(store: VaultFileStore, domain: DomainName, create = false, folders: string[] = []) {
  if (!isDomain(domain)) throw new VaultPathError('Invalid asset domain');
  let dir = fs.realpathSync.native(store.getVaultDir());
  for (const part of [domain, ...folders, 'Assets']) {
    if (!part || part.startsWith('.') || /[\\/]/.test(part)) throw new VaultPathError('Invalid folder');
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
  const bytes = checkedBytes(target);
  if (imageName(bytes) !== file) throw new VaultPathError('Asset hash mismatch');
  return bytes;
}

function checkedBytes(target: string) {
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || fs.realpathSync.native(target) !== target) {
    throw new VaultPathError('Unsafe asset file');
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new VaultPathError('Asset changed');
    return fs.readFileSync(fd);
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

// Ordinary phone files are mutable. Keep the legacy content-addressed sync
// protocol separate from name-based viewer lookups.
const attachment = /^[^.\/\\\x00-\x1f][^\/\\\x00-\x1f]*\.(?:png|jpe?g|gif|webp|heic|heif|pdf|mp4|mov|mp3|m4a|wav)$/i;

function locations(store: VaultFileStore, domain: DomainName, file?: string) {
  if (!isDomain(domain) || (file !== undefined && !attachment.test(file))) throw new VaultPathError('Invalid attachment');
  const root = fs.realpathSync.native(store.getVaultDir());
  const matches = new Map<string, string[]>();
  function add(name: string, target: string) {
    if (file === undefined ? attachment.test(name) : name === file) {
      const list = matches.get(name) ?? [];
      list.push(target);
      matches.set(name, list);
    }
  }
  function scan(dir: string) {
    if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) {
      throw new VaultPathError('Unsafe attachment folder');
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(target);
      else if (entry.name === 'Assets' && entry.isSymbolicLink()) throw new VaultPathError('Unsafe Assets');
      else add(entry.name, target);
    }
  }
  scan(path.join(root, domain));
  // The spike's unassigned phone drop belongs only to the personal vault.
  if (domain === 'PERSONAL') {
    for (const name of fs.readdirSync(root)) add(name, path.join(root, name));
  }
  return matches;
}

// The first preferred folder holding the file, without scanning the domain. Folders the scan would
// skip or reject (hidden, symlinked) do not count here either, so those fall through to the scan.
function probe(root: string, domain: DomainName, file: string, preferred: string[]) {
  if (!isDomain(domain) || !attachment.test(file)) throw new VaultPathError('Invalid attachment');
  for (const relDir of preferred) {
    const parts = [domain, ...relDir.split('/')];
    if (parts.some(part => !part || part.startsWith('.') || part.includes('\0'))) continue;
    const dir = path.join(root, ...parts);
    try {
      if (fs.realpathSync.native(dir) !== dir) continue;
      const target = path.join(dir, file);
      if (!fs.lstatSync(target).isDirectory()) return target;
    } catch {
      // Not there.
    }
  }
}

export function readAttachment(store: VaultFileStore, domain: DomainName, file: string, folder = '', source = '') {
  const root = fs.realpathSync.native(store.getVaultDir());
  const relative = (p: string) => path.relative(root, p).split(path.sep).join('/');
  const local = folder.replace(/^Archive\//, '');
  // A note filed under its project still finds what it linked while it sat in Notes.
  const inbox = /^Wiki\/Projects\/[^/]+\/notes(?:\/|$)/i.test(local) ? ['Notes/Assets'] : [];
  const preferred = [folder, local].flatMap(dir => [dir + '/Assets', dir]).concat(inbox, 'Assets');
  // An explicit source can name any folder, so only the scan can tell whether it is unique.
  // A full path from the domain root is the exception, and it is checked directly.
  const sourceDir = source.startsWith(domain + '/') && source.endsWith('/' + file)
    ? [source.slice(domain.length + 1, -file.length - 1)] : [];
  let target = probe(root, domain, file, source ? sourceDir : preferred);
  if (!target) {
    const matches = locations(store, domain, file).get(file) ?? [];
    const explicit = source && matches.filter(p => relative(p) === source || relative(p).endsWith('/' + source));
    target = (explicit && explicit.length === 1 && explicit[0]) ||
      preferred.map(dir => matches.find(p => relative(p) === domain + '/' + dir + '/' + file)).find(Boolean) ||
      (matches.length === 1 ? matches[0] : undefined);
    if (!target) throw new VaultError(matches.length ? 409 : 404, 'Missing or ambiguous attachment');
  }
  const bytes = checkedBytes(target);
  if (/\.(png|jpe?g|gif|webp)$/i.test(file)) {
    if (extension(bytes) !== path.extname(file).slice(1).toLowerCase().replace(/^jpeg$/, 'jpg')) {
      throw new VaultPathError('Incorrect image type');
    }
    if (assetFile.test(file) && imageName(bytes) !== file) throw new VaultPathError('Asset hash mismatch');
  }
  return bytes;
}

export function uploadAttachment(store: VaultFileStore, domain: DomainName, relPath: string, name: string, bytes: Buffer) {
  if (bytes.length > limit) throw new VaultError(413, 'Image exceeds 5 MB');
  const ext = extension(bytes);
  const parts = relPath.split('/').slice(1, -1);
  const dir = directory(store, domain, true, parts);
  const base = name.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '')
    .replace(/[\[\]#|^:*?"<>\x00-\x1f]/g, ' ').replace(/^\.+/, '').trim().slice(0, 60) || 'image';
  const stem = /^[a-f0-9]{16}$/i.test(base) ? 'Photo ' + base : base;
  const taken = locations(store, domain);
  for (let i = 1; ; i++) {
    const file = stem + (i === 1 ? '' : ' ' + i) + '.' + ext;
    const existing = taken.get(file) ?? [];
    if (existing.length) {
      if (existing.length === 1 && path.dirname(existing[0]) === dir && checkedBytes(existing[0]).equals(bytes)) return file;
      continue;
    }
    fs.writeFileSync(path.join(dir, file), bytes, { flag: 'wx', mode: 0o600 });
    return file;
  }
}
