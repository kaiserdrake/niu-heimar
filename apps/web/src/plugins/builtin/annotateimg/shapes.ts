export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export type DrawTool = 'select' | 'pin' | 'box' | 'arrow' | 'ellipse' | 'freehand';
export type MarkKind = Exclude<DrawTool, 'select'>;
export type StrokePreset = 'thin' | 'medium' | 'thick' | 'heavy';

export interface StrokePresetOption {
  id: StrokePreset;
  label: string;
  width: number;
}

export const STROKE_PRESETS: readonly StrokePresetOption[] = [
  { id: 'thin', label: 'Thin (0.75px)', width: 0.75 },
  { id: 'medium', label: 'Medium (1.25px)', width: 1.25 },
  { id: 'thick', label: 'Thick (2px)', width: 2 },
  { id: 'heavy', label: 'Heavy (3px)', width: 3 },
];

export const COLOR_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: 'Crimson', hex: '#ef4444' },
  { label: 'Orange', hex: '#f97316' },
  { label: 'Amber', hex: '#eab308' },
  { label: 'Emerald', hex: '#22c55e' },
  { label: 'Sky', hex: '#38bdf8' },
  { label: 'Violet', hex: '#a855f7' },
  { label: 'White', hex: '#ffffff' },
  { label: 'Ink', hex: '#18181b' },
];

export interface MarkStyle {
  color: string;
  strokeWidth: number;
}

export type Mark = Point & MarkStyle & {
  id: number;
  comment: string;
} & (
  | { kind: 'pin' }
  | { kind: 'arrow'; tail: Point }
  | ({ kind: 'box' } & Size)
  | ({ kind: 'ellipse' } & Size)
  | { kind: 'freehand'; points: readonly Point[] }
);

export type NumberedMark = Mark & { number: number };

export function scaledSize(width: number, height: number, maxSide: number): Size {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { width: w, height: h };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampPoint(point: Point, size: Size): Point {
  return {
    x: Math.round(clamp(point.x, 0, Math.max(0, size.width))),
    y: Math.round(clamp(point.y, 0, Math.max(0, size.height))),
  };
}

export function nextMarkId(marks: readonly Mark[]): number {
  let max = 0;
  for (const m of marks) {
    if (m.id > max) max = m.id;
  }
  return max + 1;
}

export function numberedMarks(marks: readonly Mark[]): NumberedMark[] {
  return marks.map((m, i) => ({ ...m, number: i + 1 }));
}

export function createMarkFromDrag(
  id: number,
  kind: MarkKind,
  start: Point,
  end: Point,
  size: Size,
  style: MarkStyle,
  freehandPoints?: readonly Point[],
): Mark {
  const a = clampPoint(start, size);
  const b = clampPoint(end, size);
  if (kind === 'pin') {
    return { id, kind: 'pin', x: b.x, y: b.y, comment: '', ...style };
  }
  if (kind === 'arrow') {
    return { id, kind: 'arrow', x: b.x, y: b.y, tail: a, comment: '', ...style };
  }
  if (kind === 'freehand') {
    const pts = (freehandPoints && freehandPoints.length > 0 ? freehandPoints : [a, b])
      .map(p => clampPoint(p, size));
    return { id, kind: 'freehand', x: pts[0].x, y: pts[0].y, points: pts, comment: '', ...style };
  }
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.max(4, Math.abs(b.x - a.x));
  const height = Math.max(4, Math.abs(b.y - a.y));
  return { id, kind, x, y, width, height, comment: '', ...style };
}

export function moveMark(mark: Mark, dx: number, dy: number, size: Size): Mark {
  const rdx = Math.round(dx);
  const rdy = Math.round(dy);
  if (mark.kind === 'pin') {
    const p = clampPoint({ x: mark.x + rdx, y: mark.y + rdy }, size);
    return { ...mark, x: p.x, y: p.y };
  }
  if (mark.kind === 'arrow') {
    const tip = clampPoint({ x: mark.x + rdx, y: mark.y + rdy }, size);
    const tail = clampPoint({ x: mark.tail.x + rdx, y: mark.tail.y + rdy }, size);
    return { ...mark, x: tip.x, y: tip.y, tail };
  }
  if (mark.kind === 'freehand') {
    const points = mark.points.map(p => clampPoint({ x: p.x + rdx, y: p.y + rdy }, size));
    const first = points[0] ?? { x: mark.x, y: mark.y };
    return { ...mark, x: first.x, y: first.y, points };
  }
  const x = Math.round(clamp(mark.x + rdx, 0, Math.max(0, size.width - mark.width)));
  const y = Math.round(clamp(mark.y + rdy, 0, Math.max(0, size.height - mark.height)));
  return { ...mark, x, y };
}

export function updateMarkStyle(marks: readonly Mark[], id: number, patch: Partial<MarkStyle>): Mark[] {
  return marks.map(m => (m.id === id ? { ...m, ...patch } : m));
}

export function updateMarkComment(marks: readonly Mark[], id: number, comment: string): Mark[] {
  return marks.map(m => (m.id === id ? { ...m, comment } : m));
}

export function removeMark(marks: readonly Mark[], id: number): Mark[] {
  return marks.filter(m => m.id !== id);
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

export function hitTest(marks: readonly Mark[], point: Point, tolerance = 14): Mark | null {
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i];
    const tol = Math.max(tolerance, m.strokeWidth * 2);
    if (m.kind === 'pin') {
      if (Math.hypot(point.x - m.x, point.y - m.y) <= tol + 8) return m;
    } else if (m.kind === 'arrow') {
      if (distToSegment(point, m.tail, { x: m.x, y: m.y }) <= tol) return m;
    } else if (m.kind === 'box') {
      if (
        point.x >= m.x - tol && point.x <= m.x + m.width + tol &&
        point.y >= m.y - tol && point.y <= m.y + m.height + tol
      ) return m;
    } else if (m.kind === 'ellipse') {
      const cx = m.x + m.width / 2;
      const cy = m.y + m.height / 2;
      const rx = Math.max(1, m.width / 2 + tol);
      const ry = Math.max(1, m.height / 2 + tol);
      const norm = ((point.x - cx) ** 2) / (rx * rx) + ((point.y - cy) ** 2) / (ry * ry);
      if (norm <= 1) return m;
    } else if (m.kind === 'freehand') {
      if (m.points.length === 1 && Math.hypot(point.x - m.points[0].x, point.y - m.points[0].y) <= tol) {
        return m;
      }
      for (let j = 1; j < m.points.length; j++) {
        if (distToSegment(point, m.points[j - 1], m.points[j]) <= tol) return m;
      }
    }
  }
  return null;
}

export function markKindLabel(kind: MarkKind): string {
  switch (kind) {
    case 'pin': return 'Pin';
    case 'box': return 'Box';
    case 'arrow': return 'Arrow';
    case 'ellipse': return 'Ellipse';
    case 'freehand': return 'Freehand';
  }
}
