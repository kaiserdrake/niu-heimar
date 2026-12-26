import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';
import { excludedNote, parseNoteQuery, rankNotes } from '../lib/fuzzy';
import { ALL_DOMAINS } from '../lib/notesView';
import {
  fetchNote,
  fetchNoteTree,
  readSession,
  searchNoteLines,
  type NoteDetail,
  type NoteLineHit,
  type NoteSummary,
} from '../lib/vaultApi';
import { PaletteFrame } from './PaletteFrame';
import { NoteStatusChip } from './notes/NotesTree';

export interface NoteSearchListProps {
  domain: DomainName;
  /** Active session, sent with requests for its own WORK domain. */
  sessionId?: string;
  query: string;
  onQueryChange: (query: string) => void;
  onReturnToCommands: () => void;
  onOpenNote: (noteId: string, line?: number) => void;
  onEditNote: (noteId: string) => void;
  onClose: () => void;
  t: ThemeTokens;
}

type SearchItem =
  | {
      kind: 'title';
      domId: string;
      note: NoteSummary;
      titlePositions: number[];
      pathPositions: number[];
    }
  | {
      kind: 'line';
      domId: string;
      note: NoteSummary | undefined;
      hit: NoteLineHit;
    };

function HighlightedText({
  text,
  positions,
  highlightColor,
}: {
  text: string;
  positions: number[];
  highlightColor: string;
}) {
  if (positions.length === 0) return <>{text}</>;
  const posSet = new Set(positions);
  const segments: Array<{ text: string; hit: boolean }> = [];
  for (let i = 0; i < text.length; i++) {
    const hit = posSet.has(i);
    const last = segments[segments.length - 1];
    if (last && last.hit === hit) {
      last.text += text[i];
    } else {
      segments.push({ text: text[i], hit });
    }
  }
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <span key={i} className="font-bold" style={{ color: highlightColor }}>
            {seg.text}
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  );
}

function HighlightedSnippet({
  snippet,
  contentQuery,
  highlightColor,
}: {
  snippet: string;
  contentQuery: string;
  highlightColor: string;
}) {
  const terms = contentQuery.trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return <>{snippet}</>;

  const hitMask = new Array<boolean>(snippet.length).fill(false);
  const lower = snippet.toLowerCase();
  for (const term of terms) {
    const sensitive = /[A-Z]/.test(term);
    const hay = sensitive ? snippet : lower;
    const needle = sensitive ? term : term.toLowerCase();
    let from = 0;
    while (from <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, from);
      if (idx === -1) break;
      for (let k = idx; k < idx + needle.length; k++) hitMask[k] = true;
      from = idx + needle.length;
    }
  }
  const positions: number[] = [];
  for (let i = 0; i < hitMask.length; i++) {
    if (hitMask[i]) positions.push(i);
  }
  return <HighlightedText text={snippet} positions={positions} highlightColor={highlightColor} />;
}

