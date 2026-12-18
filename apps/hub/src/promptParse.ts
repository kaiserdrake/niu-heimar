export interface ParsedPromptOption {
  id: string;
  keyHint: string;
  label: string;
  keys: string[];
  kind: 'approve' | 'deny' | 'neutral';
  /** Label asks for typed text: the agent opens an inline input once the key is pressed. */
  freeText?: true;
}

export function classifyOptionKind(label: string): 'approve' | 'deny' | 'neutral' {
  const lower = label.toLowerCase();
  if (/^(no\b|deny|reject|cancel|decline|abort|skip|esc\b)/.test(lower) || /\b(deny|decline|cancel|reject)\b/.test(lower)) {
    return 'deny';
  }
  if (/^(yes\b|allow|approve|accept|confirm|continue|ok\b|run\b)/.test(lower) || /\b(allow|approve)\b/.test(lower)) {
    return 'approve';
  }
  return 'neutral';
}

/** Codex prints each choice's own shortcut, as in "Yes, proceed (y)"; other menus take the number. */
const FREE_TEXT_RE = /type something|something else|^other\b|tell .* (what|how)|chat about this|\bcustom\b|write (your|a)\b/i;

export function isFreeTextLabel(label: string): boolean {
  return FREE_TEXT_RE.test(label.trim());
}

function menuKey(label: string, digit: string): string {
  const shortcut = /\((y|a|p|d|n|esc)\)\s*$/i.exec(label)?.[1].toLowerCase();
  return shortcut === 'esc' ? 'Escape' : (shortcut ?? digit);
}

const footerRe = /^(?:Esc to cancel|↑↓ to navigate|Enter to confirm|Use arrow keys)/i;
const cursorRe = /^(\s*)[❯>›]\s+(.+?)\s*$/;

export function parseBlockedTerminalPrompt(
  rawText: string,
  statusSummary: string
): { title: string; preview: string; options: ParsedPromptOption[] } {
  // Blank lines and borders separate menus from surrounding paragraphs.
  const tailLines = rawText.trimEnd().split(/\r\n?|\n/).slice(-30)
    .map((l) => /^[─━═╭╰╯╮┌┐└┘│\s]+$/.test(l) ? '' : l.trimEnd());
  const options: ParsedPromptOption[] = [];
  const optionLineIndices = new Set<number>();

  // Detect numbered menu options used by Claude Code & agy (e.g. "❯ 1. Yes", "  2. Allow always", "[1] ...")
  const numRe = /^\s*(?:[❯>›●•*]\s*)?(?:\[?([1-9])\]?[\.\)\]]\s+)(.+?)\s*$/;
  tailLines.forEach((line, idx) => {
    const m = numRe.exec(line);
    if (!m) return;
    const digit = m[1];
    const label = m[2].replace(/\s{2,}/g, ' ').trim();
    if (!label || label.length > 140) return;
    // Avoid duplicates if wrapped output repeats earlier menus — keep the latest menu at the bottom
    if (digit === '1' && options.length > 0) {
      options.length = 0;
      optionLineIndices.clear();
    }
    if (!options.some((o) => o.keyHint === digit)) {
      optionLineIndices.add(idx);
      const key = menuKey(label, digit);
      options.push({
        id: `opt-${digit}`,
        keyHint: digit,
        label,
        keys: [key],
        kind: classifyOptionKind(label),
        // Escape cancels the dialog rather than opening an input, so it stays a plain button.
        ...(key !== 'Escape' && isFreeTextLabel(label) ? { freeText: true as const } : {}),
      });
    }
  });

  if (options.length === 0) {
    const isLabel = (s: string) => s.length > 0 && s.length <= 80
      && !/https?:\/\/|www\./i.test(s) && !footerRe.test(s);
    for (let cursor = tailLines.length - 1; cursor >= 0; cursor--) {
      const match = cursorRe.exec(tailLines[cursor]);
      if (!match || !isLabel(match[2])) continue;
      const indent = tailLines[cursor].length - match[2].length;
      const sibling = (line?: string) => line && line.length - line.trimStart().length === indent
        && !cursorRe.test(line) && isLabel(line.trim());
      let start = cursor;
      let end = cursor;
      while (sibling(tailLines[start - 1])) start--;
      while (sibling(tailLines[end + 1])) end++;
      if (start === end) break;
      for (let i = start; i <= end; i++) {
        const label = i === cursor ? match[2] : tailLines[i].trim();
        const steps = Math.abs(i - cursor);
        optionLineIndices.add(i);
        options.push({
          id: `opt-${i - start + 1}`,
          label,
          kind: classifyOptionKind(label),
          keyHint: (i < cursor ? '↑' : '↓').repeat(steps) + '↵',
          keys: [...Array(steps).fill(i < cursor ? 'Up' : 'Down'), 'Enter'],
        });
      }
      break;
    }
  }

  // Fallback for [y/N] / (y/n) or generic approval prompts
  if (options.length === 0) {
    const joined = tailLines.filter(Boolean).slice(-8).join('\n');
    if (/\[y\/n\]|\(y\/n\)|\[Y\/n\]|\[y\/N\]/i.test(joined)) {
      options.push(
        { id: 'opt-yes', keyHint: 'y', label: 'Yes', keys: ['y', 'Enter'], kind: 'approve' },
        { id: 'opt-no', keyHint: 'n', label: 'No', keys: ['n', 'Enter'], kind: 'deny' }
      );
    } else {
      options.push(
        { id: 'opt-approve', keyHint: '↵', label: 'Approve / Continue', keys: ['Enter'], kind: 'approve' },
        { id: 'opt-deny', keyHint: 'Esc', label: 'Deny / Cancel', keys: ['Escape'], kind: 'deny' }
      );
    }
  }

  const contextLines = tailLines
    .filter((l, idx) => l && !optionLineIndices.has(idx) && !footerRe.test(l.trimStart()))
    .slice(-8);

  const title =
    statusSummary ||
    contextLines.find((l) => /\?$|approve|allow|confirm|select|choose|permission/i.test(l))?.trim() ||
    'Action required';

  return {
    title: title.slice(0, 160),
    preview: contextLines.join('\n').slice(0, 1200),
    options,
  };
}

