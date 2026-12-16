import type { DatabaseSync } from 'node:sqlite';
import type { VaultNoteRecord } from '../types.js';
import { domainOfPath, folderOfPath, looseDomain, sha256, type VaultFileStore } from '../vaultfs.js';
import { aliasesOf, parseNote, patchFields } from './frontmatter.js';
import { isProposalFolder } from './wikiLayout.js';

/** Read-only, including on pre-log databases. No service.init(), layout migration or sync. */
export function migrationPreview(db: DatabaseSync, store: VaultFileStore) {
  const { files, truncated } = store.walk();
  if (truncated) throw Error('Incomplete vault scan');
  const rows = db.prepare('SELECT * FROM vault_notes WHERE deleted_at IS NULL').all() as unknown as VaultNoteRecord[];
  const existing = new Map(rows.map(n => [n.id, n]));
  const paths = new Map(rows.map(n => [n.rel_path, n]));
  const logged = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vault_decisions'").get()
    ? db.prepare('SELECT 1 FROM vault_decisions WHERE note_id=?') : undefined;
  const seen = new Set<string>();
  const issues: string[] = [];
  const manifest = files.map(path => {
    const file = store.read(path);
    if (!file) throw Error('Unreadable note: ' + path);
    const parsed = parseNote(file.raw);
    const { meta, body } = parsed;
    const id = String(meta.id || paths.get(path)?.id || path.slice(0, -3));
    const row = existing.get(id);
    const domain = domainOfPath(path);
    const bodyHash = sha256(body);
    const mismatch = row && (row.markdown !== body || row.rel_path !== path ||
      (meta.title !== undefined && row.title !== meta.title));
    if (parsed.error || seen.has(id) || mismatch || (row ? row.domain !== domain :
        looseDomain(meta.domain) === 'WORK' && domain !== 'WORK')) {
      issues.push(path + ': ' + (parsed.error ?? 'duplicate id or index mismatch'));
    }
    seen.add(id);
    const title = row?.title ?? String(meta.title || path.split('/').pop()!.slice(0, -3));
    const proposal = row ? Boolean(row.is_proposal)
      : typeof meta.is_proposal === 'boolean' ? meta.is_proposal : isProposalFolder(folderOfPath(path));
    const status = row?.status ?? (proposal || meta.status === 'approved' ? 'review' : meta.status ?? 'evergreen');
    const version = row?.version ?? meta.version ?? 1;
    const fields = {
      ...Object.fromEntries(Object.keys(meta).filter(k => meta[k] === null).map(k => [k, undefined])),
      id, folder: undefined, autosave_stamp: undefined, aliases: aliasesOf(meta.aliases, title),
      is_proposal: proposal, status, version,
    };
    const changes = Object.entries(fields).filter(([key, value]) =>
      JSON.stringify(meta[key]) !== JSON.stringify(value)).map(([key]) => key);
    const preview = patchFields(file.raw, fields, parsed);
    if (parseNote(preview).tail !== parsed.tail) issues.push(path + ': body would change');
    const decision = row?.is_proposal && !mismatch && !parsed.error && !logged?.get(id)
      ? { source: 'migration', decision: status, bodyHash } : undefined;
    return { path, id, domain, version, status, bodyHash, changes, decision };
  });
  for (const row of rows) if (!seen.has(row.id)) issues.push('Missing file for ' + row.id);
  return { dryRun: true, manifest, issues };
}
