import { redactSecrets } from '../guard.js';
import type { DomainName } from '../types.js';
import { isArchivedPath } from '../vaultfs.js';
import { compileMemoryIndex, type MemoryIndexInput } from './memoryIndex.js';
import { estimateTokens } from './memoryIndexer.js';
import type { VaultRetrievalService } from './retrieval.js';
import type { VaultService } from './service.js';
import { wikiPageId } from './wikiLayout.js';

export function extractPathsFromTask(task: string): string[] {
  const paths = new Set<string>();
  const pattern = /(?:^|[\s("'\x60\[=])(?:\.\/)?((?:\.?[\w@-][\w.@-]*\/)+[\w.-]+\.[a-z][a-z0-9]{0,9})(?=$|[\s,;:!?)"'\x60\]]|\.(?=\s|$))/gi;
  for (const match of task.matchAll(pattern)) {
    paths.add(match[1]);
    if (paths.size === 20) break;
  }
  return [...paths];
}

const fullRoles = new Set(['orchestrator', 'system-design', 'planner', 'reviewer', 'researcher', 'architect']);

export function isFullMemoryRole(role?: string): boolean {
  return !role || fullRoles.has(role);
}

interface MemoryBriefOptions {
  vault: VaultService;
  retrieval: VaultRetrievalService;
  domain: DomainName;
  projectId?: string | null;
  projectName?: string;
  sessionId: string;
  role?: string;
  activePaths?: string[];
  hubUrl?: string;
}

const header = [
  '<niu-vault-memory>',
  'Codebase wins on conflict. Vault memory records architectural intent, invariants, and gotchas. Source files are authoritative for current behavior.',
  'For [stale: verify in code] entries, read the current source file before acting.',
  'Use progressive disclosure: vault_search → vault_read(id, heading). Never dump full notes blindly.',
].join('\n');

async function projectIndex(opts: MemoryBriefOptions, projectId: string): Promise<string> {
  const { vault, retrieval, domain } = opts;
  const current = (id: string) => {
    const row = vault.row(id);
    return row?.domain === domain && row.project_id === projectId && !row.deleted_at && !isArchivedPath(row.rel_path)
      ? row : undefined;
  };
  // The scoped staleness map lists active memory IDs without writing a wiki page on boot.
  const active = await retrieval.projectStaleness(domain, projectId);
  const notes: MemoryIndexInput[] = [];
  for (const id of Object.keys(active)) {
    const row = current(id);
    if (row?.memory_type && row.memory_status === 'active') notes.push({ ...row, memory_type: row.memory_type });
  }

  const index = current(wikiPageId(projectId, '_index')) ?? current(wikiPageId(projectId, '_index', domain));
  if (index) {
    // A deleted or archived note can outlive its source in the generated index.
    const ids = [...index.markdown.matchAll(/^- \[\[([^|\]]+)/gm)].map(match => match[1]);
    // The index is only rebuilt by wiki jobs, so an invariant saved since then is not in it yet.
    const listed = new Set(ids);
    if (!notes.some(note => note.memory_type === 'invariant' && !listed.has(note.id))) {
      if (ids.length && ids.every(id => current(id)?.memory_status === 'active')) return index.markdown;
      if (!ids.length && !index.markdown.includes('more active notes')) return index.markdown;
    }
  }

  return compileMemoryIndex(opts.projectName || projectId, notes).markdown;
}

function clean(value: string): string {
  return redactSecrets(value).replace(/[\r\n]+/g, ' ').replace(/</g, '&lt;').trim();
}

export async function buildMemoryBootBrief(opts: MemoryBriefOptions): Promise<{
  text: string; tokenEst: number; gotchaIds: string[];
}> {
  const { domain, projectId, activePaths, retrieval, sessionId } = opts;
  const empty = { text: '', tokenEst: 0, gotchaIds: [] };
  if (!projectId) return empty; // Unscoped search would include unrelated projects.
  const hits = activePaths?.length ? (await retrieval.search({
    domain, projectId, active_paths: activePaths, types: ['gotcha'], limit: 5,
  })).hits : [];
  const gotchaIds: string[] = [];
  let gotchas = '';
  for (const hit of hits) {
    const prefix = (gotchas || '## Path gotchas') + '\n- [[' + clean(hit.id) + ']] '
      + (hit.stale === true ? '[stale: verify in code] ' : '');
    const summary = clean(hit.summary || hit.title);
    if (estimateTokens(prefix + summary) <= 180) {
      gotchas = prefix + summary;
    } else {
      let clipped = '';
      for (const char of summary) {
        if (estimateTokens(prefix + clipped + char + '…') > 180) break;
        clipped += char;
      }
      if (!clipped) break;
      gotchas = prefix + clipped + '…';
    }
    gotchaIds.push(hit.id);
  }

  const markdown = await projectIndex(opts, projectId);
  const full = isFullMemoryRole(opts.role);
  const entries: string[] = [];
  let section = '';
  let printed = '';
  let omitted = 0;
  let hasMemory = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('## ')) section = line.trim();
    const overflow = /^- \*\(\+(\d+) more active notes/.exec(line);
    if (overflow || (section && line.startsWith('- '))) hasMemory = true;
    if (overflow && full) omitted += Number(overflow[1]);
    if (!section || overflow || !line.startsWith('- ')) continue;
    const id = /^- \[\[([^|\]]+)/.exec(line)?.[1];
    if (id && gotchaIds.includes(id)) continue;
    // Only invariants apply to every task. The rest reach an agent through path gotchas or vault_search.
    if (section !== '## Invariants') {
      if (full) omitted++;
      continue;
    }
    entries.push((section === printed ? '' : clean(section) + '\n') + clean(line));
    printed = section;
  }
  if (!hasMemory && !gotchas) return empty;

  const host = process.env.HUB_HOST || '127.0.0.1';
  const url = opts.hubUrl ?? `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${process.env.HUB_PORT || 8765}`;
  const body = JSON.stringify({ sessionId, query: 'term' }).replaceAll("'", '\\u0027');
  const footer = [
    'MCP: vault_search, vault_read, vault_links, vault_remember. HTTP: /read (id, heading), /links (id) use the same sessionId.',
    `curl -sS -X POST ${url}/api/vault/memory/search -H 'Content-Type: application/json' -d '${body}'`,
    '</niu-vault-memory>',
  ].join('\n');
  // Keep each heading with its first bullet and reserve the entire footer.
  while (true) {
    const more = omitted ? `(+${omitted} more; use vault_search)` : '';
    const text = [header, gotchas, ...entries, more, footer].filter(Boolean).join('\n');
    const tokenEst = estimateTokens(text);
    if (tokenEst <= 500) return { text, tokenEst, gotchaIds };
    if (!entries.pop()) return empty;
    omitted++;
  }
}
