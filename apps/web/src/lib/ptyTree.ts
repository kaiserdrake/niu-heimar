import type { PtyDirection, PtyLeaf, PtyNode, PtyPreset, PtySessionTab, PtySplit, PtyTerminal } from './ptyApi';

export const PTY_PRESET_CYCLE: readonly PtyPreset[] = ['single', 'split-h', 'split-v', 'lead-stack', 'grid-2x2'];

export function isPtyLeaf(node: PtyNode): node is PtyLeaf {
  return 'terminal' in node;
}

export function isPtySplit(node: PtyNode): node is PtySplit {
  return !('terminal' in node);
}

/** Collect all terminal leaves in visual (depth-first left-to-right / top-to-bottom) order. */
export function collectLeaves(root: PtyNode): PtyLeaf[] {
  const result: PtyLeaf[] = [];
  const stack: PtyNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (isPtyLeaf(node)) {
      result.push(node);
    } else {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }
  return result;
}

export function findLeaf(root: PtyNode, address: string): PtyLeaf | null {
  if (isPtyLeaf(root)) return root.terminal === address ? root : null;
  for (const child of root.children) {
    const found = findLeaf(child, address);
    if (found) return found;
  }
  return null;
}

export function subtreeContains(node: PtyNode, address: string): boolean {
  if (isPtyLeaf(node)) return node.terminal === address;
  return node.children.some((c) => subtreeContains(c, address));
}

/** Normalize child weights to percentages summing to 100. */
export function getChildWeights(children: readonly PtyNode[]): number[] {
  if (children.length === 0) return [];
  const raw = children.map((c) => (typeof c.weight === 'number' && Number.isFinite(c.weight) && c.weight > 0 ? c.weight : 1));
  const total = raw.reduce((a, b) => a + b, 0);
  if (total <= 0) return children.map(() => 100 / children.length);
  return raw.map((w) => (w / total) * 100);
}

/** Apply a resize to a local copy of the split tree (for smooth drag previews). */
export function applyLocalResize(root: PtyNode, path: readonly number[], weights: readonly number[]): PtyNode {
  if (isPtyLeaf(root)) return root;
  if (path.length === 0) {
    if (weights.length !== root.children.length) return root;
    return {
      ...root,
      children: root.children.map((child, idx) => ({ ...child, weight: weights[idx] })),
    };
  }
  const [index, ...rest] = path;
  if (index < 0 || index >= root.children.length) return root;
  const children = root.children.slice();
  children[index] = applyLocalResize(children[index], rest, weights);
  return { ...root, children };
}

