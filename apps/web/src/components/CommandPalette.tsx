import { useEffect, useMemo, useState } from 'react';
import { Bookmark, ChevronRight, Command, CornerDownLeft, FlaskConical, Pin, Sparkles } from 'lucide-react';
import { formatRelativeShort } from '../lib/format';
import { LiveText } from '../lib/liveText';
import { removeBookmarkedNote, setPrimaryBookmarkedNote, useBookmarkedNotes, usePrimaryBookmarkedNote } from '../lib/noteBookmark';
import { NoteStatusChip } from './notes/NotesTree';
import type { ThemeTokens } from '../theme';
import type { DomainName, ResearchTopicSummary, VaultNoteRecord } from '../types';
import { NoteSearchList } from './NoteSearchList';
import { PaletteFrame } from './PaletteFrame';

export type PaletteMode = 'commands' | 'notes' | 'bookmarks' | 'research';

export interface PaletteCommand {
  id: string;
  label: string;
  desc: string;
  /** Optional text to insert when used in a prompt bar slash menu. */
  insert?: string;
  run: () => unknown;
  /** Keep the palette open after running (e.g. switching modes). */
  keepOpen?: boolean;
}

/**
 * Matches palette commands with generalized shorthand support:
 * - Multi-token prefix matching: "/v t" -> "/view terminal", "/view tmux"; "/v te" -> "/view terminal"
 * - Leading slash optional: "v st" or "/v st" -> "/view stream"
 * - Acronym matching: "vt" -> "/view terminal", "/view tmux"
 * - Fallback substring matching across label + description
 */
