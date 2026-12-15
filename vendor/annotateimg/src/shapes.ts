export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export type DrawTool = 'box' | 'arrow';
export type Mark = Point & { id: number; comment: string } & (
  | { kind: 'pin' }
  | { kind: 'arrow'; tail: Point } // x,y are the target pixel
  | ({ kind: 'box' } & Size)
);

const clamp = (n: number, max: number) => Math.max(0, Math.min(Math.round(n), max));

// All editing takes place in source pixels, independently of the CSS zoom.
export function scaledSize(width: number, height: number, limit = 2560): Size {
  const scale = Math.min(1, limit / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function pixel(x: number, y: number, size: Size) {
  return { x: clamp(x, size.width - 1), y: clamp(y, size.height - 1) };
}

export function moveTail(mark: Mark, dx: number, dy: number, size: Size): Mark {
  if (mark.kind !== 'arrow') return mark;
  return { ...mark, tail: pixel(mark.tail.x + dx, mark.tail.y + dy, size) };
}

export function moveMark(mark: Mark, dx: number, dy: number, size: Size): Mark {
  if (mark.kind === 'arrow') {
    // Constrain the translation once so neither endpoint slides along an edge.
    const shift = (a: number, b: number, delta: number, limit: number) =>
      Math.max(-Math.min(a, b), Math.min(Math.round(delta), limit - 1 - Math.max(a, b)));
    dx = shift(mark.x, mark.tail.x, dx, size.width);
    dy = shift(mark.y, mark.tail.y, dy, size.height);
    return { ...mark, x: mark.x + dx, y: mark.y + dy, tail: { x: mark.tail.x + dx, y: mark.tail.y + dy } };
  }
  return {
    ...mark,
    x: clamp(mark.x + dx, size.width - (mark.kind === 'box' ? mark.width : 1)),
    y: clamp(mark.y + dy, size.height - (mark.kind === 'box' ? mark.height : 1)),
  };
}

export function resizeMark(mark: Mark, dx: number, dy: number, size: Size): Mark {
  if (mark.kind === 'pin') return mark;
  if (mark.kind === 'arrow') return { ...mark, ...pixel(mark.x + dx, mark.y + dy, size) };
  return {
    ...mark,
    width: Math.max(1, clamp(mark.width + dx, size.width - mark.x)),
    height: Math.max(1, clamp(mark.height + dy, size.height - mark.y)),
  };
}

export function createMark(id: number, start: Point, end: Point | null, size: Size, tool: DrawTool = 'box'): Mark {
  const base = { id, comment: '' };
  if (!end) return moveMark({ ...base, ...start, kind: 'pin' }, 0, 0, size);
  if (tool === 'arrow') {
    return { ...base, kind: 'arrow', ...pixel(end.x, end.y, size), tail: pixel(start.x, start.y, size) };
  }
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

export function onBoxBorder(mark: Mark, point: Point, tolerance: number) {
  if (mark.kind !== 'box') return false;
  const dx = Math.min(point.x - mark.x, mark.x + mark.width - point.x);
  const dy = Math.min(point.y - mark.y, mark.y + mark.height - point.y);
  return Math.abs(Math.min(dx, dy)) <= tolerance;
}

// Share the visible endpoints between painting and hit testing.
export function badge(m: Mark, size: Size) {
  const r = Math.min(16, Math.max(4, size.width / 16), size.width / 2, size.height / 2);
  const fit = (x: number, y: number) => ({
    r, x: Math.max(r, Math.min(size.width - r, x)), y: Math.max(r, Math.min(size.height - r, y)),
  });
  if (m.kind !== 'arrow') return fit(m.x, m.y);
  const dx = m.tail.x - m.x, dy = m.tail.y - m.y;
  const length = Math.hypot(dx, dy);
  const distance = (p: Point) => Math.hypot(p.x - m.x, p.y - m.y);
  const tail = fit(m.tail.x, m.tail.y);
  if (distance(tail) >= 2.5 * r) return tail;

  // Extend short arrows backwards. Near an edge, turn the label towards free space.
  const angle = Math.atan2(dy, dx);
  let best = tail;
  for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
    const a = angle + turn * Math.PI / 4;
    const d = Math.max(length, 2.6 * r);
    const p = fit(m.x + d * Math.cos(a), m.y + d * Math.sin(a));
    if (distance(p) >= 2.5 * r) return p;
    if (distance(p) > distance(best)) best = p;
  }
  return best;
}

export function onShaft(tip: Point, tail: Point, p: Point, tolerance: number) {
  const dx = tail.x - tip.x, dy = tail.y - tip.y;
  const t = ((p.x - tip.x) * dx + (p.y - tip.y) * dy) / (dx * dx + dy * dy || 1);
  const along = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - tip.x - along * dx, p.y - tip.y - along * dy) <= tolerance;
}

export function tailHandle(b: ReturnType<typeof badge>, tip: Point, size: Size) {
  return [
    { x: b.x, y: b.y - b.r }, { x: b.x, y: b.y + b.r },
    { x: b.x - b.r, y: b.y }, { x: b.x + b.r, y: b.y },
  ].filter(p => p.x >= b.r / 2 && p.x <= size.width - b.r / 2 &&
    p.y >= b.r / 2 && p.y <= size.height - b.r / 2)
    .sort((a, c) => Math.hypot(c.x - tip.x, c.y - tip.y) - Math.hypot(a.x - tip.x, a.y - tip.y))[0]
    ?? { x: b.x, y: b.y - b.r };
}


// Round box edges separately so adjacent boxes share an edge after scaling.
export function exportGeometry(source: Size, marks: Mark[]) {
  const size = scaledSize(source.width, source.height);
  const scale = (p: Point) => ({ x: p.x * size.width / source.width, y: p.y * size.height / source.height });
  return { size, marks: marks.map(m => {
    const point = scale(m);
    const end = m.kind === 'box' ? scale({ x: m.x + m.width, y: m.y + m.height }) : null;
    const shape = m.kind === 'arrow'
      ? createMark(m.id, scale(m.tail), point, size, 'arrow')
      : createMark(m.id, point, end, size);
    return { ...shape, comment: m.comment };
  }) };
}
