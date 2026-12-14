export interface FuzzyMatch {
  score: number;
  positions: number[];
}

export interface NoteSearchCandidate {
  id: string;
  title: string;
  relPath: string;
  folder: string;
  updatedAt: string;
  archived: boolean;
}

export interface RankedNote<T extends NoteSearchCandidate> {
  note: T;
  score: number;
  titlePositions: number[];
  pathPositions: number[];
}

export interface ParsedNoteQuery {
  includeArchived: boolean;
  terms: string[];
  contentQuery: string;
}

const SCORE_MATCH = 16;
const BONUS_BOUNDARY = 8;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = 10;
const PENALTY_GAP_START = -3;
const PENALTY_GAP_EXT = -1;
const TITLE_MATCH_BONUS = 50;

const isBoundaryDelimiter = (ch: string) => ch === '/' || ch === '-' || ch === '_' || ch === ' ' || ch === '.';
const isLower = (ch: string) => ch >= 'a' && ch <= 'z';
const isUpper = (ch: string) => ch >= 'A' && ch <= 'Z';
const isDigit = (ch: string) => ch >= '0' && ch <= '9';

function computeBonuses(text: string): number[] {
  const bonuses = new Array<number>(text.length);
  for (let i = 0; i < text.length; i++) {
    if (i === 0) {
      bonuses[i] = BONUS_BOUNDARY;
    } else {
      const prev = text[i - 1];
      const cur = text[i];
      if (isBoundaryDelimiter(prev)) {
        bonuses[i] = BONUS_BOUNDARY;
      } else if ((isLower(prev) || isDigit(prev)) && isUpper(cur)) {
        bonuses[i] = BONUS_CAMEL;
      } else {
        bonuses[i] = 0;
      }
    }
  }
  return bonuses;
}

function scoreContiguous(bonuses: number[], start: number, len: number): FuzzyMatch {
  const positions = new Array<number>(len);
  let score = 0;
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    positions[i] = idx;
    score += SCORE_MATCH + (i === 0 ? bonuses[idx] * 2 : Math.max(BONUS_CONSECUTIVE, bonuses[idx]));
  }
  return { score, positions };
}

function fuzzySubsequence(text: string, hay: string, pattern: string, bonuses: number[]): FuzzyMatch | null {
  const m = pattern.length;
  const n = hay.length;
  if (m === 0) return { score: 0, positions: [] };
  if (m > n) return null;

  // Quick subsequence check before allocating DP tables.
  let pi = 0;
  for (let ti = 0; ti < n && pi < m; ti++) {
    if (hay[ti] === pattern[pi]) pi++;
  }
  if (pi < m) return null;

  const NEG_INF = -1e9;
  const M: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(NEG_INF));
  const prevIdx: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(-1));

  for (let j = 0; j < n; j++) {
    if (hay[j] === pattern[0]) {
      M[0][j] = SCORE_MATCH + bonuses[j] * 2;
    }
  }

  for (let i = 1; i < m; i++) {
    let bestGapScore = NEG_INF;
    let bestGapIdx = -1;
    for (let j = i; j < n; j++) {
      // Extend gap from best match at k <= j - 2.
      if (j >= 2) {
        const startGapScore = M[i - 1][j - 2] + PENALTY_GAP_START;
        const extGapScore = bestGapScore + PENALTY_GAP_EXT;
        if (startGapScore >= extGapScore) {
          bestGapScore = startGapScore;
          bestGapIdx = j - 2;
        } else {
          bestGapScore = extGapScore;
        }
      }
      if (hay[j] !== pattern[i]) continue;

      const consecScore = M[i - 1][j - 1] + SCORE_MATCH + Math.max(BONUS_CONSECUTIVE, bonuses[j]);
      const gapScore = bestGapScore + SCORE_MATCH + bonuses[j];

      if (consecScore >= gapScore) {
        M[i][j] = consecScore;
        prevIdx[i][j] = j - 1;
      } else {
        M[i][j] = gapScore;
        prevIdx[i][j] = bestGapIdx;
      }
    }
  }

  let bestScore = NEG_INF;
  let endIdx = -1;
  for (let j = m - 1; j < n; j++) {
    if (M[m - 1][j] > bestScore) {
      bestScore = M[m - 1][j];
      endIdx = j;
    }
  }
  if (endIdx === -1) return null;

  const positions = new Array<number>(m);
  let cur = endIdx;
  for (let i = m - 1; i >= 0; i--) {
    positions[i] = cur;
    cur = prevIdx[i][cur];
  }
  void text;
  return { score: bestScore, positions };
}

/**
 * Matches a single positive fzf term (supporting `'exact`, `^prefix`, `suffix$`, `^exact$`,
 * smart-case, and subsequence fuzzy matching). Returns null if it does not match.
 */
