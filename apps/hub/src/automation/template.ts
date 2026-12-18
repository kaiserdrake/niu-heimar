export interface TemplateContext {
  now?: Date;
  timezone?: string;
  automation?: object;
  run?: object;
  steps?: Record<string, unknown>;
}

export const MAX_TEMPLATE_BYTES = 512 * 1024;

type Node = string | { kind: 'if' | 'each' | 'var'; path: string; body: Node[]; fallback: Node[] };

function parse(source: string): Node[] {
  const root: Node[] = [];
  let current = root;
  const stack: Array<{ parent: Node[]; block: Exclude<Node, string> }> = [];
  let offset = 0;
  for (const token of source.matchAll(/{{([^{}]*)}}/g)) {
    if (token.index! > offset) current.push(source.slice(offset, token.index));
    offset = token.index! + token[0].length;
    const tag = token[1].trim();
    const top = stack.at(-1);
    if (tag === 'else') {
      if (!top || current === top.block.fallback) throw new Error('Unexpected else');
      current = top.block.fallback;
    } else if (tag.startsWith('/')) {
      if (!top || tag.slice(1) !== top.block.kind) throw new Error('Mismatched template block');
      current = top.parent;
      stack.pop();
    } else {
      const match = /^(?:#(if|each)\s+)?([\w-]+(?:\.[\w-]+)*)$/.exec(tag);
      if (!match) throw new Error('Invalid template expression');
      const block: Exclude<Node, string> = {
        kind: match[1] === 'each' ? 'each' : match[1] === 'if' ? 'if' : 'var',
        path: match[2], body: [], fallback: [],
      };
      current.push(block);
      if (block.kind !== 'var') {
        if (stack.length >= 32) throw new Error('Template nesting too deep');
        stack.push({ parent: current, block });
        current = block.body;
      }
    }
  }
  if (stack.length) throw new Error('Unclosed template block');
  root.push(source.slice(offset));
  return root;
}

function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || ['__proto__', 'prototype', 'constructor'].includes(key)) return;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

export function renderTemplate(source: string, context: TemplateContext = {}) {
  const now = context.now ?? new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: context.timezone === 'local' ? undefined : context.timezone,
    weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).formatToParts(now);
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const roots = {
    date: `${p.year}-${p.month}-${p.day}`, datetime: now.toISOString(),
    weekday: p.weekday, time: `${p.hour}:${p.minute}`,
    automation: context.automation, run: context.run, steps: context.steps,
  };
  const warnings = new Set<string>();
  const chunks: string[] = [];
  let bytes = 0;
  let work = 0;
  function append(text: string) {
    bytes += Buffer.byteLength(text);
    if (bytes > MAX_TEMPLATE_BYTES) throw new Error('Rendered template exceeds 512 KiB');
    if (text) chunks.push(text);
  }
  function render(nodes: Node[], item?: unknown) {
    if (++work > 1000000) throw new Error('Template iteration limit exceeded');
    for (const node of nodes) {
      if (typeof node === 'string') {
        append(node);
        continue;
      }
      const [first, ...rest] = node.path.split('.');
      let value = first === 'this' ? item : own(Object.hasOwn(roots, first) ? roots : item, first);
      for (const key of rest) value = own(value, key);
      if (value === undefined) warnings.add(`Missing variable: ${node.path}`);
      if (node.kind === 'each') {
        if (Array.isArray(value) && value.length) {
          for (let i = 0; i < value.length; i++) render(node.body, own(value, String(i)));
        } else render(node.fallback, item);
      } else if (node.kind === 'if') {
        render(value && (!Array.isArray(value) || value.length) ? node.body : node.fallback, item);
      } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        append(String(value));
      }
    }
  }
  render(parse(source));
  return { text: chunks.join(''), warnings: [...warnings] };
}
