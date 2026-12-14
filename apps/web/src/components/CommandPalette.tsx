import { useEffect, useRef, useState } from 'react';
import { Command, CornerDownLeft } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import { Modal } from './Modal';

export interface PaletteCommand {
  id: string;
  label: string;
  desc: string;
  run: () => unknown;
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
  query: string;
  onQueryChange: (query: string) => void;
  /** Already filtered by `query`. */
  commands: PaletteCommand[];
  onClose: () => void;
  t: ThemeTokens;
}

export function CommandPalette({ query, onQueryChange, commands, onClose, t }: CommandPaletteProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, commands.length]);

  useEffect(() => {
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  const execute = (cmd?: PaletteCommand) => {
    if (!cmd) return;
    cmd.run();
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (commands.length > 0) setSelectedIdx((i) => (i + 1) % commands.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commands.length > 0) setSelectedIdx((i) => (i - 1 + commands.length) % commands.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSelectedIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (commands.length > 0) setSelectedIdx(commands.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(commands[selectedIdx] || commands[0]);
    }
  };

  const activeCmd = commands[selectedIdx];

  return (
    <Modal onClose={onClose} ariaLabel="Command palette" align="top">
      <div
        className="w-full max-w-lg rounded-xl overflow-hidden shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="p-3 flex items-center gap-2.5" style={{ borderBottom: `1px solid ${t.border}` }}>
          <Command className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="niu-command-palette-list"
            aria-activedescendant={activeCmd ? `palette-cmd-${activeCmd.id}` : undefined}
            aria-label="Filter commands"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a command or shorthand (/v t, /v st, /s n, /spawn)..."
            className="flex-1 bg-transparent outline-none font-mono text-xs niu-composer-textarea"
            style={{ color: t.textPrimary }}
          />
          <kbd
            className="hidden sm:inline-block px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
            style={{ backgroundColor: t.bgElevated, color: t.textMuted, border: `1px solid ${t.borderSubtle}` }}
          >
            ESC
          </kbd>
        </div>

        <div
          id="niu-command-palette-list"
          role="listbox"
          aria-label="Commands"
          className="max-h-72 overflow-y-auto p-1.5 space-y-0.5"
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
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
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
        </div>

        <div
          className="px-3 py-1.5 flex items-center justify-between text-[10.5px] font-mono"
          style={{ borderTop: `1px solid ${t.borderSubtle}`, color: t.textMuted, backgroundColor: t.bgMain }}
        >
          <span>&gt; ADE · ↑↓ navigate · ↵ run · esc close</span>
          <span>{commands.length} command{commands.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </Modal>
  );
}
