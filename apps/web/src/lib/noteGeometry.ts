import {
  clampGeom as clampWindowGeom,
  dragGeom as dragWindowGeom,
  initialGeom as initialWindowGeom,
  type Geom,
  type GeometryBounds,
  type Size,
} from './windowGeometry';

export type { Geom, Size };

export const NOTE_GEOM_BOUNDS: GeometryBounds = {
  minW: 360,
  minH: 220,
  defaultW: 560,
  defaultH: 440,
};

export const LAST_NOTE_GEOM_KEY = 'niu:lastNoteGeom';
export const noteGeomKey = (id: string) => `niu:noteGeom:${id}`;

export function clampGeom(g: Geom, vp: Size): Geom {
  return clampWindowGeom(g, vp, NOTE_GEOM_BOUNDS);
}

export function initialGeom(saved: Geom | null, cascade: number, vp: Size): Geom {
  return initialWindowGeom(saved, cascade, vp, NOTE_GEOM_BOUNDS);
}

export function dragGeom(start: Geom, dir: string, dx: number, dy: number, vp: Size): Geom {
  return dragWindowGeom(start, dir, dx, dy, vp, NOTE_GEOM_BOUNDS);
}
