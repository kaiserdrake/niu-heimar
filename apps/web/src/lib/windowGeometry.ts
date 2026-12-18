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

export interface GeometryBounds {
  minW: number;
  minH: number;
  defaultW: number;
  defaultH: number;
}

export const FULLSCREEN_BELOW = 700;
export const CASCADE_STEP = 24;

const between = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(n, lo));

/** The root is scaled with CSS zoom, so pointer and window sizes must be divided by it. */
export function getZoom(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1;
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

export function getViewportSize(): Size {
  if (typeof window === 'undefined') return { w: 1280, h: 800 };
  const zoom = getZoom();
  return { w: window.innerWidth / zoom, h: window.innerHeight / zoom };
}

export function clampGeom(g: Geom, vp: Size, bounds: GeometryBounds): Geom {
  const w = between(g.w, bounds.minW, vp.w);
  const h = between(g.h, bounds.minH, vp.h);
  return {
    ...g,
    w,
    h,
    x: between(g.x, 0, Math.max(0, vp.w - w)),
    y: between(g.y, 0, Math.max(0, vp.h - h)),
  };
}

export function cascadeGeom(cascade: number, vp: Size, bounds: GeometryBounds): Geom {
  return clampGeom(
    {
      x: (vp.w - bounds.defaultW) / 2 + CASCADE_STEP * cascade,
      y: (vp.h - bounds.defaultH) / 2 + CASCADE_STEP * cascade,
      w: bounds.defaultW,
      h: bounds.defaultH,
      max: false,
    },
    vp,
    bounds
  );
}

export function initialGeom(saved: Geom | null, cascade: number, vp: Size, bounds: GeometryBounds): Geom {
  if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) {
    return clampGeom({ ...saved, max: saved.max === true }, vp, bounds);
  }
  return cascadeGeom(cascade, vp, bounds);
}

export function dragGeom(start: Geom, dir: string, dx: number, dy: number, vp: Size, bounds: GeometryBounds): Geom {
  let { x, y, w, h } = start;
  if (dir === 'move') return clampGeom({ ...start, x: x + dx, y: y + dy }, vp, bounds);
  if (dir.includes('e')) w = between(w + dx, bounds.minW, vp.w - x);
  if (dir.includes('s')) h = between(h + dy, bounds.minH, vp.h - y);
  if (dir.includes('w')) {
    const d = between(dx, -x, w - bounds.minW);
    x += d;
    w -= d;
  }
  if (dir.includes('n')) {
    const d = between(dy, -y, h - bounds.minH);
    y += d;
    h -= d;
  }
  return clampGeom({ ...start, x, y, w, h }, vp, bounds);
}

export function readStoredGeom(storageKey: string): Geom | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Geom> | null;
    if (!parsed || ![parsed.x, parsed.y, parsed.w, parsed.h].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return null;
    }
    return {
      x: parsed.x as number,
      y: parsed.y as number,
      w: parsed.w as number,
      h: parsed.h as number,
      max: parsed.max === true,
    };
  } catch {
    return null;
  }
}

export function writeStoredGeom(storageKey: string, geom: Geom | null): boolean {
  try {
    if (geom === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, JSON.stringify(geom));
    return true;
  } catch {
    return false;
  }
}
