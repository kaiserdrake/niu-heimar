import { useEffect, useState } from 'react';
import { Command, CornerDownLeft } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';
import { NoteSearchList } from './NoteSearchList';
import { PaletteFrame } from './PaletteFrame';

export type PaletteMode = 'commands' | 'notes';

export interface PaletteCommand {
  id: string;
  label: string;
  desc: string;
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
  onOpenNote: (noteId: string, line?: number) => void;
  onEditNote: (noteId: string) => void;
  onClose: () => void;
  t: ThemeTokens;
}

export function CommandPalette({
  mode,
  onModeChange,
  domain,
  sessionId,
  query,
  onQueryChange,
  commands,
  onOpenNote,
  onEditNote,
  onClose,
  t,
}: CommandPaletteProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, commands.length, mode]);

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
      onQueryChange={onQueryChange}
      itemCount={commands.length}
      selectedIdx={selectedIdx}
      onSelectedIdxChange={setSelectedIdx}
      activeDescendantId={activeCmd ? `palette-cmd-${activeCmd.id}` : undefined}
      onConfirm={(idx) => execute(commands[idx] || commands[0])}
      onClose={onClose}
      footerLeft="> ADE · ? bookmark · # notes · ↑↓ navigate · ↵ run · esc close"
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