export interface LeafRect {
  terminal: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Compute normalized [0..1] bounding rectangles for every leaf in the split tree. */
export function computeLeafRects(root: PtyNode, x = 0, y = 0, w = 1, h = 1): LeafRect[] {
  if (isPtyLeaf(root)) return [{ terminal: root.terminal, x, y, w, h }];
  const weights = getChildWeights(root.children);
  const out: LeafRect[] = [];
  let cursor = root.type === 'row' ? x : y;
  for (let i = 0; i < root.children.length; i++) {
    const frac = weights[i] / 100;
    if (root.type === 'row') {
      const cw = w * frac;
      out.push(...computeLeafRects(root.children[i], cursor, y, cw, h));
      cursor += cw;
    } else {
      const ch = h * frac;
      out.push(...computeLeafRects(root.children[i], x, cursor, w, ch));
      cursor += ch;
    }
  }
  return out;
}

/** Find the best adjacent pane in the requested cardinal direction. */
export function findSpatialNeighbor(
  root: PtyNode,
  currentAddress: string,
  dir: 'left' | 'right' | 'up' | 'down'
): string | null {
  const rects = computeLeafRects(root);
  const cur = rects.find((r) => r.terminal === currentAddress);
  if (!cur) return null;

  const curCx = cur.x + cur.w / 2;
  const curCy = cur.y + cur.h / 2;
  const eps = 1e-4;

  let best: { terminal: string; score: number } | null = null;
  for (const r of rects) {
    if (r.terminal === currentAddress) continue;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;

    let primaryDist: number;
    let overlap: number;
    let orthoDist: number;

    if (dir === 'left') {
      if (r.x + r.w > cur.x + eps) continue;
      primaryDist = cur.x - (r.x + r.w);
      overlap = Math.min(cur.y + cur.h, r.y + r.h) - Math.max(cur.y, r.y);
      orthoDist = Math.abs(cy - curCy);
    } else if (dir === 'right') {
      if (r.x < cur.x + cur.w - eps) continue;
      primaryDist = r.x - (cur.x + cur.w);
      overlap = Math.min(cur.y + cur.h, r.y + r.h) - Math.max(cur.y, r.y);
      orthoDist = Math.abs(cy - curCy);
    } else if (dir === 'up') {
      if (r.y + r.h > cur.y + eps) continue;
      primaryDist = cur.y - (r.y + r.h);
      overlap = Math.min(cur.x + cur.w, r.x + r.w) - Math.max(cur.x, r.x);
      orthoDist = Math.abs(cx - curCx);
    } else {
      if (r.y < cur.y + cur.h - eps) continue;
      primaryDist = r.y - (cur.y + cur.h);
      overlap = Math.min(cur.x + cur.w, r.x + r.w) - Math.max(cur.x, r.x);
      orthoDist = Math.abs(cx - curCx);
    }

    // Strongly prefer panes that share an edge (positive overlap) and are closest.
    const overlapPenalty = overlap > eps ? 0 : 10;
    const score = overlapPenalty + primaryDist * 4 + orthoDist;
    if (!best || score < best.score) {
      best = { terminal: r.terminal, score };
    }
  }
  return best?.terminal ?? null;
}

/** Find the nearest ancestor split along the requested axis and return updated weights for keyboard resize. */
export function findResizeTarget(
  root: PtyNode,
  address: string,
  dir: 'left' | 'right' | 'up' | 'down',
  stepPct = 5
): { path: number[]; weights: number[] } | null {
  const targetAxis: PtyDirection = dir === 'left' || dir === 'right' ? 'row' : 'column';
  const growForward = dir === 'right' || dir === 'down';

  // Build ancestor chain from root down to the leaf.
  const chain: Array<{ split: PtySplit; path: number[]; childIndex: number }> = [];
  const walk = (node: PtyNode, path: number[]): boolean => {
    if (isPtyLeaf(node)) return node.terminal === address;
    for (let i = 0; i < node.children.length; i++) {
      if (walk(node.children[i], [...path, i])) {
        chain.push({ split: node, path, childIndex: i });
        return true;
      }
    }
    return false;
  };
  if (!walk(root, [])) return null;

  // `chain` is bottom-up (nearest ancestor first).
  for (const entry of chain) {
    if (entry.split.type !== targetAxis) continue;
    const weights = getChildWeights(entry.split.children);
    const idx = entry.childIndex;
    const hasNext = idx < weights.length - 1;
    const hasPrev = idx > 0;
    if (!hasNext && !hasPrev) continue;

    const next = weights.slice();
    const minWeight = 10;
    if (hasNext) {
      const delta = growForward ? stepPct : -stepPct;
      const clamped = Math.max(minWeight - next[idx], Math.min(next[idx + 1] - minWeight, delta));
      if (Math.abs(clamped) < 0.1) continue;
      next[idx] = Math.round((next[idx] + clamped) * 10) / 10;
      next[idx + 1] = Math.round((next[idx + 1] - clamped) * 10) / 10;
    } else {
      // Last child: left/up grows it by taking from previous; right/down shrinks it.
      const delta = growForward ? -stepPct : stepPct;
      const clamped = Math.max(minWeight - next[idx], Math.min(next[idx - 1] - minWeight, delta));
      if (Math.abs(clamped) < 0.1) continue;
      next[idx] = Math.round((next[idx] + clamped) * 10) / 10;
      next[idx - 1] = Math.round((next[idx - 1] - clamped) * 10) / 10;
    }
    return { path: entry.path, weights: next };
  }
  return null;
}

const INTERACTIVE_SHELLS = new Set([
  'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'nu', 'pwsh', 'ash',
]);

/** Only a known bare shell may bypass the close confirmation. */
export function hasRunningProgram(terminal: PtyTerminal | undefined): boolean {
  const { name, argv } = terminal?.foreground ?? {};
  if (!name || !argv?.length) return true;
  const basename = (value: string) => value.split('/').pop()?.replace(/^-/, '') ?? '';
  const shell = basename(name);
  if (!INTERACTIVE_SHELLS.has(shell) || basename(argv[0]) !== shell) return true;
  // Allow only interactive/login flags. Scripts, -c (including -lc), and
  // unfamiliar options all require confirmation.
  return argv.slice(1).some((arg) => !/^-[il]+$/.test(arg) && arg !== '--login' && arg !== '--interactive');
}

/** Human-readable label for a terminal leaf. */
export function terminalDisplayTitle(leaf: PtyLeaf, terminal?: PtyTerminal): string {
  return (
    leaf.title?.trim() ||
    terminal?.foreground?.name?.trim() ||
    terminal?.title?.trim() ||
    terminal?.name?.trim() ||
    leaf.terminal
  );
}

/** Build the single-terminal `hc attach` command. */
export function buildAttachCommand(address: string): string {
  return `hc attach ${address}`;
}

function shellSingleQuote(value: string): string {
  if (/^[\w./:@-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function firstLeafAddress(node: PtyNode): string {
  return isPtyLeaf(node) ? node.terminal : firstLeafAddress(node.children[0]);
}

/**
 * Build a one-shot tmux command that reproduces a tab's split tree using `hc attach --history 2000`.
 * Matches §3.5 of the PTY proposal.
 */
export function buildTmuxLayoutCommand(tab: PtySessionTab): string {
  const firstAddr = firstLeafAddress(tab.root);
  const parts: string[] = [
    `tmux new-window -n ${shellSingleQuote(tab.name)} 'hc attach --history 2000 ${firstAddr}'`,
  ];

  const emitSplits = (node: PtyNode) => {
    if (isPtyLeaf(node)) return;
    const weights = getChildWeights(node.children);
    const flag = node.type === 'row' ? '-h' : '-v';
    const backDir = node.type === 'row' ? '-L' : '-U';

    // Split children[1..n-1] off the current pane first so top-level splits span the full dimension.
    for (let i = 1; i < node.children.length; i++) {
      const rem = weights.slice(i).reduce((a, b) => a + b, 0);
      const prevRem = weights.slice(i - 1).reduce((a, b) => a + b, 0);
      const pct = Math.max(1, Math.min(99, Math.round((rem / prevRem) * 100)));
      const sizeArg = pct === 50 ? '' : ` -l ${pct}%`;
      const addr = firstLeafAddress(node.children[i]);
      parts.push(`split-window ${flag}${sizeArg} 'hc attach --history 2000 ${addr}'`);
      emitSplits(node.children[i]);
    }

    // If children[0] is itself a split, step back to it and emit its internal splits.
    if (isPtySplit(node.children[0])) {
      for (let i = 1; i < node.children.length; i++) {
        parts.push(`select-pane ${backDir}`);
      }
      emitSplits(node.children[0]);
    }
  };

  emitSplits(tab.root);
  return parts.join(' \\; \\\n  ');
}
