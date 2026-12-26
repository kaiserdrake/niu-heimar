import picomatch from 'picomatch';
import type { HubDatabase } from '../db.js';
import { redactSecrets } from '../guard.js';
import type { DomainName, MemoryStatus, MemoryType, VaultNoteRecord } from '../types.js';
import { isArchivedPath } from '../vaultfs.js';
import { estimateTokens, type ParsedSection } from './memoryIndexer.js';
import { extractNoteLinks } from './noteLinks.js';
import { VaultError, type VaultService } from './service.js';
import type { GitStalenessCache, StalenessResult } from './staleness.js';

export interface MemorySearchInput {
  domain: DomainName;
  projectId?: string | null;
  scope?: 'project' | 'domain';
  query?: string;
  active_paths?: string[];
  types?: MemoryType[];
  limit?: number;
}

export interface MemorySearchHit {
  id: string;
  memory_type: MemoryType;
  memory_status: MemoryStatus;
  title: string;
  summary: string;
  paths: string[];
  headings: string[];
  matched_by: Array<'path' | 'bm25' | 'vec'>;
  score: number;
  stale: boolean | 'unknown';
  commits_behind: number | null;
}

export interface MemorySearchResponse {
  hits: MemorySearchHit[];
  fallback_used: boolean;
  elapsed_ms: number;
}

export interface MemoryReadInput {
  domain: DomainName;
  id: string;
  heading?: string;
}

export interface MemoryReadSectionSummary {
  heading: string;
  heading_path: string;
  level: 2 | 3;
  token_est: number;
}

interface MemoryReadBase {
  id: string;
  title: string;
  memory_type: MemoryType | null;
  memory_status: MemoryStatus | null;
  summary: string;
  paths: string[];
  source_commit: string | null;
  stale: boolean | 'unknown';
  commits_behind: number | null;
  total_tokens: number;
}

export type MemoryReadResponse =
  | (MemoryReadBase & {
      mode: 'full';
      content: string;
    })
  | (MemoryReadBase & {
      mode: 'toc';
      sections: MemoryReadSectionSummary[];
    })
  | (MemoryReadBase & {
      mode: 'section';
      heading: string;
      heading_path: string;
      truncated: boolean;
      content: string;
    })
  | (MemoryReadBase & {
      mode: 'ambiguous';
      matches: MemoryReadSectionSummary[];
    });

export interface MemoryLinksInput {
  domain: DomainName;
  id: string;
}

export interface MemoryLinkHit {
  id: string;
  memory_type: MemoryType | null;
  memory_status: MemoryStatus | null;
  title: string;
  summary: string;
  paths: string[];
  headings: string[];
  direction: 'outgoing' | 'incoming';
  stale: boolean | 'unknown';
  commits_behind: number | null;
}

export interface MemoryLinksResponse {
  id: string;
  neighbors: MemoryLinkHit[];
}

export type SemanticFallbackFn = (params: {
  domain: DomainName;
  projectId?: string | null;
  query: string;
  types?: MemoryType[];
  limit: number;
}) => Promise<Array<{ id: string; score: number }>>;

export interface VaultRetrievalServiceOptions {
  db: HubDatabase;
  vault: VaultService;
  staleness: GitStalenessCache;
  semanticFallback?: SemanticFallbackFn;
}

interface CachedPathNote {
  id: string;
  memory_type: MemoryType;
  paths: Array<{ raw: string; normalized: string; isGlob: boolean; match?: (p: string) => boolean }>;
}

