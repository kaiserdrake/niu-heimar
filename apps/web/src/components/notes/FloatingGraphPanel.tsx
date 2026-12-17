import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Eye, Maximize2, Minimize2, Minus, Network } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import { defaultPanel, dragPanel, shownPanel, validPanel, type PanelBox, type PanelGeom } from '../../lib/graphPanel';

const STORE_KEY = 'niu:notes:localGraphPanel:v1';

const HANDLES: Array<[string, React.CSSProperties]> = [
  ['n', { top: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['s', { bottom: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['w', { left: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['e', { right: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['nw', { left: -4, top: -4, width: 12, height: 12, cursor: 'nwse-resize' }],
  ['ne', { right: -4, top: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['sw', { left: -4, bottom: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['se', { right: -4, bottom: -4, width: 14, height: 14, cursor: 'nwse-resize' }],
];

function loadStored(): { geom: PanelGeom | null; collapsed: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    return { geom: validPanel(raw?.geom) ? raw.geom : null, collapsed: raw?.collapsed === true };
  } catch {
    return { geom: null, collapsed: false };
  }
}

function store(geom: PanelGeom | null, collapsed: boolean) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ geom, collapsed })); } catch { /* storage may be denied */ }
}

/** The root is scaled with CSS zoom, so pointer deltas must be divided by it. */
function getZoom(): number {
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

/**
 * A draggable, resizable, collapsible panel floating over its (relatively positioned) parent, like the
 * note editor windows. The title bar holds the on/off switch and the collapse button.
 */
export function FloatingGraphPanel({ title, enabled, onToggleEnabled, children, t }: {
  title: string;
  enabled: boolean;
  onToggleEnabled: () => void;
  children: ReactNode;
  t: ThemeTokens;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<PanelBox>({ w: 0, h: 0 });
  const [{ geom, collapsed }, setState] = useState(loadStored);
  // Like the note editor window: maximize fills the area; minimize leaves a small pill to bring it back.
  const [maximized, setMaximized] = useState(false);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => cleanup.current?.(), []);

  const measured = box.w > 0 && box.h > 0;
  const base = geom ?? (measured ? defaultPanel(box) : { x: 0, y: 0, w: 0, h: 0 });
  const filled = maximized;
  const shown = filled ? { x: 0, y: 0, w: box.w, h: box.h } : shownPanel(base, box, false);

  const startDrag = (dir: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || filled || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const start = shown;
    const zoom = getZoom();
    let moved: PanelGeom | undefined;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - origin.x) / zoom;
      const dy = (ev.clientY - origin.y) / zoom;
      moved = dragPanel(start, dir, dx, dy, box);
      setState(s => ({ ...s, geom: moved! }));
    };
    const stop = () => {
      if (moved) store(moved, collapsed);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      cleanup.current = null;
    };
    cleanup.current?.();
    cleanup.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  const toggleCollapsed = () => {
    const next = !collapsed;
    // Pin the current spot so the panel does not jump when the default anchor changes with its height.
    const pinned = geom ?? base;
    setState({ geom: pinned, collapsed: next });
    store(pinned, next);
  };

  const iconButton = 'p-1 rounded niu-hover-surface shrink-0';
  return (
    <div ref={areaRef} className="absolute inset-0 z-10 pointer-events-none">
      {measured && collapsed && (
        // The same pill as a minimized note editor window, snapped to the lower left (the editor's is lower right).
        <button
          type="button"
          className="pointer-events-auto absolute left-2 bottom-2 flex items-center gap-1.5 max-w-[14rem] px-2.5 py-1 rounded-lg shadow-xl font-mono text-[11px]"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
          title={title}
          onClick={toggleCollapsed}
        >
          <Network className="w-3 h-3 shrink-0" style={{ color: t.textSecondary }} />
          <span className="truncate">{title}</span>
        </button>
      )}
      {measured && !collapsed && (
        <section
          aria-label={title}
          className={`absolute flex flex-col pointer-events-auto shadow-2xl outline-none font-mono ${filled ? '' : 'rounded-lg'}`}
          style={{ left: shown.x, top: shown.y, width: shown.w, height: shown.h, border: `1px solid ${t.border}`, backgroundColor: t.bgChrome }}
        >
          <div
            className={`flex items-center gap-2 px-2 h-8 shrink-0 select-none ${filled ? '' : 'cursor-move'}`}
            style={{ borderBottom: `1px solid ${t.border}`, touchAction: 'none' }}
            onPointerDown={startDrag('move')}
            onDoubleClick={e => { if (!(e.target as HTMLElement).closest('button')) setMaximized(m => !m); }}
          >
            <Network className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />
            <span className="truncate text-[12px]" style={{ color: t.textPrimary }}>{title}</span>
            {!enabled && <span className="text-[11px] whitespace-nowrap" style={{ color: t.textMuted }}>Off</span>}
            <span className="flex-1" />
            <button
              type="button"
              className={iconButton}
              style={{ color: enabled ? t.blue : t.textSecondary }}
              aria-pressed={enabled}
              aria-label="Graph"
              title={enabled ? 'Hide graph' : 'Show graph'}
              onClick={onToggleEnabled}
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              className={iconButton}
              style={{ color: t.textSecondary }}
              aria-label="Minimize"
              title="Minimize"
              onClick={toggleCollapsed}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              className={iconButton}
              style={{ color: t.textSecondary }}
              aria-label={maximized ? 'Restore size' : 'Maximize'}
              title={maximized ? 'Restore size' : 'Maximize'}
              onClick={() => setMaximized(m => !m)}
            >
              {maximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
          {(
            <div className="flex min-h-0 flex-1 flex-col">
              {enabled ? children : (
                <div className="flex flex-1 items-center justify-center px-3 text-center font-mono text-[11px]" style={{ color: t.textMuted }}>
                  Local graph is off
                </div>
              )}
            </div>
          )}
          {!filled && HANDLES.map(([dir, style]) => (
            <div key={dir} className="absolute" style={{ ...style, touchAction: 'none' }} onPointerDown={startDrag(dir)} />
          ))}
          {!filled && (
            <span className="absolute right-0.5 bottom-0 text-[9px] pointer-events-none" style={{ color: t.textMuted }}>
              ◢
            </span>
          )}
        </section>
      )}
    </div>
  );
}
