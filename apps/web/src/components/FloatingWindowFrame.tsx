import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Minus, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import {
  FULLSCREEN_BELOW,
  clampGeom,
  dragGeom,
  getZoom,
  initialGeom,
  readStoredGeom,
  writeStoredGeom,
  type Geom,
  type GeometryBounds,
  type Size,
} from '../lib/windowGeometry';
import {
  raiseFloatingWindow,
  registerDockEntry,
  removeFloatingWindow,
  unregisterDockEntry,
  useFloatingDock,
  useFloatingDockOrder,
  useFloatingWindowStack,
} from '../lib/floatingWindows';
import { useFloatInsets } from '../lib/floatInsets';

const HANDLES: Array<[string, CSSProperties]> = [
  ['n', { top: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['s', { bottom: -3, left: 8, right: 8, height: 6, cursor: 'ns-resize' }],
  ['w', { left: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['e', { right: -3, top: 8, bottom: 8, width: 6, cursor: 'ew-resize' }],
  ['nw', { left: -4, top: -4, width: 12, height: 12, cursor: 'nwse-resize' }],
  ['ne', { right: -4, top: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['sw', { left: -4, bottom: -4, width: 12, height: 12, cursor: 'nesw-resize' }],
  ['se', { right: -4, bottom: -4, width: 14, height: 14, cursor: 'nwse-resize' }],
];

export interface FloatingWindowFrameProps {
  /** Namespaced key for z-stack and dock ordering (e.g. `note:<id>` or `plugin:<pid>:<wid>`). */
  windowKey: string;
  /** Optional legacy `data-note-window` attribute for Quick Edit note windows. */
  dataNoteWindowId?: string;
  /** Storage key for persisting this window's geometry. */
  storageKey: string;
  /** Optional shared storage key for persisting the last moved/maximized geometry (e.g. Quick Edit notes). */
  lastGeomStorageKey?: string;
  bounds: GeometryBounds;
  vp: Size;
  cascade: number;
  restored?: boolean;
  minimized: boolean;
  t: ThemeTokens;
  ariaLabel: string;
  icon?: ReactNode;
  title: string;
  titleTooltip?: string;
  titleSuffix?: ReactNode;
  badge?: ReactNode;
  badgeColor?: string;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  dockIcon?: ReactNode;
  dockTitle?: string;
  dockBadge?: ReactNode;
  dockBadgeColor?: string;
  dockExtra?: ReactNode;
  minimizeTitle?: string;
  closeTitle?: string;
  rootRef?: RefObject<HTMLDivElement>;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDragStartCapture?: (e: ReactDragEvent<HTMLDivElement>) => void;
  onRaise?: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onClose: () => void;
  children: ReactNode;
}

export function FloatingWindowFrame({
  windowKey,
  dataNoteWindowId,
  storageKey,
  lastGeomStorageKey,
  bounds,
  vp,
  cascade,
  restored = false,
  minimized,
  t,
  ariaLabel,
  icon,
  title,
  titleTooltip,
  titleSuffix,
  badge,
  badgeColor,
  subtitle,
  headerActions,
  dockIcon,
  dockTitle,
  dockBadge,
  dockBadgeColor,
  dockExtra,
  minimizeTitle = 'Minimize',
  closeTitle = 'Close',
  rootRef,
  onKeyDown,
  onDragStartCapture,
  onRaise,
  onMinimize,
  onRestore,
  onClose,
  children,
}: FloatingWindowFrameProps) {
  const stack = useFloatingWindowStack();
  const dock = useFloatingDock();
  const dockOrder = useFloatingDockOrder();
  const insets = useFloatInsets();
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [geom, setGeom] = useState<Geom>(() => {
    const last = !restored && cascade === 0 && lastGeomStorageKey ? readStoredGeom(lastGeomStorageKey) : null;
    return initialGeom(last ?? readStoredGeom(storageKey), cascade, vp, bounds);
  });

  useEffect(() => {
    writeStoredGeom(storageKey, geom);
  }, [storageKey, geom]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      removeFloatingWindow(windowKey);
      unregisterDockEntry(windowKey);
    };
  }, [windowKey]);

  useEffect(() => {
    if (minimized) registerDockEntry(windowKey);
    else unregisterDockEntry(windowKey);
  }, [minimized, windowKey]);

  const handleRaise = () => {
    raiseFloatingWindow(windowKey);
    onRaise?.();
  };

  const fullscreen = vp.w < FULLSCREEN_BELOW;
  const filled = fullscreen || geom.max;
  // A filled window stops at the side bars. Narrow screens have no room to spare for the right panel.
  const right = !fullscreen && vp.w - insets.left - insets.right >= bounds.minW ? insets.right : 0;
  const shown = filled
    ? { ...geom, x: insets.left, y: 0, w: vp.w - insets.left - right, h: vp.h }
    : clampGeom(geom, vp, bounds);
  const z = stack.indexOf(windowKey) + 1;
  const dockIndex = dockOrder.indexOf(windowKey);

  const toggleMax = () => {
    const next = { ...geom, max: !geom.max };
    if (lastGeomStorageKey) writeStoredGeom(lastGeomStorageKey, next);
    setGeom(next);
  };

  const startDrag = (dir: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || filled || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const start = shown;
    const zoom = getZoom();
    let moved: Geom | undefined;
    const move = (ev: PointerEvent) => {
      moved = dragGeom(start, dir, (ev.clientX - origin.x) / zoom, (ev.clientY - origin.y) / zoom, vp, bounds);
      setGeom(moved);
    };
    const stop = () => {
      if (moved && lastGeomStorageKey) writeStoredGeom(lastGeomStorageKey, moved);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  const iconButton = 'p-1 rounded niu-hover-surface shrink-0';

  return (
    <>
      <div
        ref={rootRef}
        onDragStartCapture={onDragStartCapture}
        data-floating-window={windowKey}
        data-note-window={dataNoteWindowId}
        role="dialog"
        aria-label={ariaLabel}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onPointerDownCapture={handleRaise}
        onFocusCapture={handleRaise}
        className={`absolute flex-col pointer-events-auto shadow-2xl outline-none font-mono ${filled ? '' : 'rounded-lg'} ${
          minimized ? 'hidden' : 'flex'
        }`}
        style={{
          left: shown.x,
          top: shown.y,
          width: shown.w,
          height: shown.h,
          zIndex: z,
          backgroundColor: t.bgChrome,
          border: `1px solid ${t.border}`,
        }}
      >
        <div
          className={`flex items-center gap-2 px-2 h-8 shrink-0 select-none ${filled ? '' : 'cursor-move'}`}
          style={{ borderBottom: `1px solid ${t.border}`, touchAction: 'none' }}
          onPointerDown={startDrag('move')}
          onDoubleClick={(e) => {
            if (!fullscreen && !(e.target as HTMLElement).closest('button')) toggleMax();
          }}
        >
          {icon}
          <span className="truncate text-[12px]" style={{ color: t.textPrimary }} title={titleTooltip ?? title}>
            {title}
            {titleSuffix}
          </span>
          {badge !== undefined && badge !== null && (
            <span className="text-[11px] whitespace-nowrap shrink-0" style={{ color: badgeColor ?? t.textMuted }}>
              {badge}
            </span>
          )}
          {subtitle !== undefined && subtitle !== null && (
            <span className="text-[11px] truncate" style={{ color: t.textMuted }}>
              {subtitle}
            </span>
          )}
          <span className="flex-1" />
          {headerActions}
          <button
            type="button"
            className={iconButton}
            style={{ color: t.textSecondary }}
            aria-label="Minimize"
            title={minimizeTitle}
            onClick={onMinimize}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          {!fullscreen && (
            <button
              type="button"
              className={iconButton}
              style={{ color: t.textSecondary }}
              aria-label={geom.max ? 'Restore size' : 'Maximize'}
              title={geom.max ? 'Restore size' : 'Maximize'}
              onClick={toggleMax}
            >
              {geom.max ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            className={iconButton}
            style={{ color: t.textSecondary }}
            aria-label="Close"
            title={closeTitle}
            onClick={onClose}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {children}

        {!filled &&
          HANDLES.map(([dir, style]) => (
            <div key={dir} className="absolute" style={{ ...style, touchAction: 'none' }} onPointerDown={startDrag(dir)} />
          ))}
        {!filled && (
          <span className="absolute right-0.5 bottom-0 text-[9px] pointer-events-none" style={{ color: t.textMuted }}>
            ◢
          </span>
        )}
      </div>

      {minimized &&
        dock &&
        createPortal(
          <button
            type="button"
            data-floating-window={windowKey}
            data-note-window={dataNoteWindowId}
            className="pointer-events-auto flex items-center gap-1.5 max-w-[15rem] px-2.5 py-1 rounded-lg shadow-xl font-mono text-[11px] hover:brightness-125"
            style={{
              // Quick Edit note chips get an accent border and tint over the opaque chrome colour.
              background: dataNoteWindowId === undefined
                ? t.bgChrome
                : `linear-gradient(${t.blue}2e, ${t.blue}2e), ${t.bgChrome}`,
              border: `1px solid ${dataNoteWindowId === undefined ? t.border : t.blue}`,
              color: t.textPrimary,
              order: dockIndex >= 0 ? dockIndex : dockOrder.length,
            }}
            title={dockTitle ?? title}
            onClick={onRestore}
          >
            {dockIcon ?? icon}
            <span className="truncate">{title}</span>
            {dockBadge !== undefined && dockBadge !== null && (
              <span className="shrink-0 text-[10px]" style={{ color: dockBadgeColor ?? t.textMuted }}>
                {dockBadge}
              </span>
            )}
            {dockExtra}
          </button>,
          dock
        )}
    </>
  );
}
