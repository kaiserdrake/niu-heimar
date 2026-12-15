const MIN_W = 360;
const MIN_H = 220;
const DEFAULT_W = 560;
const DEFAULT_H = 440;

export interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
  max: boolean;
}

export interface Size {
  w: number;
  h: number;
}

const between = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(n, lo));

export function clampGeom(g: Geom, vp: Size): Geom {
  const w = between(g.w, MIN_W, vp.w);
  const h = between(g.h, MIN_H, vp.h);
  return { ...g, w, h, x: between(g.x, 0, Math.max(0, vp.w - w)), y: between(g.y, 0, Math.max(0, vp.h - h)) };
}

export function initialGeom(saved: Geom | null, cascade: number, vp: Size): Geom {
  if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) {
    return clampGeom({ ...saved, max: saved.max === true }, vp);
  }
  return clampGeom(
    {
      x: (vp.w - DEFAULT_W) / 2 + 24 * cascade,
      y: (vp.h - DEFAULT_H) / 2 + 24 * cascade,
      w: DEFAULT_W,
      h: DEFAULT_H,
      max: false,
    },
    vp
  );
}

export function dragGeom(start: Geom, dir: string, dx: number, dy: number, vp: Size): Geom {
  let { x, y, w, h } = start;
  if (dir === 'move') return clampGeom({ ...start, x: x + dx, y: y + dy }, vp);
  if (dir.includes('e')) w = between(w + dx, MIN_W, vp.w - x);
  if (dir.includes('s')) h = between(h + dy, MIN_H, vp.h - y);
  if (dir.includes('w')) {
    const d = between(dx, -x, w - MIN_W);
    x += d;
    w -= d;
  }
  if (dir.includes('n')) {
    const d = between(dy, -y, h - MIN_H);
    y += d;
    h -= d;
  }
  return clampGeom({ ...start, x, y, w, h }, vp);
}
