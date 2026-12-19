import type { HubDatabase } from '../db.js';
import type { DomainName, VaultNoteRecord } from '../types.js';
import { domainOfPath, MAX_NOTE_BYTES, sha256 } from '../vaultfs.js';
import { parseNote, patchFields } from './frontmatter.js';
import type { VaultService } from './service.js';
import type { GitStalenessCache } from './staleness.js';

export type DriftAuditItem = {
  noteId: string;
  title: string;
  reason: 'missing_paths' | 'commit_drift';
  missingPaths?: string[];
  commitsBehind?: number | null;
};

export type DriftAuditResult = {
  domain: DomainName;
  projectId: string;
  checked: number;
  flagged: DriftAuditItem[];
};

type Candidate = Pick<VaultNoteRecord, 'id' | 'title' | 'rel_path' | 'disk_sha' | 'source_commit' | 'paths_json'>;

function trackedPaths(json?: string): string[] {
  if (!json) return [];
  try {
    const paths: unknown = JSON.parse(json);
    return Array.isArray(paths) ? paths.filter(p => typeof p === 'string' && p.trim()) : [];
  } catch {
    return [];
  }
}

export async function auditProjectDrift(opts: {
  db: HubDatabase;
  vault: VaultService;
  staleness: GitStalenessCache;
  domain: DomainName;
  projectId: string;
  commitThreshold?: number;
}): Promise<DriftAuditResult> {
  const { db, vault, staleness, domain, projectId, commitThreshold = 20 } = opts;
  const active = `domain = ? AND project_id = ? AND deleted_at IS NULL
    AND memory_status = 'active' AND memory_type IS NOT NULL`;
  const notes = db.db.prepare(`
    SELECT id, title, rel_path, disk_sha, source_commit, paths_json FROM vault_notes
    WHERE ${active} AND paths_json IS NOT NULL AND paths_json <> '[]'
    ORDER BY id
  `).all(domain, projectId) as Candidate[];
  const mark = db.db.prepare(`
    UPDATE vault_notes SET memory_status = 'needs_review', disk_sha = ?
    WHERE ${active} AND id = ? AND rel_path = ? AND disk_sha = ?
      AND conflict = 0 AND conflict_copy = 0 AND delete_pending IS NULL
  `);
  const flagged: DriftAuditItem[] = [];
  let checked = 0;
  try {
    for (const note of notes) {
      const paths = trackedPaths(note.paths_json);
      if (!paths.length) continue;
      checked++;
      const res = await staleness.checkNote(projectId, note.source_commit, paths);
      const missing = res.missingPaths?.length;
      if (!missing && !(res.stale === true && res.commitsBehind !== null && res.commitsBehind >= commitThreshold)) {
        continue;
      }

      // Patch only the status for both manual and wiki notes. saveWiki would
      // rewrite managed fields and rebuild the project index on every save.
      const rel = note.rel_path;
      if (!rel || domainOfPath(rel) !== domain) continue;
      const file = vault.store.read(rel);
      if (!file || file.sha !== note.disk_sha) continue;
      const parsed = parseNote(file.raw);
      if (parsed.error || (parsed.meta.memory_status != null && parsed.meta.memory_status !== 'active')) continue;
      const raw = patchFields(file.raw, { memory_status: 'needs_review' }, parsed);
      if (Buffer.byteLength(raw) > MAX_NOTE_BYTES) continue;
      const sha = sha256(raw);
      if (!vault.store.write(rel, raw, file.sha)) continue;

      // Git ran asynchronously. Recheck ownership and the indexed snapshot,
      // undoing our patch only if nobody has edited it since the atomic write.
      let updated = false;
      try {
        updated = mark.run(sha, domain, projectId, note.id, rel, file.sha).changes === 1;
      } finally {
        if (!updated) vault.store.write(rel, file.raw, sha);
      }
      if (updated) flagged.push({
        noteId: note.id,
        title: note.title,
        reason: missing ? 'missing_paths' : 'commit_drift',
        ...(missing ? { missingPaths: res.missingPaths } : {}),
        commitsBehind: res.commitsBehind,
      });
    }
  } finally {
    if (flagged.length) vault.rebuildProjectMemoryIndex(domain, projectId);
  }
  return { domain, projectId, checked, flagged };
}