export function filterPaletteCommands(commands: PaletteCommand[], rawQuery: string): PaletteCommand[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return commands;

  const qClean = q.replace(/^\/+/, '');
  if (!qClean) return commands;
  const qTokens = qClean.split(/\s+/).filter(Boolean);

  const scored: Array<{ cmd: PaletteCommand; score: number; idx: number }> = [];

  for (let idx = 0; idx < commands.length; idx++) {
    const cmd = commands[idx];
    const label = cmd.label.trim().toLowerCase();
    const labelClean = label.replace(/^\/+/, '');
    const desc = cmd.desc.toLowerCase();
    const labelTokens = labelClean.split(/[\s/-]+/).filter(Boolean);
    const descTokens = desc.split(/[\s/,()·-]+/).filter(Boolean);

    let score = 0;

    if (label === q || labelClean === qClean) {
      score = 1000;
    } else if (label.startsWith(q) || labelClean.startsWith(qClean)) {
      score = 850;
    } else {
      // Ordered token-prefix match on label tokens (e.g. "/v t" -> ["view", "terminal"])
      let li = 0;
      let matchedAll = true;
      let consecutiveFromStart = true;
      let matchedChars = 0;
      for (let qi = 0; qi < qTokens.length; qi++) {
        const qt = qTokens[qi];
        let found = -1;
        for (let j = li; j < labelTokens.length; j++) {
          if (labelTokens[j].startsWith(qt)) {
            found = j;
            break;
          }
        }
        if (found === -1) {
          matchedAll = false;
          break;
        }
        if (found !== qi) consecutiveFromStart = false;
        matchedChars += qt.length;
        li = found + 1;
      }

      if (matchedAll) {
        const exactCountBonus = qTokens.length === labelTokens.length ? 30 : 0;
        score = (consecutiveFromStart ? 700 : 600) + matchedChars * 5 + exactCountBonus;
      } else if (
        qTokens.length === 1 &&
        qClean.length >= 2 &&
        labelTokens.length >= qClean.length &&
        qClean.split('').every((ch, i) => labelTokens[i].startsWith(ch))
      ) {
        // Initialism match (e.g. "vt" -> "/view terminal", "/view tmux")
        score = 520;
      } else {
        // Multi-token prefix match across label + description tokens
        const allTokens = [...labelTokens, ...descTokens];
        const allPrefixHit = qTokens.every((qt) => allTokens.some((tok) => tok.startsWith(qt)));
        if (allPrefixHit) {
          score = 350;
        } else {
          const haystack = `${label} ${desc}`;
          if (haystack.includes(qClean) || qTokens.every((qt) => haystack.includes(qt))) {
            score = 200;
          }
        }
      }
    }

    if (score > 0) {
      scored.push({ cmd, score, idx });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.cmd);
}

export interface CommandPaletteProps {
  mode: PaletteMode;
  onModeChange: (mode: PaletteMode) => void;
  domain: DomainName;
  sessionId?: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Already filtered by `query`. */
  commands: PaletteCommand[];
  vaultNotes?: VaultNoteRecord[];
  researchTopics?: ResearchTopicSummary[];
  onSelectResearchTopic?: (topicId: string) => void;
  onStartResearchQuery?: (query: string) => void;
  onOpenNote: (noteId: string, line?: number) => void;
  onEditNote: (noteId: string) => void;
  onClose: () => void;
  t: ThemeTokens;
}

function BookmarksPaletteList({
  domain, vaultNotes, query, onQueryChange, onModeChange, onOpenNote, onEditNote, onClose, t,
}: Pick<CommandPaletteProps,
  'domain' | 'vaultNotes' | 'query' | 'onQueryChange' | 'onModeChange' | 'onOpenNote' | 'onEditNote' | 'onClose' | 't'
>) {
  const ids = useBookmarkedNotes(domain);
  const primaryBookmarkId = usePrimaryBookmarkedNote(domain);
  const notes = useMemo(() => new Map(vaultNotes?.map(note => [note.id, note])), [vaultNotes]);
  const q = query.trim().toLowerCase();
  const filtered = ids.filter(id => {
    const note = notes.get(id);
    return !q || [id, note?.title, note?.folder, note?.domain].some(value => value?.toLowerCase().includes(q));
  });
  const [index, setIndex] = useState(0);
  const selected = Math.max(0, Math.min(index, filtered.length - 1));
  const open = (id: string, inNotes = false) => {
    if (inNotes) onOpenNote(id);
    else onEditNote(id);
    onClose();
  };

  return (
    <PaletteFrame
      ariaLabel="Bookmarks"
      listId="niu-bookmarks-list"
      listAriaLabel="Bookmarked notes"
      inputAriaLabel="Filter bookmarks"
      placeholder="Filter by title, ID, folder, or domain..."
      leading={
        <span className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium"
          style={{ backgroundColor: `${t.cyan}22`, color: t.cyan }}>
          <Bookmark className="w-3.5 h-3.5" /> Bookmarks
          <span className="rounded-full px-1.5 font-mono" style={{ backgroundColor: t.bgMain }}>{ids.length}</span>
        </span>
      }
      query={query}
      onQueryChange={value => {
        setIndex(0);
        onQueryChange(value);
      }}
      itemCount={filtered.length}
      selectedIdx={selected}
      onSelectedIdxChange={setIndex}
      activeDescendantId={filtered.length ? `palette-bookmark-${selected}` : undefined}
      onConfirm={(idx, e) => open(filtered[idx], e.shiftKey)}
      onExtraKeyDown={e => {
        if (e.key === '?' && filtered[selected]) {
          e.preventDefault();
          setPrimaryBookmarkedNote(filtered[selected]);
        } else if (e.key === 'Backspace' && !query) {
          e.preventDefault();
          onModeChange('commands');
        }
      }}
      onClose={onClose}
      footerLeft="↑↓ navigate · ↵ quick edit · Shift+↵ open · ? set default · esc close"
      t={t}
    >
      {!filtered.length && (
        <div className="px-3 py-6 text-center text-xs" style={{ color: t.textMuted }}>
          {ids.length ? 'No matching bookmarks.' : 'No bookmarked notes yet. Right-click a note in Notes and choose Bookmark.'}
        </div>
      )}
      {filtered.map((id, idx) => {
        const note = notes.get(id);
        const title = note?.title || id;
        const active = idx === selected;
        const primary = id === primaryBookmarkId;
        return (
          <div key={id} onMouseEnter={() => setIndex(idx)}
            className="flex items-center gap-2 rounded-lg px-2 text-xs"
            style={{
              backgroundColor: active ? t.bgElevated : 'transparent',
              border: `1px solid ${active ? t.blue : 'transparent'}`,
            }}>
            <button type="button" role="option" id={`palette-bookmark-${idx}`} aria-selected={active}
              className="flex flex-1 min-w-0 items-center gap-2 py-2 text-left" onClick={() => open(id)}>
              <span className="flex-1 min-w-0">
                <span className="block truncate font-medium" style={{ color: t.textPrimary }}>{title}</span>
                {note && (
                  <span className="block truncate font-mono text-[10.5px]" style={{ color: t.textMuted }}>
                    {[note.domain, note.folder, id].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              {!!note?.is_proposal && <NoteStatusChip status={note.status} t={t} />}
            </button>
            <button type="button" className="px-1.5 py-1 rounded niu-hover-surface" style={{ color: t.cyan }}
              onClick={() => open(id, true)}>
              Open
            </button>
            <button type="button" disabled={primary}
              title={primary ? 'Current Quick Edit bookmark (Ctrl+Space, ?)' : 'Set as Quick Edit bookmark (Ctrl+Space, ?)'}
              aria-label={primary ? `Current Quick Edit bookmark: ${title}` : `Set ${title} as Quick Edit bookmark`}
              className="px-1.5 py-0.5 rounded-full font-mono font-bold niu-hover-surface"
              style={{ color: primary ? t.cyan : t.textMuted, backgroundColor: primary ? `${t.cyan}22` : undefined }}
              onMouseDown={e => e.preventDefault()} onClick={() => setPrimaryBookmarkedNote(id)}>
              ?
            </button>
            <button type="button" title="Remove Bookmark" aria-label={`Remove Bookmark for ${title}`}
              className="px-1.5 rounded text-lg niu-hover-surface" style={{ color: t.textSecondary }}
              onMouseDown={e => e.preventDefault()} onClick={() => removeBookmarkedNote(id)}>
              ×
            </button>
          </div>
        );
      })}
    </PaletteFrame>
  );
}

function ResearchTopicsPaletteList({
  topics,
  query,
  onQueryChange,
  onReturnToCommands,
  onSelectTopic,
  onStartResearchQuery,
  onClose,
  t,
}: {
  topics: ResearchTopicSummary[];
  query: string;
  onQueryChange: (query: string) => void;
  onReturnToCommands: () => void;
  onSelectTopic: (topicId: string) => void;
  onStartResearchQuery?: (query: string) => void;
  onClose: () => void;
  t: ThemeTokens;
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...topics].sort((a, b) => {
      if ((a.archived ? 1 : 0) !== (b.archived ? 1 : 0)) return (a.archived ? 1 : 0) - (b.archived ? 1 : 0);
      if ((b.pinned ? 1 : 0) !== (a.pinned ? 1 : 0)) return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    });
    if (!q) return sorted;
    const tokens = q.split(/\s+/).filter(Boolean);
    return sorted.filter((tp) => {
      const hay = [tp.id, tp.title, tp.query_prompt, ...(tp.tags || [])].join(' ').toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [topics, query]);

  const showNewAction = Boolean(onStartResearchQuery && query.trim().length > 0);
  const totalCount = filtered.length + (showNewAction ? 1 : 0);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, totalCount]);

  const confirm = (idx: number) => {
    if (idx < filtered.length) {
      const tp = filtered[idx];
      if (tp) {
        onSelectTopic(tp.id);
        onClose();
      }
      return;
    }
    if (showNewAction && onStartResearchQuery) {
      onStartResearchQuery(query.trim());
      onClose();
    }
  };

  const activeDomId =
    selectedIdx < filtered.length
      ? `palette-res-${filtered[selectedIdx]?.id}`
      : showNewAction
        ? 'palette-res-new'
        : undefined;

  return (
    <PaletteFrame
      ariaLabel="Research topics"
      listId="niu-research-topics-list"
      listAriaLabel="Saved research topics"
      inputAriaLabel="Filter saved research topics"
      placeholder="Filter saved research topics by title, ID, or tag..."
      leading={
        <span
          className="px-1.5 py-0.5 rounded font-mono text-xs font-bold shrink-0 inline-flex items-center"
          style={{ backgroundColor: `${t.purple}22`, color: t.purple, border: `1px solid ${t.purple}55` }}
        >
          <FlaskConical className="w-3.5 h-3.5" />
        </span>
      }
      trailing={
        <span className="text-[10.5px] font-mono shrink-0" style={{ color: t.textMuted }}>
          {filtered.length} topic{filtered.length === 1 ? '' : 's'}
        </span>
      }
      query={query}
      onQueryChange={onQueryChange}
      itemCount={totalCount}
      selectedIdx={selectedIdx}
      onSelectedIdxChange={setSelectedIdx}
      activeDescendantId={activeDomId}
      onConfirm={(idx) => confirm(idx)}
      onExtraKeyDown={(e) => {
        if (e.key === 'Backspace' && query === '') {
          e.preventDefault();
          onReturnToCommands();
        }
      }}
      onClose={onClose}
      wide
      footerLeft="↑↓ navigate · ↵ open topic · backspace commands · esc close"
      footerRight="/research ls"
      t={t}
    >
      {totalCount === 0 ? (
        <div className="px-3 py-6 text-center text-xs font-mono" style={{ color: t.textMuted }}>
          No saved research topics yet.
        </div>
      ) : (
        <>
          {filtered.map((tp, idx) => {
            const selected = idx === selectedIdx;
            const rel = formatRelativeShort(tp.last_refreshed_at || tp.updated_at);
            return (
              <button
                key={tp.id}
                id={`palette-res-${tp.id}`}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => confirm(idx)}
                className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 text-xs transition-colors"
                style={{
                  backgroundColor: selected ? t.bgElevated : 'transparent',
                  border: `1px solid ${selected ? t.blue : 'transparent'}`,
                }}
              >
                <span className="w-3 shrink-0 flex items-center justify-center" style={{ color: t.blue }}>
                  {selected && <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <span className="font-mono text-[11px] shrink-0" style={{ color: t.cyan }}>
                  {tp.id}
                </span>
                {Boolean(tp.pinned) && !tp.archived && (
                  <Pin className="w-3 h-3 shrink-0" style={{ color: t.yellow }} />
                )}
                <span
                  className="truncate flex-1 font-medium"
                  style={{ color: selected ? t.textPrimary : t.textSecondary }}
                >
                  {tp.title}
                </span>
                {Boolean(tp.tracking_enabled) && (
                  <span
                    className="text-[9.5px] font-mono px-1.5 py-0.5 rounded shrink-0"
                    style={{ backgroundColor: `${t.purple}22`, color: t.purple }}
                  >
                    Tracked
                  </span>
                )}
                {Boolean(tp.archived) && (
                  <span
                    className="text-[9.5px] font-mono px-1.5 py-0.5 rounded shrink-0"
                    style={{ backgroundColor: `${t.textMuted}22`, color: t.textMuted }}
                  >
                    Archived
                  </span>
                )}
                {rel && (
                  <span className="text-[10.5px] font-mono shrink-0" style={{ color: t.textMuted }}>
                    {tp.last_refreshed_at ? 'refreshed ' : ''}
                    <LiveText read={() => formatRelativeShort(tp.last_refreshed_at || tp.updated_at)} />
                  </span>
                )}
              </button>
            );
          })}
          {showNewAction && (
            <button
              id="palette-res-new"
              type="button"
              role="option"
              aria-selected={selectedIdx === filtered.length}
              onMouseEnter={() => setSelectedIdx(filtered.length)}
              onClick={() => confirm(filtered.length)}
              className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 text-xs transition-colors"
              style={{
                backgroundColor: selectedIdx === filtered.length ? t.bgElevated : 'transparent',
                border: `1px solid ${selectedIdx === filtered.length ? t.blue : 'transparent'}`,
              }}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
              <span className="font-mono font-semibold truncate flex-1" style={{ color: t.purple }}>
                Research: &ldquo;{query.trim()}&rdquo;
              </span>
              <span className="text-[10.5px] shrink-0" style={{ color: t.textMuted }}>
                New ephemeral query
              </span>
            </button>
          )}
        </>
      )}
    </PaletteFrame>
  );
}

export function CommandPalette({
  mode,
  onModeChange,
  domain,
  sessionId,
  query,
  onQueryChange,
  commands,
  vaultNotes,
  researchTopics = [],
  onSelectResearchTopic,
  onStartResearchQuery,
  onOpenNote,
  onEditNote,
  onClose,
  t,
}: CommandPaletteProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, commands.length, mode]);

  if (mode === 'bookmarks') {
    return (
      <BookmarksPaletteList
        domain={domain}
        vaultNotes={vaultNotes}
        query={query}
        onQueryChange={onQueryChange}
        onModeChange={onModeChange}
        onOpenNote={onOpenNote}
        onEditNote={onEditNote}
        onClose={onClose}
        t={t}
      />
    );
  }

  if (mode === 'notes') {
    return (
      <NoteSearchList
        domain={domain}
        sessionId={sessionId}
        query={query}
        onQueryChange={onQueryChange}
        onReturnToCommands={() => {
          onModeChange('commands');
          onQueryChange('');
        }}
        onOpenNote={onOpenNote}
        onEditNote={onEditNote}
        onClose={onClose}
        t={t}
      />
    );
  }

  if (mode === 'research') {
    return (
      <ResearchTopicsPaletteList
        topics={researchTopics}
        query={query}
        onQueryChange={onQueryChange}
        onReturnToCommands={() => {
          onModeChange('commands');
          onQueryChange('');
        }}
        onSelectTopic={(id) => onSelectResearchTopic?.(id)}
        onStartResearchQuery={onStartResearchQuery}
        onClose={onClose}
        t={t}
      />
    );
  }

  const execute = (cmd?: PaletteCommand) => {
    if (!cmd) return;
    cmd.run();
    if (!cmd.keepOpen) onClose();
  };

  const activeCmd = commands[selectedIdx];

  return (
    <PaletteFrame
      ariaLabel="Command palette"
      listId="niu-command-palette-list"
      listAriaLabel="Commands"
      inputAriaLabel="Filter commands"
      placeholder="Type a command or shorthand (/v t, /v st, /s n, /spawn)..."
      leading={<Command className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />}
      query={query}
      onQueryChange={value => {
        if (mode === 'commands' && value === '*') {
          onModeChange('bookmarks');
          onQueryChange('');
        } else {
          onQueryChange(value);
        }
      }}
      itemCount={commands.length}
      selectedIdx={selectedIdx}
      onSelectedIdxChange={setSelectedIdx}
      activeDescendantId={activeCmd ? `palette-cmd-${activeCmd.id}` : undefined}
      onConfirm={(idx) => execute(commands[idx] || commands[0])}
      onClose={onClose}
      footerLeft="> ADE · ? quick note · * bookmarks · # notes · ↑↓ navigate · ↵ run · esc close"
      footerRight={`${commands.length} command${commands.length === 1 ? '' : 's'}`}
      t={t}
    >
      {commands.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs font-mono" style={{ color: t.textMuted }}>
          No matching commands for &ldquo;{query}&rdquo;
        </div>
      ) : (
        commands.map((cmd, idx) => {
          const selected = idx === selectedIdx;
          return (
            <button
              key={cmd.id}
              id={`palette-cmd-${cmd.id}`}
              type="button"
              role="option"
              aria-selected={selected}
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => execute(cmd)}
              className="w-full px-3 py-2 rounded-lg text-left flex items-center justify-between gap-3 text-xs transition-colors"
              style={{
                backgroundColor: selected ? t.bgElevated : 'transparent',
                border: `1px solid ${selected ? t.blue : 'transparent'}`,
              }}
            >
              <span className="font-mono font-semibold shrink-0" style={{ color: selected ? t.blue : t.cyan }}>
                {cmd.label}
              </span>
              <span className="text-[11px] truncate flex-1 text-right" style={{ color: t.textSecondary }}>
                {cmd.desc}
              </span>
              {selected && <CornerDownLeft className="w-3 h-3 shrink-0" style={{ color: t.blue }} />}
            </button>
          );
        })
      )}
    </PaletteFrame>
  );
}
