/** Geometry of the floating Local graph panel, in the pixels of the area it floats over. */
export interface PanelGeom { x: number; y: number; w: number; h: number }
export interface PanelBox { w: number; h: number }

export const PANEL_MIN = { w: 240, h: 160 };
export const PANEL_TITLEBAR = 32;
const MARGIN = 12;

const between = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(n, lo));

/** Lower left, above the links bar (the box ends where that bar begins). */
export function defaultPanel(box: PanelBox): PanelGeom {
  const w = Math.min(360, Math.max(PANEL_MIN.w, box.w - 2 * MARGIN));
  const h = Math.min(260, Math.max(PANEL_MIN.h, box.h - 2 * MARGIN));
  return { x: MARGIN, y: Math.max(0, box.h - h - MARGIN), w, h };
}

export function validPanel(value: unknown): value is PanelGeom {
  const g = value as PanelGeom | null;
  return !!g && [g.x, g.y, g.w, g.h].every(Number.isFinite);
}

/** What is drawn: a collapsed panel is only its title bar, which stays inside the box. */
export function shownPanel(g: PanelGeom, box: PanelBox, collapsed: boolean): PanelGeom {
  const w = between(g.w, Math.min(PANEL_MIN.w, box.w), box.w);
  const h = collapsed ? Math.min(PANEL_TITLEBAR, box.h) : between(g.h, Math.min(PANEL_MIN.h, box.h), box.h);
  return { w, h, x: between(g.x, 0, Math.max(0, box.w - w)), y: between(g.y, 0, Math.max(0, box.h - h)) };
}

/** `dir` is `move` or any of n, s, e, w combined (se, nw, ...). */
export function dragPanel(start: PanelGeom, dir: string, dx: number, dy: number, box: PanelBox): PanelGeom {
  let { x, y, w, h } = start;
  if (dir === 'move') return shownPanel({ x: x + dx, y: y + dy, w, h }, box, false);
  if (dir.includes('e')) w = between(w + dx, PANEL_MIN.w, box.w - x);
  if (dir.includes('s')) h = between(h + dy, PANEL_MIN.h, box.h - y);
  if (dir.includes('w')) {
    const d = between(dx, -x, w - PANEL_MIN.w);
    x += d;
    w -= d;
  }
  if (dir.includes('n')) {
    const d = between(dy, -y, h - PANEL_MIN.h);
    y += d;
    h -= d;
  }
  return shownPanel({ x, y, w, h }, box, false);
}
