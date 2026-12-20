const presets = ['single', 'split-h', 'split-v', 'lead-stack', 'grid-2x2'] as const;
export type PtyPreset = typeof presets[number];
export type PtyDirection = 'row' | 'column';
export interface PtyLeaf { terminal: string; title?: string; weight?: number }
export interface PtySplit { type: PtyDirection; children: PtyNode[]; weight?: number }
export type PtyNode = PtyLeaf | PtySplit;
export interface PtySessionTab {
  id: string;
  name: string;
  preset: PtyPreset | 'custom';
  root: PtyNode;
}
export interface PtySession {
  id: string;
  name: string;
  slug: string;
  cwd: string;
  preset: PtyPreset;
  tabs: PtySessionTab[];
}
export interface PtyDocument { v: 1; sessions: PtySession[] }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function unique(value: unknown, seen: Set<string>) {
  if (!text(value) || seen.has(value)) return false;
  seen.add(value);
  return true;
}

function weightOk(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function directionOk(value: unknown) {
  return value === 'row' || value === 'column';
}

export function validate(root: unknown, expected?: readonly string[]): root is PtyNode {
  const seen = new Set<string>();
  const nodes = new Set<object>();
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (!record(node) || nodes.has(node)) return false;
    nodes.add(node);
    if (node.weight !== undefined && !weightOk(node.weight)) return false;
    if ('terminal' in node) {
      if ('children' in node || 'type' in node || !unique(node.terminal, seen)) return false;
      if (node.title !== undefined && typeof node.title !== 'string') return false;
    } else {
      if (!directionOk(node.type) || !Array.isArray(node.children) || node.children.length < 2) return false;
      for (const child of node.children) pending.push(child);
    }
  }
  return !expected || (seen.size === expected.length && expected.every(id => seen.delete(id)));
}

export function validateDocument(value: unknown): value is PtyDocument {
  if (!record(value) || value.v !== 1 || !Array.isArray(value.sessions)) return false;
  const sessions = new Set<string>();
  const tabs = new Set<string>();
  const terminals = new Set<string>();
  const preset = (p: unknown) => presets.some(id => id === p);
  for (const session of value.sessions) {
    if (!record(session) || !unique(session.id, sessions) || !text(session.name) ||
        !text(session.slug) || !text(session.cwd) || !preset(session.preset) ||
        !Array.isArray(session.tabs) || !session.tabs.length) return false;
    for (const tab of session.tabs) {
      if (!record(tab) || !unique(tab.id, tabs) || !text(tab.name) ||
          !(tab.preset === 'custom' || preset(tab.preset)) || !validate(tab.root)) return false;
      for (const leaf of leaves(tab.root)) if (!unique(leaf.terminal, terminals)) return false;
    }
  }
  return true;
}

function leaves(root: PtyNode): PtyLeaf[] {
  const result: PtyLeaf[] = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if ('terminal' in node) result.push(node);
    else for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
  return result;
}

// Weight belongs to the slot in the parent, not to its occupant.
function weighted(node: PtyNode, weight?: number): PtyNode {
  const copy = { ...node };
  if (weight === undefined) delete copy.weight;
  else copy.weight = weight;
  return copy;
}

function edit(root: PtyNode, terminal: string, replace: (leaf: PtyLeaf) => PtyNode | null): PtyNode | null {
  if ('terminal' in root) return root.terminal === terminal ? replace(root) : root;
  const children = root.children.map(child => edit(child, terminal, replace))
    .filter((child): child is PtyNode => child !== null);
  return children.length === 1 ? weighted(children[0], root.weight) : { ...root, children };
}

export function split(root: PtyNode, beside: string, pane: PtyLeaf, direction: PtyDirection): PtyNode {
  if (!directionOk(direction) || !('terminal' in pane) || !validate(pane)) throw new Error('Invalid split');
  const all = leaves(root);
  if (!all.some(p => p.terminal === beside)) throw new Error('Unknown split target');
  if (all.some(p => p.terminal === pane.terminal)) throw new Error('Duplicate terminal');
  return edit(root, beside, leaf => weighted({
    type: direction, children: [weighted(leaf), weighted(pane)],
  }, leaf.weight))!;
}

export function close(root: PtyNode, terminal: string): PtyNode | null {
  return edit(root, terminal, () => null);
}

// Pass the same root for an in-tab move, or null for a new tab.
export function move(source: PtyNode, terminal: string, destination: PtyNode | null,
                     beside?: string, direction: PtyDirection = 'row') {
  const pane = leaves(source).find(p => p.terminal === terminal);
  if (!pane) throw new Error('Unknown terminal');
  const remaining = close(source, terminal);
  const target = destination === source ? remaining : destination;
  const next = target ? split(target, beside ?? leaves(target).at(-1)!.terminal, pane, direction) : weighted(pane);
  return { source: destination === source ? next : remaining, destination: next };
}

// Path is a sequence of child indices to the split. [] selects the root.
export function resize(root: PtyNode, path: readonly number[], weights: readonly number[]): PtyNode {
  if ('terminal' in root) throw new Error('Expected split');
  if (!path.length) {
    if (weights.length !== root.children.length || !Array.from(weights).every(weightOk)) {
      throw new Error('Invalid split weights');
    }
    return { ...root, children: root.children.map((child, i) => weighted(child, weights[i])) };
  }
  const [index, ...rest] = path;
  if (!Number.isInteger(index) || !root.children[index]) throw new Error('Invalid split path');
  const children = root.children.slice();
  children[index] = resize(children[index], rest, weights);
  return { ...root, children };
}

function group(type: PtyDirection, children: PtyNode[]): PtyNode {
  return children.length === 1 ? children[0] : { type, children };
}

export function presetToTree(preset: PtyPreset, root: PtyNode): PtyNode {
  if (preset === 'single' || 'terminal' in root) return root;
  const panes = leaves(root).map(p => weighted(p));
  switch (preset) {
    case 'split-h': return group('row', panes);
    case 'split-v': return group('column', panes);
    case 'lead-stack':
      return group('row', [weighted(panes[0], 57), weighted(group('column', panes.slice(1)), 43)]);
    case 'grid-2x2': {
      const rows = [];
      for (let i = 0; i < panes.length; i += 2) rows.push(group('row', panes.slice(i, i + 2)));
      return group('column', rows);
    }
  }
}
