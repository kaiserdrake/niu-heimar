/** One-time move of `<vault>/<Folder>/x.md` into `<vault>/<DOMAIN>/<Folder>/x.md`. */
import fs from 'node:fs';
import path from 'node:path';
import { isDomain, looseDomain, type VaultFileStore } from '../vaultfs.js';
import type { DomainName } from '../types.js';
import { parseNote } from './frontmatter.js';

export const MIGRATION_MARKER = '.migrated-v2';

export function needsMigration(store: VaultFileStore): boolean {
  return !fs.existsSync(path.join(store.getVaultDir(), MIGRATION_MARKER));
}

/**
 * `dbDomain` is the domain the hub already has for a note. WORK wins whenever either side says so,
 * so a note with missing or stale frontmatter can never land in a synced domain.
 */
export function migrateVaultLayout(
  store: VaultFileStore,
  dbDomain: (id: string) => string | undefined,
  log: (message: string) => void
): void {
  if (!needsMigration(store)) return;
  const root = store.getVaultDir();
  const walked = store.walk();
  const plan: Array<{ from: string; to: string }> = [];

  for (const rel of walked.files) {
    const parts = rel.split('/');
    if (parts.length > 1 && isDomain(parts[0])) continue;
    const file = store.read(rel);
    if (!file) continue;
    const { meta } = parseNote(file.raw);
    const id = typeof meta.id === 'string' ? meta.id : rel.slice(0, -3);
    const known = looseDomain(dbDomain(id));
    // A top folder such as `work/` names its domain too.
    const folderDomain = parts.length > 1 && isDomain(parts[0].toUpperCase()) ? parts[0].toUpperCase() : undefined;
    // Read the line itself too, so a header the parser rejects cannot hide a `domain: WORK`.
    const line = file.raw.startsWith('---')
      ? /^domain:[ \t]*["']?([^"'\r\n#]*)/im.exec(file.raw.slice(0, 4000))?.[1]
      : undefined;
    const declared = [looseDomain(folderDomain), looseDomain(meta.domain), looseDomain(line), known];
    const work = declared.includes('WORK');
    // An unrecognised domain stays unsorted: guessing PERSONAL could sync it.
    if (!work && declared.includes(null)) {
      log(`vault migration: ${rel} has an unrecognised domain, left unsorted`);
      continue;
    }
    const domain: DomainName = work ? 'WORK' : (declared.find(isDomain) ?? 'PERSONAL');
    const rest = folderDomain ? parts.slice(1) : parts;
    plan.push({ from: rel, to: [domain, ...rest].join('/') });
  }

  for (const step of plan) log(`vault migration (plan): ${step.from} -> ${step.to}`);
  for (const step of plan) {
    const from = path.join(root, step.from);
    const to = path.join(root, step.to);
    if (fs.existsSync(to)) {
      log(`vault migration: ${step.to} already exists, left ${step.from} unsorted`);
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    for (let dir = path.dirname(from); dir !== root; dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(dir);
      } catch {
        break;
      }
    }
  }
}

/** Written only after the initial import, so an interrupted one is repeated as an import. */
export function markMigrated(store: VaultFileStore): void {
  fs.writeFileSync(path.join(store.getVaultDir(), MIGRATION_MARKER), `${new Date().toISOString()}\n`);
}
