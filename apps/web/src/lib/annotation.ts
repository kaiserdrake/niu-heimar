import type { AgentNode } from '../types';

export const ANNOTATION_PREFIX = '[Page annotation]';

export function annotationTargets(agents: AgentNode[], sessionId: string) {
  return agents
    .filter(a => sessionId && a.session_id === sessionId && a.role !== 'orchestrator-parked')
    .map(a => ({
      herdrId: a.herdr_id,
      label: a.name ? `${a.name} · ${a.herdr_id}` : a.herdr_id,
      provider: a.provider,
      live: a.hc_state === 'live',
    }));
}

export function isAnnotationShortcut(e: Pick<KeyboardEvent,
  'key' | 'code' | 'keyCode' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat'>) {
  return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat &&
    !e.isComposing && e.keyCode !== 229 && (e.code === 'KeyA' || e.key.toLowerCase() === 'a');
}

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export type Mark = Point & { id: number; comment: string } & (
  | { kind: 'pin' }
  | ({ kind: 'box' } & Size)
);

const clamp = (n: number, max: number) => Math.max(0, Math.min(Math.round(n), max));

// All editing takes place in output pixels, independently of the CSS zoom.
export function scaledSize(width: number, height: number): Size {
  const scale = Math.min(1, 2560 / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function moveMark(mark: Mark, dx: number, dy: number, size: Size): Mark {
  return {
    ...mark,
    x: clamp(mark.x + dx, size.width - (mark.kind === 'box' ? mark.width : 1)),
    y: clamp(mark.y + dy, size.height - (mark.kind === 'box' ? mark.height : 1)),
  };
}

export function resizeMark(mark: Mark, dx: number, dy: number, size: Size): Mark {
  if (mark.kind === 'pin') return mark;
  return {
    ...mark,
    width: Math.max(1, clamp(mark.width + dx, size.width - mark.x)),
    height: Math.max(1, clamp(mark.height + dy, size.height - mark.y)),
  };
}

export function createMark(id: number, start: Point, end: Point | null, size: Size): Mark {
  const base = { id, comment: '' };
  if (!end) return moveMark({ ...base, ...start, kind: 'pin' }, 0, 0, size);
  const x = clamp(Math.min(start.x, end.x), size.width - 1);
  const y = clamp(Math.min(start.y, end.y), size.height - 1);
  return {
    ...base, kind: 'box', x, y,
    width: Math.max(1, clamp(Math.max(start.x, end.x), size.width) - x),
    height: Math.max(1, clamp(Math.max(start.y, end.y), size.height) - y),
  };
}

export function numberedMarks(marks: Mark[]) {
  return marks.map((mark, index) => ({ ...mark, number: index + 1 }));
}

export function annotationMessage(size: Size, marks: Mark[], page = '', overall = '') {
  if (!marks.length && !overall.trim()) throw new Error('Add a mark or an overall comment.');
  const lines = [
    `${ANNOTATION_PREFIX} The attached screenshot (${size.width}x${size.height} px) has ${marks.length} numbered mark${marks.length === 1 ? '' : 's'}.`,
  ];
  if (page.trim()) lines.push(`Page: ${page.trim()}`);
  if (overall.trim()) lines.push(`Overall: ${overall.trim()}`);
  if (marks.length) lines.push('');
  for (const m of numberedMarks(marks)) {
    const pos = `x=${m.x} y=${m.y}`;
    const label = m.kind === 'box' ? `Box at ${pos} w=${m.width} h=${m.height}` : `Pin at ${pos}`;
    lines.push(`${m.number}. ${label}: ${m.comment.trim() || '(no comment)'}`);
  }
  return lines.join('\n');
}

export function onBoxBorder(mark: Mark, point: Point, tolerance: number) {
  if (mark.kind !== 'box') return false;
  const dx = Math.min(point.x - mark.x, mark.x + mark.width - point.x);
  const dy = Math.min(point.y - mark.y, mark.y + mark.height - point.y);
  return Math.abs(Math.min(dx, dy)) <= tolerance;
}