export function fuzzyMatchTerm(text: string, rawTerm: string): FuzzyMatch | null {
  if (!rawTerm) return { score: 0, positions: [] };

  let mode: 'fuzzy' | 'exact' | 'prefix' | 'suffix' | 'equal' = 'fuzzy';
  let pattern = rawTerm;

  if (pattern.startsWith("'")) {
    mode = 'exact';
    pattern = pattern.slice(1);
  } else {
    const hasPrefix = pattern.startsWith('^');
    const hasSuffix = pattern.endsWith('$') && pattern.length > 1;
    if (hasPrefix && hasSuffix) {
      mode = 'equal';
      pattern = pattern.slice(1, -1);
    } else if (hasPrefix) {
      mode = 'prefix';
      pattern = pattern.slice(1);
    } else if (hasSuffix) {
      mode = 'suffix';
      pattern = pattern.slice(0, -1);
    }
  }

  if (!pattern) return { score: 0, positions: [] };

  const caseSensitive = /[A-Z]/.test(pattern);
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? pattern : pattern.toLowerCase();
  const bonuses = computeBonuses(text);

  if (mode === 'equal') {
    return hay === needle ? scoreContiguous(bonuses, 0, needle.length) : null;
  }
  if (mode === 'prefix') {
    return hay.startsWith(needle) ? scoreContiguous(bonuses, 0, needle.length) : null;
  }
  if (mode === 'suffix') {
    return hay.endsWith(needle) ? scoreContiguous(bonuses, hay.length - needle.length, needle.length) : null;
  }
  if (mode === 'exact') {
    let best: FuzzyMatch | null = null;
    let from = 0;
    while (from <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, from);
      if (idx === -1) break;
      const cand = scoreContiguous(bonuses, idx, needle.length);
      if (!best || cand.score > best.score) best = cand;
      from = idx + 1;
    }
    return best;
  }

  return fuzzySubsequence(text, hay, needle, bonuses);
}

/** Parses a note-search query, extracting the `!a` archive flag, fzf terms, and content query. */
export function parseNoteQuery(rawQuery: string): ParsedNoteQuery {
  const tokens = rawQuery.trim().split(/\s+/).filter(Boolean);
  let includeArchived = false;
  const terms: string[] = [];
  const contentTerms: string[] = [];

  for (const tok of tokens) {
    if (tok === '!a') {
      includeArchived = true;
      continue;
    }
    terms.push(tok);
    if (!tok.startsWith('!')) {
      const stripped = tok.replace(/^['^]+/, '').replace(/\$+$/, '');
      if (stripped) contentTerms.push(stripped);
    }
  }

  return { includeArchived, terms, contentQuery: contentTerms.join(' ') };
}

function mergePositions(sets: number[][]): number[] {
  if (sets.length === 0) return [];
  const merged = new Set<number>();
  for (const s of sets) {
    for (const p of s) merged.add(p);
  }
  return Array.from(merged).sort((a, b) => a - b);
}

export function excludedNote(note: Pick<NoteSearchCandidate, 'title' | 'relPath'>, terms: string[]): boolean {
  return terms.some((term) => {
    if (!term.startsWith('!') || term.length === 1) return false;
    const inner = term.slice(1);
    // Bare inverse terms are contiguous. Preserve explicit prefix and suffix operators.
    const pattern = (inner.startsWith('^') || inner.startsWith("'") || inner.endsWith('$'))
      ? inner : "'" + inner;
    return Boolean(fuzzyMatchTerm(note.title, pattern) || fuzzyMatchTerm(note.relPath, pattern));
  });
}

/**
 * Ranks notes against an fzf-style query across title and relPath.
 * Excludes archived notes unless `!a` appears in the query.
 */
export function rankNotes<T extends NoteSearchCandidate>(
  notes: T[],
  rawQuery: string,
  limit = 50
): RankedNote<T>[] {
  const { includeArchived, terms } = parseNoteQuery(rawQuery);
  const candidates = includeArchived ? notes : notes.filter((n) => !n.archived);

  if (terms.length === 0) {
    return candidates
      .map((note) => ({
        note,
        score: 0,
        titlePositions: [],
        pathPositions: [],
        updatedMs: Date.parse(note.updatedAt) || 0,
      }))
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, limit)
      .map(({ note, score, titlePositions, pathPositions }) => ({ note, score, titlePositions, pathPositions }));
  }

  const ranked: Array<RankedNote<T> & { updatedMs: number }> = [];

  for (const note of candidates) {
    let totalScore = 0;
    const titleSets: number[][] = [];
    const pathSets: number[][] = [];
    let matched = true;

    if (excludedNote(note, terms)) continue;
    for (const term of terms) {
      if (term.startsWith('!')) continue;

      const tm = fuzzyMatchTerm(note.title, term);
      const pm = fuzzyMatchTerm(note.relPath, term);
      if (!tm && !pm) {
        matched = false;
        break;
      }
      if (tm) titleSets.push(tm.positions);
      if (pm) pathSets.push(pm.positions);

      if (tm && pm) {
        totalScore += Math.max(tm.score + TITLE_MATCH_BONUS, pm.score) + 5;
      } else if (tm) {
        totalScore += tm.score + TITLE_MATCH_BONUS;
      } else if (pm) {
        totalScore += pm.score;
      }
    }

    if (matched) {
      ranked.push({
        note,
        score: totalScore,
        titlePositions: mergePositions(titleSets),
        pathPositions: mergePositions(pathSets),
        updatedMs: Date.parse(note.updatedAt) || 0,
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score || b.updatedMs - a.updatedMs);
  return ranked
    .slice(0, limit)
    .map(({ note, score, titlePositions, pathPositions }) => ({ note, score, titlePositions, pathPositions }));
}