export function NoteSearchList({
  domain,
  sessionId,
  query,
  onQueryChange,
  onReturnToCommands,
  onOpenNote,
  onEditNote,
  onClose,
  t,
}: NoteSearchListProps) {
  const readSid = readSession(domain, sessionId);
  // Notes of every domain can be opened; only the session's own request carries the session.
  const sidFor = (d: DomainName) => (d === domain ? readSid : undefined);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [loadingTree, setLoadingTree] = useState(true);
  const [lineHits, setLineHits] = useState<NoteLineHit[]>([]);
  const [searchingLines, setSearchingLines] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewNote, setPreviewNote] = useState<NoteDetail | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewCacheRef = useRef<Map<string, NoteDetail>>(new Map());

  useEffect(() => {
    let cancelled = false;
    setLoadingTree(true);
    Promise.allSettled(ALL_DOMAINS.map((d) => fetchNoteTree(d, sidFor(d))))
      .then((results) => {
        const all = results.flatMap((r) => (r.status === 'fulfilled' ? [...r.value.notes, ...r.value.archived] : []));
        // Unsorted notes are listed by more than one domain.
        if (!cancelled) setNotes([...new Map(all.map((n) => [n.id, n])).values()]);
      })
      .finally(() => {
        if (!cancelled) setLoadingTree(false);
      });
    return () => {
      cancelled = true;
    };
  }, [domain, readSid]);

  const parsed = useMemo(() => parseNoteQuery(query), [query]);

  const titleRanked = useMemo(() => rankNotes(notes, query, 50), [notes, query]);

  const noteById = useMemo(() => {
    const map = new Map<string, NoteSummary>();
    for (const n of notes) map.set(n.id, n);
    return map;
  }, [notes]);

  useEffect(() => {
    const q = parsed.contentQuery.trim();
    if (q.length < 3) {
      setLineHits([]);
      setSearchingLines(false);
      return;
    }
    let cancelled = false;
    setSearchingLines(true);
    const timer = window.setTimeout(() => {
      Promise.allSettled(ALL_DOMAINS.map((d) => searchNoteLines(d, q, parsed.includeArchived, sidFor(d))))
        .then((results) => {
          const hits = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
          if (!cancelled) setLineHits([...new Map(hits.map((h) => [`${h.id}:${h.line}`, h])).values()]);
        })
        .finally(() => {
          if (!cancelled) setSearchingLines(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [domain, parsed.contentQuery, parsed.includeArchived]);

  const titleHitIds = useMemo(() => new Set(titleRanked.map((r) => r.note.id)), [titleRanked]);

  const filteredLineHits = useMemo(
    () => lineHits.filter((hit) => {
      const note = noteById.get(hit.id);
      return note && !titleHitIds.has(hit.id) && !excludedNote(note, parsed.terms);
    }),
    [lineHits, titleHitIds, noteById, parsed.terms]
  );

  const items = useMemo<SearchItem[]>(() => {
    const out: SearchItem[] = titleRanked.map((r, i) => ({
      kind: 'title',
      domId: `palette-note-t-${i}`,
      note: r.note,
      titlePositions: r.titlePositions,
      pathPositions: r.pathPositions,
    }));
    filteredLineHits.forEach((hit, i) => {
      out.push({
        kind: 'line',
        domId: `palette-note-l-${i}`,
        note: noteById.get(hit.id),
        hit,
      });
    });
    return out;
  }, [titleRanked, filteredLineHits, noteById]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    if (items.length > 0 && selectedIdx >= items.length) {
      setSelectedIdx(items.length - 1);
    }
  }, [items.length, selectedIdx]);

  const activeItem = items[selectedIdx];
  const activeNoteId = activeItem ? (activeItem.kind === 'title' ? activeItem.note.id : activeItem.hit.id) : null;

  useEffect(() => {
    if (!previewOpen || !activeNoteId) {
      setPreviewNote(null);
      setPreviewLoading(false);
      return;
    }
    const cached = previewCacheRef.current.get(activeNoteId);
    if (cached) {
      setPreviewNote(cached);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    fetchNote(activeNoteId, readSid)
      .then((detail) => {
        previewCacheRef.current.set(activeNoteId, detail);
        if (!cancelled) setPreviewNote(detail);
      })
      .catch(() => {
        if (!cancelled) setPreviewNote(null);
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewOpen, activeNoteId]);

  const openItem = (item: SearchItem | undefined, edit: boolean) => {
    if (!item) return;
    const id = item.kind === 'title' ? item.note.id : item.hit.id;
    if (edit) {
      onEditNote(id);
    } else {
      onOpenNote(id, item.kind === 'line' ? item.hit.line : undefined);
    }
    onClose();
  };

  const uniqueNoteCount = useMemo(() => {
    const ids = new Set<string>(titleHitIds);
    for (const h of filteredLineHits) ids.add(h.id);
    return ids.size;
  }, [titleHitIds, filteredLineHits]);

  const previewLines = useMemo(() => {
    if (!previewNote) return '';
    return previewNote.markdown.split(/\r?\n/).slice(0, 20).join('\n');
  }, [previewNote]);

  const firstLineItemIdx = titleRanked.length;

  return (
    <PaletteFrame
      ariaLabel="Search notes"
      listId="niu-note-search-list"
      listAriaLabel="Matching notes"
      inputAriaLabel="Search notes by title, path or content"
      placeholder="Search notes… ('exact ^prefix suffix$ !exclude !a archived)"
      leading={
        <span
          className="px-1.5 py-0.5 rounded font-mono text-sm font-bold shrink-0"
          style={{ backgroundColor: `${t.cyan}22`, color: t.cyan, border: `1px solid ${t.cyan}55` }}
        >
          #
        </span>
      }
      trailing={
        <span className="text-xs font-mono shrink-0 flex items-center gap-1.5" style={{ color: t.textMuted }}>
          {(loadingTree || searchingLines) && <Loader2 className="w-3 h-3 animate-spin" />}
          <span>
            {uniqueNoteCount} note{uniqueNoteCount === 1 ? '' : 's'}
          </span>
        </span>
      }
      query={query}
      onQueryChange={onQueryChange}
      itemCount={items.length}
      selectedIdx={selectedIdx}
      onSelectedIdxChange={setSelectedIdx}
      activeDescendantId={activeItem?.domId}
      onConfirm={(idx, e) => openItem(items[idx] || items[0], e.ctrlKey || e.metaKey)}
      onExtraKeyDown={(e) => {
        if (e.key === 'Backspace' && query === '') {
          e.preventDefault();
          onReturnToCommands();
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          setPreviewOpen((open) => !open);
        }
      }}
      onClose={onClose}
      wide
      belowList={
        previewOpen ? (
          <div
            className="px-3 py-2 max-h-48 overflow-y-auto font-mono text-[13px] leading-relaxed whitespace-pre-wrap"
            style={{
              borderTop: `1px solid ${t.border}`,
              backgroundColor: t.bgPty,
              color: t.textSecondary,
            }}
          >
            {previewLoading ? (
              <span style={{ color: t.textMuted }}>Loading preview…</span>
            ) : previewNote ? (
              previewLines || <span style={{ color: t.textMuted }}>(empty note)</span>
            ) : (
              <span style={{ color: t.textMuted }}>No note selected</span>
            )}
          </div>
        ) : undefined
      }
      footerLeft="↑↓ ^J^K move · ↵ read · ^↵ edit · tab preview · esc close"
      footerRight={parsed.includeArchived ? 'archived included' : '!a archived'}
      t={t}
    >
      {items.length === 0 ? (
        <div className="px-3 py-6 text-center text-sm font-mono" style={{ color: t.textMuted }}>
          {loadingTree
            ? `Loading ${domain} notes…`
            : query.trim()
              ? `No matching notes for “${query}”`
              : `No notes in ${domain}`}
        </div>
      ) : (
        items.map((item, idx) => {
          const selected = idx === selectedIdx;
          const showInTextDivider = item.kind === 'line' && idx === firstLineItemIdx;

          if (item.kind === 'title') {
            const { note, titlePositions } = item;
            const folderLabel = note.folder ? `${note.folder}/` : '';
            return (
              <button
                key={item.domId}
                id={item.domId}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={(e) => openItem(item, e.ctrlKey || e.metaKey)}
                className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 text-sm transition-colors"
                style={{
                  backgroundColor: selected ? t.bgElevated : 'transparent',
                  border: `1px solid ${selected ? t.blue : 'transparent'}`,
                }}
              >
                <span className="w-3 shrink-0 flex items-center justify-center" style={{ color: t.blue }}>
                  {selected && <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <span
                  className="truncate flex-1 font-medium"
                  style={{ color: selected ? t.textPrimary : t.textSecondary }}
                >
                  <HighlightedText text={note.title} positions={titlePositions} highlightColor={t.yellow} />
                </span>
                {note.archived && (
                  <span
                    className="text-[11px] font-mono px-1 rounded shrink-0"
                    style={{ backgroundColor: `${t.textMuted}22`, color: t.textMuted }}
                  >
                    ARCHIVED
                  </span>
                )}
                {note.isProposal && <NoteStatusChip status={note.status} t={t} />}
                {folderLabel && (
                  <span className="text-[13px] font-mono shrink-0" style={{ color: t.textMuted }}>
                    {folderLabel}
                  </span>
                )}
              </button>
            );
          }

          const { hit, note } = item;
          const label = note?.title || hit.id;
          return (
            <div key={item.domId}>
              {showInTextDivider && (
                <div
                  className="px-2.5 pt-2 pb-1 flex items-center gap-2 text-xs font-mono uppercase tracking-wider select-none"
                  style={{ color: t.textMuted }}
                >
                  <span>In text</span>
                  <span className="flex-1 h-px" style={{ backgroundColor: t.borderSubtle }} />
                </div>
              )}
              <button
                id={item.domId}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={(e) => openItem(item, e.ctrlKey || e.metaKey)}
                className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 text-sm transition-colors"
                style={{
                  backgroundColor: selected ? t.bgElevated : 'transparent',
                  border: `1px solid ${selected ? t.blue : 'transparent'}`,
                }}
              >
                <span className="w-3 shrink-0 flex items-center justify-center" style={{ color: t.blue }}>
                  {selected && <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <span className="font-mono text-[13px] shrink-0 max-w-[35%] truncate" style={{ color: t.cyan }}>
                  {label}
                </span>
                <span className="font-mono text-xs shrink-0" style={{ color: t.textMuted }}>
                  :{hit.line}
                </span>
                <span className="font-mono text-[13px] truncate flex-1" style={{ color: t.textSecondary }}>
                  <HighlightedSnippet
                    snippet={hit.snippet}
                    contentQuery={parsed.contentQuery}
                    highlightColor={t.yellow}
                  />
                </span>
              </button>
            </div>
          );
        })
      )}
    </PaletteFrame>
  );
}