const FTS_SYNTAX_RE = /["()^*:]/g;
const FTS_QUOTE_NEEDED_RE = /[_\-./]/;
const FTS_KEYWORDS = new Set(['AND', 'OR', 'NOT', 'NEAR']);
const GLOB_WILDCARD_RE = /[*?[\]{}()!+@]/;
const MAX_READ_TOKENS = 800;
const MAX_READ_BYTES = MAX_READ_TOKENS * 4;
const TRUNCATION_NOTICE = '\n[truncated at 800-token limit; request a specific H3 subheading]';
const STALE_BANNER = '[stale: verify in code]\n\n';
const MAX_LINK_NEIGHBORS = 15;

export function buildFtsQuery(raw: string): {
  andQuery: string;
  orQuery: string | null;
  tokenCount: number;
} {
  const tokens: string[] = [];
  for (const part of raw.trim().split(/\s+/)) {
    const cleaned = part.replace(FTS_SYNTAX_RE, '').trim();
    if (!cleaned) continue;
    const needsQuote = FTS_QUOTE_NEEDED_RE.test(cleaned) || FTS_KEYWORDS.has(cleaned.toUpperCase());
    tokens.push(needsQuote ? `"${cleaned}"` : cleaned);
  }
  return {
    andQuery: tokens.join(' '),
    orQuery: tokens.length >= 2 ? tokens.join(' OR ') : null,
    tokenCount: tokens.length,
  };
}

function parsePathsJson(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

function normalizeRepoPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
}

function isExcludedLinkTarget(note: VaultNoteRecord): boolean {
  if (note.deleted_at != null) return true;
  const rel = note.rel_path?.replace(/\\/g, '/') ?? '';
  if (rel && isArchivedPath(rel)) return true;
  if (rel && /(?:^|\/)(?:_index|log)\.md$/i.test(rel)) return true;
  if (/(?:^|\/)(?:_index|log)$/i.test(note.id)) return true;
  return false;
}

function truncateToByteLimit(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  const noticeBytes = Buffer.byteLength(TRUNCATION_NOTICE, 'utf8');
  const budget = Math.max(0, maxBytes - noticeBytes);
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let used = 0;

  for (const line of lines) {
    const sepBytes = kept.length > 0 ? 1 : 0;
    const lineBytes = Buffer.byteLength(line, 'utf8');
    if (used + sepBytes + lineBytes > budget) break;
    kept.push(line);
    used += sepBytes + lineBytes;
  }

  if (kept.length > 0) {
    return { text: kept.join('\n') + TRUNCATION_NOTICE, truncated: true };
  }

  // Fallback for a single line longer than the budget: trim at UTF-8 codepoint boundary.
  let slice = text;
  while (slice.length > 0 && Buffer.byteLength(slice, 'utf8') > budget) {
    slice = slice.slice(0, -1);
  }
  return { text: slice + TRUNCATION_NOTICE, truncated: true };
}

export class VaultRetrievalService {
  private readonly db: HubDatabase;
  private readonly vault: VaultService;
  private readonly staleness: GitStalenessCache;
  private semanticFallback?: SemanticFallbackFn;
  private readonly pathCache = new Map<string, CachedPathNote[]>();
  private readonly unsubscribeVault: () => void;

  constructor(options: VaultRetrievalServiceOptions) {
    this.db = options.db;
    this.vault = options.vault;
    this.staleness = options.staleness;
    this.semanticFallback = options.semanticFallback;
    this.unsubscribeVault = this.vault.subscribe(() => {
      this.pathCache.clear();
    });
  }

  public setSemanticFallback(fn: SemanticFallbackFn | undefined): void {
    this.semanticFallback = fn;
  }

  public dispose(): void {
    this.unsubscribeVault();
    this.pathCache.clear();
  }

  public async search(input: MemorySearchInput): Promise<MemorySearchResponse> {
    const t0 = performance.now();
    const scope = input.scope ?? 'project';
    const scopedProjectId = scope === 'project' ? (input.projectId ?? null) : null;
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 5), 1), 15);
    const types = input.types?.length ? input.types : undefined;
    const typeSet = types ? new Set<MemoryType>(types) : undefined;

    // Stage 1: Path glob match via picomatch
    const pathScores = new Map<string, number>();
    const activePaths = (input.active_paths ?? []).map(normalizeRepoPath).filter(Boolean);
    if (activePaths.length > 0) {
      const candidates = this.getCachedPathNotes(input.domain, scopedProjectId);
      for (const note of candidates) {
        if (typeSet && !typeSet.has(note.memory_type)) continue;
        let best = 0;
        for (const activePath of activePaths) {
          for (const pat of note.paths) {
            let score = 0;
            if (!pat.isGlob) {
              if (activePath === pat.normalized) score = 1.0;
            } else if (pat.match?.(activePath)) {
              score = 0.7;
            }
            if (score > 0 && note.memory_type === 'gotcha') {
              score = Math.min(1.0, score + 0.2);
            }
            if (score > best) best = score;
          }
        }
        if (best > 0) pathScores.set(note.id, best);
      }
    }

    // Stage 2: Weighted FTS5 BM25
    const bm25Scores = new Map<string, number>();
    const rawQuery = input.query?.trim() ?? '';
    let tokenCount = 0;
    let topBm25 = 0;

    if (rawQuery.length > 0) {
      const fts = buildFtsQuery(rawQuery);
      tokenCount = fts.tokenCount;
      if (fts.tokenCount > 0) {
        let rows = this.queryFts(fts.andQuery, input.domain, scopedProjectId, types);
        if (rows.length === 0 && fts.tokenCount >= 3 && fts.orQuery) {
          rows = this.queryFts(fts.orQuery, input.domain, scopedProjectId, types);
        }
        for (const row of rows) {
          const norm = 1 / (1 + Math.exp(row.raw_bm25 + 2));
          bm25Scores.set(row.id, norm);
          if (norm > topBm25) topBm25 = norm;
        }
      }
    }

    // Stage 3: Optional embedding fallback gate
    let fallbackUsed = false;
    const vecScores = new Map<string, number>();
    if (
      this.semanticFallback &&
      rawQuery.length > 0 &&
      pathScores.size === 0 &&
      topBm25 < 0.55 &&
      tokenCount >= 3
    ) {
      try {
        const semHits = await this.semanticFallback({
          domain: input.domain,
          projectId: scopedProjectId,
          query: rawQuery,
          types,
          limit: 20,
        });
        for (const hit of semHits) {
          if (hit.score >= 0.72) {
            vecScores.set(hit.id, hit.score);
          }
        }
        fallbackUsed = vecScores.size > 0;
      } catch {
        // Fail-open to Stages 1-2 on embedding provider errors/timeouts.
      }
    }

    // Stage 4: Score fusion, staleness check & Tier 1 shaping
    const candidateIds = new Set<string>([
      ...pathScores.keys(),
      ...bm25Scores.keys(),
      ...vecScores.keys(),
    ]);

    const scored: Array<{ id: string; score: number; matchedBy: Array<'path' | 'bm25' | 'vec'> }> = [];
    for (const id of candidateIds) {
      const p = pathScores.get(id) ?? 0;
      const b = bm25Scores.get(id) ?? 0;
      const v = vecScores.get(id) ?? 0;
      const score = fallbackUsed
        ? 0.25 * p + 0.20 * b + 0.55 * v
        : 0.50 * p + 0.35 * b + 0.15 * v;
      const matchedBy: Array<'path' | 'bm25' | 'vec'> = [];
      if (p > 0) matchedBy.push('path');
      if (b > 0) matchedBy.push('bm25');
      if (v > 0) matchedBy.push('vec');
      scored.push({ id, score, matchedBy });
    }

    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id.localeCompare(b.id)));
    const top = scored.slice(0, limit);

    const hits: MemorySearchHit[] = [];
    const resolved = top
      .map((entry) => ({ entry, note: this.vault.row(entry.id) }))
      .filter(
        (item): item is { entry: (typeof top)[number]; note: VaultNoteRecord } =>
          item.note != null &&
          item.note.deleted_at == null &&
          item.note.domain === input.domain &&
          item.note.memory_type != null &&
          item.note.memory_status === 'active' &&
          (!typeSet || typeSet.has(item.note.memory_type)),
      );

    const stalenessResults = await Promise.all(
      resolved.map(({ note }) =>
        this.staleness.checkNote(note.project_id, note.source_commit, parsePathsJson(note.paths_json)),
      ),
    );

    for (let i = 0; i < resolved.length; i++) {
      const { entry, note } = resolved[i];
      const staleInfo = stalenessResults[i];
      const paths = parsePathsJson(note.paths_json);
      const headings = this.db
        .listNoteSections(note.id)
        .filter((s) => s.level === 2)
        .map((s) => s.heading);

      hits.push({
        id: note.id,
        memory_type: note.memory_type!,
        memory_status: note.memory_status ?? 'active',
        title: note.title,
        summary: redactSecrets(note.summary ?? ''),
        paths,
        headings,
        matched_by: entry.matchedBy,
        score: Number(entry.score.toFixed(4)),
        stale: staleInfo.stale,
        commits_behind: staleInfo.commitsBehind,
      });
    }

    if (hits.length > 0) {
      try {
        this.db.recordNoteAccess(hits.map((h) => h.id));
      } catch {
        // Telemetry must never break search.
      }
    }

    return {
      hits,
      fallback_used: fallbackUsed,
      elapsed_ms: Math.round(performance.now() - t0),
    };
  }

  public async read(input: MemoryReadInput): Promise<MemoryReadResponse> {
    const note = this.resolveScopedNote(input.domain, input.id);
    try {
      this.db.recordNoteAccess([note.id]);
    } catch {
      // Telemetry must never break read.
    }
    const sections = this.db.listNoteSections(note.id);
    const paths = parsePathsJson(note.paths_json);
    const staleness = await this.staleness.checkNote(note.project_id, note.source_commit, paths);
    const totalTokens = estimateTokens(note.markdown);

    const base: MemoryReadBase = {
      id: note.id,
      title: note.title,
      memory_type: note.memory_type ?? null,
      memory_status: note.memory_status ?? null,
      summary: redactSecrets(note.summary ?? ''),
      paths,
      source_commit: note.source_commit ?? null,
      stale: staleness.stale,
      commits_behind: staleness.commitsBehind,
      total_tokens: totalTokens,
    };

    const headingQuery = input.heading?.trim();
    if (!headingQuery) {
      if (totalTokens <= MAX_READ_TOKENS) {
        const body = redactSecrets(note.markdown);
        return {
          mode: 'full',
          ...base,
          content: staleness.stale === true ? `${STALE_BANNER}${body}` : body,
        };
      }
      return {
        mode: 'toc',
        ...base,
        sections: sections.map(toSectionSummary),
      };
    }

    const needle = headingQuery.toLowerCase();
    const byPath = sections.find((s) => s.heading_path.toLowerCase() === needle);
    let matched: ParsedSection | undefined = byPath;

    if (!matched) {
      const byHeading = sections.filter((s) => s.heading.toLowerCase() === needle);
      if (byHeading.length === 1) {
        matched = byHeading[0];
      } else if (byHeading.length > 1) {
        return {
          mode: 'ambiguous',
          ...base,
          matches: byHeading.map(toSectionSummary),
        };
      }
    }

    if (!matched) {
      throw new VaultError(404, 'Heading not found');
    }

    const rawSlice = Buffer.from(note.markdown, 'utf8')
      .subarray(matched.byte_start, matched.byte_end)
      .toString('utf8');
    const redacted = redactSecrets(rawSlice);
    const { text: capped, truncated } = truncateToByteLimit(redacted, MAX_READ_BYTES);
    const content = staleness.stale === true ? `${STALE_BANNER}${capped}` : capped;

    return {
      mode: 'section',
      ...base,
      heading: matched.heading,
      heading_path: matched.heading_path,
      truncated,
      content,
    };
  }

  public async links(input: MemoryLinksInput): Promise<MemoryLinksResponse> {
    const note = this.resolveScopedNote(input.domain, input.id);
    const seen = new Set<string>([note.id]);
    const collected: Array<{ target: VaultNoteRecord; direction: 'outgoing' | 'incoming' }> = [];

    // 1-hop outgoing links
    for (const ref of extractNoteLinks(note.markdown)) {
      if (collected.length >= MAX_LINK_NEIGHBORS) break;
      const target = this.tryResolveInDomain(input.domain, ref);
      if (!target || seen.has(target.id) || isExcludedLinkTarget(target)) continue;
      seen.add(target.id);
      collected.push({ target, direction: 'outgoing' });
    }

    // 1-hop incoming backlinks via cached VaultService.graph(domain)
    if (collected.length < MAX_LINK_NEIGHBORS) {
      const graph = this.vault.graph(input.domain);
      // Only a reference spelled like one of the note's ids or paths can resolve to it.
      const paths = this.vault.linkPaths(note);
      const resolvesHere = new Map<string, boolean>();
      const pointsHere = (ref: string) => {
        let hit = resolvesHere.get(ref);
        if (hit === undefined) {
          hit = (ref === note.id || paths.has(ref) || paths.has(`${input.domain}/${ref}`) ||
              paths.has(`${input.domain}/${ref}.md`)) &&
            this.tryResolveInDomain(input.domain, ref)?.id === note.id;
          resolvesHere.set(ref, hit);
        }
        return hit;
      };
      for (const entry of graph.notes) {
        if (collected.length >= MAX_LINK_NEIGHBORS) break;
        if (seen.has(entry.id)) continue;
        if (!entry.links.some(pointsHere)) continue;
        const source = this.vault.row(entry.id);
        if (!source || source.domain !== input.domain || isExcludedLinkTarget(source)) continue;
        seen.add(source.id);
        collected.push({ target: source, direction: 'incoming' });
      }
    }

    const stalenessResults = await Promise.all(
      collected.map(({ target }) =>
        this.staleness.checkNote(target.project_id, target.source_commit, parsePathsJson(target.paths_json)),
      ),
    );

    const neighbors: MemoryLinkHit[] = collected.map(({ target, direction }, i) => {
      const staleInfo = stalenessResults[i];
      const headings = this.db
        .listNoteSections(target.id)
        .filter((s) => s.level === 2)
        .map((s) => s.heading);
      return {
        id: target.id,
        memory_type: target.memory_type ?? null,
        memory_status: target.memory_status ?? null,
        title: target.title,
        summary: redactSecrets(target.summary ?? ''),
        paths: parsePathsJson(target.paths_json),
        headings,
        direction,
        stale: staleInfo.stale,
        commits_behind: staleInfo.commitsBehind,
      };
    });

    return { id: note.id, neighbors };
  }

  public async projectStaleness(
    domain: DomainName,
    projectId: string,
  ): Promise<Record<string, StalenessResult>> {
    const rows = this.db.db
      .prepare(
        `SELECT id, source_commit, paths_json FROM vault_notes
         WHERE domain = ? AND project_id = ? AND deleted_at IS NULL
           AND memory_status = 'active' AND memory_type IS NOT NULL`,
      )
      .all(domain, projectId) as unknown as Array<{
        id: string;
        source_commit: string | null;
        paths_json: string | null;
      }>;

    return this.staleness.checkMany(
      projectId,
      rows.map((r) => ({
        id: r.id,
        sourceCommit: r.source_commit,
        paths: parsePathsJson(r.paths_json),
      })),
    );
  }

  private resolveScopedNote(domain: DomainName, id: string): VaultNoteRecord {
    const note =
      this.vault.row(id) ??
      this.vault.noteAtPath(id) ??
      this.vault.noteAtPath(`${domain}/${id}`);
    if (!note || note.deleted_at != null) {
      throw new VaultError(404, 'Not found');
    }
    if (note.domain !== domain) {
      if (domain === 'WORK') {
        throw new VaultError(403, 'Cross-domain access denied');
      }
      throw new VaultError(404, 'Not found');
    }
    return note;
  }

  private tryResolveInDomain(domain: DomainName, ref: string): VaultNoteRecord | undefined {
    const candidate =
      this.vault.row(ref) ??
      this.vault.noteAtPath(ref) ??
      this.vault.noteAtPath(`${domain}/${ref}`) ??
      this.vault.noteAtPath(`${domain}/${ref}.md`);
    if (!candidate || candidate.deleted_at != null || candidate.domain !== domain) {
      return undefined;
    }
    return candidate;
  }

  private getCachedPathNotes(domain: DomainName, projectId: string | null): CachedPathNote[] {
    const key = `${domain}:${projectId ?? '*'}`;
    const existing = this.pathCache.get(key);
    if (existing) return existing;

    const rows = this.db.db
      .prepare(
        `SELECT id, memory_type, paths_json FROM vault_notes
         WHERE domain = ? AND (? IS NULL OR project_id = ?)
           AND deleted_at IS NULL AND memory_status = 'active'
           AND memory_type IS NOT NULL AND paths_json IS NOT NULL AND paths_json <> '[]'`,
      )
      .all(domain, projectId, projectId) as unknown as Array<{
        id: string;
        memory_type: MemoryType;
        paths_json: string;
      }>;

    const compiled: CachedPathNote[] = [];
    for (const row of rows) {
      const rawPaths = parsePathsJson(row.paths_json);
      if (!rawPaths.length) continue;
      const paths = rawPaths
        .map((raw) => {
          const normalized = normalizeRepoPath(raw);
          if (!normalized) return null;
          const isGlob = GLOB_WILDCARD_RE.test(normalized);
          return {
            raw,
            normalized,
            isGlob,
            match: isGlob ? picomatch(normalized, { dot: true }) : undefined,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);
      if (paths.length) {
        compiled.push({ id: row.id, memory_type: row.memory_type, paths });
      }
    }

    this.pathCache.set(key, compiled);
    return compiled;
  }

  private queryFts(
    matchExpr: string,
    domain: DomainName,
    projectId: string | null,
    types?: MemoryType[],
  ): Array<{ id: string; raw_bm25: number }> {
    const params: Array<string | null> = [matchExpr, domain, projectId, projectId];
    let typeClause = '';
    if (types && types.length > 0) {
      typeClause = ` AND n.memory_type IN (${types.map(() => '?').join(', ')})`;
      params.push(...types);
    }
    try {
      return this.db.db
        .prepare(
          `SELECT n.id, bm25(vault_notes_fts, 0.0, 10.0, 8.0, 5.0, 1.0) AS raw_bm25
           FROM vault_notes_fts
           JOIN vault_notes n ON n.id = vault_notes_fts.note_id
           WHERE vault_notes_fts MATCH ?
             AND n.domain = ?
             AND (? IS NULL OR n.project_id = ?)
             AND n.deleted_at IS NULL
             AND n.memory_status = 'active'
             AND n.memory_type IS NOT NULL${typeClause}
           ORDER BY raw_bm25 ASC
           LIMIT 20`,
        )
        .all(...params) as unknown as Array<{ id: string; raw_bm25: number }>;
    } catch {
      return [];
    }
  }
}

function toSectionSummary(section: ParsedSection): MemoryReadSectionSummary {
  return {
    heading: section.heading,
    heading_path: section.heading_path,
    level: section.level,
    token_est: section.token_est,
  };
}
