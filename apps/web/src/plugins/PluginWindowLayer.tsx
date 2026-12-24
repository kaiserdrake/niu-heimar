import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Layers,
  Pencil,
  Puzzle,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type {
  AdeCardIcon,
  DomainName,
  PluginWindowControls,
  PluginWindowHeaderPatch,
} from '@9hub/plugin-sdk';
import type { ThemeTokens } from '../theme';
import { FloatingWindowFrame } from '../components/FloatingWindowFrame';
import {
  ensureFocusTracking,
  pluginWindowKey as floatingPluginWindowKey,
  raiseFloatingWindow,
  registerMinimizeAllHandler,
  restoreOutsideFocus,
} from '../lib/floatingWindows';
import {
  getViewportSize,
  type GeometryBounds,
  type Size,
} from '../lib/windowGeometry';
import { PluginSurface } from './frame/PluginSurface';
import { PluginBoundary } from './PluginBoundary';
import { usePlugins } from './PluginProvider';
import {
  closePluginWindow,
  focusPluginWindow,
  markPluginWindowFocused,
  minimizePluginWindow,
  requestMinimizeVisiblePluginWindows,
  restorePluginWindow,
  updatePluginWindow,
  usePluginWindows,
  type PluginWindowRecord,
} from './pluginWindows';

export interface PluginWindowLayerProps {
  sessionId?: string;
  domain?: DomainName;
  t: ThemeTokens;
}

function renderWindowIcon(icon: AdeCardIcon | undefined, color: string): ReactNode {
  const props = { className: 'w-3.5 h-3.5 shrink-0', style: { color } };
  switch (icon) {
    case 'sparkles':
      return <Sparkles {...props} />;
    case 'image':
      return <ImageIcon {...props} />;
    case 'pencil':
      return <Pencil {...props} />;
    case 'terminal':
      return <Terminal {...props} />;
    case 'file':
      return <FileText {...props} />;
    case 'check':
      return <CheckCircle2 {...props} />;
    case 'alert':
      return <AlertTriangle {...props} />;
    case 'layers':
      return <Layers {...props} />;
    case 'puzzle':
    default:
      return <Puzzle {...props} />;
  }
}

function resolveBadgeColor(
  tone: PluginWindowHeaderPatch['badgeTone'],
  t: ThemeTokens,
): string {
  switch (tone) {
    case 'blue':
      return t.blue;
    case 'yellow':
      return t.yellow;
    case 'green':
      return t.green;
    case 'red':
      return t.red;
    case 'muted':
    default:
      return t.textMuted;
  }
}

function RenderPluginWindow({
  render,
  controls,
}: {
  render: (controls: PluginWindowControls) => ReactNode;
  controls: PluginWindowControls;
}) {
  return <>{render(controls)}</>;
}

function PluginWindowItem({
  record,
  isActive,
  pluginName,
  disablePlugin,
  cascade,
  vp,
  t,
}: {
  record: PluginWindowRecord;
  isActive: boolean;
  pluginName: string;
  disablePlugin: () => void;
  cascade: number;
  vp: Size;
  t: ThemeTokens;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastFocusSeqRef = useRef(0);
  const lastMinimizeSeqRef = useRef(0);
  const closingRef = useRef(false);
  const onBeforeCloseRef = useRef(record.options.onBeforeClose);
  onBeforeCloseRef.current = record.options.onBeforeClose;

  const windowKey = floatingPluginWindowKey(record.pluginId, record.windowId);
  const storageKey = `niu:pluginWindowGeom:${record.pluginId}:${record.windowId}:${record.domain}`;

  const owner = useMemo(
    () => ({ pluginId: record.pluginId, sessionId: record.sessionId }),
    [record.pluginId, record.sessionId],
  );

  const bounds = useMemo<GeometryBounds>(
    () => ({
      minW: record.options.minSize?.width ?? 360,
      minH: record.options.minSize?.height ?? 240,
      defaultW: record.options.defaultSize?.width ?? 640,
      defaultH: record.options.defaultSize?.height ?? 480,
    }),
    [
      record.options.minSize?.width,
      record.options.minSize?.height,
      record.options.defaultSize?.width,
      record.options.defaultSize?.height,
    ],
  );

  useEffect(() => {
    if (isActive && !record.minimized && record.focusSeq !== lastFocusSeqRef.current) {
      lastFocusSeqRef.current = record.focusSeq;
      raiseFloatingWindow(windowKey);
      rootRef.current?.focus({ preventScroll: true });
    }
  }, [isActive, record.minimized, record.focusSeq, windowKey]);

  useEffect(() => {
    if (record.minimized && record.minimizeSeq !== lastMinimizeSeqRef.current) {
      lastMinimizeSeqRef.current = record.minimizeSeq;
      if (rootRef.current && rootRef.current.contains(document.activeElement)) {
        restoreOutsideFocus();
      }
    }
  }, [record.minimized, record.minimizeSeq]);

  const handleMinimize = useCallback(() => {
    minimizePluginWindow(owner, record.windowId);
    restoreOutsideFocus();
  }, [owner, record.windowId]);

  const handleRestore = useCallback(() => {
    restorePluginWindow(owner, record.windowId);
    raiseFloatingWindow(windowKey);
  }, [owner, record.windowId, windowKey]);

  const handleFocus = useCallback(() => {
    focusPluginWindow(owner, record.windowId);
    raiseFloatingWindow(windowKey);
  }, [owner, record.windowId, windowKey]);

  const handleClose = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    try {
      const onBeforeClose = onBeforeCloseRef.current;
      if (onBeforeClose) {
        const allow = await onBeforeClose();
        if (allow === false) return;
      }
      closePluginWindow(owner, record.windowId);
      restoreOutsideFocus();
    } finally {
      closingRef.current = false;
    }
  }, [owner, record.windowId]);

  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  const controls = useMemo<PluginWindowControls>(
    () => ({
      minimize: handleMinimize,
      restore: handleRestore,
      focus: handleFocus,
      close: () => {
        void handleCloseRef.current();
      },
      setHeader: (patch: PluginWindowHeaderPatch) => {
        updatePluginWindow(owner, record.windowId, patch);
      },
    }),
    [handleMinimize, handleRestore, handleFocus, owner, record.windowId],
  );

  const { installed } = record;
  const session = useMemo(
    () => ({ id: record.sessionId, domain: record.domain }),
    [record.sessionId, record.domain],
  );
  // A click inside a frame reaches neither the window nor the page.
  const handleFrameFocus = useCallback(() => {
    raiseFloatingWindow(windowKey);
    markPluginWindowFocused(owner, record.windowId);
  }, [owner, record.windowId, windowKey]);

  const windowIcon = renderWindowIcon(record.options.icon, t.blue);
  // An installed plugin is named next to its own title, so that it cannot pass for 9hub.
  const icon = installed ? (
    <>
      {windowIcon}
      <span className="text-[11px] shrink-0 whitespace-nowrap" style={{ color: t.textMuted }}>
        {installed.pluginName}
      </span>
    </>
  ) : windowIcon;
  const badgeColor = resolveBadgeColor(record.options.badgeTone, t);

  return (
    <div className={isActive ? 'contents' : 'hidden'}>
      <FloatingWindowFrame
        windowKey={windowKey}
        storageKey={storageKey}
        bounds={bounds}
        vp={vp}
        cascade={cascade}
        minimized={isActive ? record.minimized : false}
        t={t}
        ariaLabel={record.options.title}
        icon={icon}
        title={record.options.title}
        badge={record.options.badge}
        badgeColor={badgeColor}
        subtitle={record.options.subtitle}
        dockIcon={icon}
        dockTitle={record.options.title}
        dockBadge={record.options.badge}
        dockBadgeColor={badgeColor}
        rootRef={rootRef}
        onRaise={() => {
          if (isActive && !record.focused && !record.minimized) {
            const focused = document.activeElement;
            // Focusing the window would take the keyboard back from the frame the user just entered.
            if (focused?.tagName === 'IFRAME' && rootRef.current?.contains(focused))
              markPluginWindowFocused(owner, record.windowId);
            else focusPluginWindow(owner, record.windowId);
          }
        }}
        onMinimize={handleMinimize}
        onRestore={handleRestore}
        onClose={() => {
          void handleClose();
        }}
      >
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {installed ? (
            <PluginSurface
              t={t}
              pluginId={record.pluginId}
              surfaceId={installed.surfaceId}
              type="window"
              instance={record.windowId}
              data={installed.data}
              session={session}
              visible={isActive && !record.minimized}
              onFocus={handleFrameFocus}
            />
          ) : (
            <PluginBoundary name={pluginName} disable={disablePlugin}>
              <Suspense fallback={null}>
                <RenderPluginWindow render={record.options.render} controls={controls} />
              </Suspense>
            </PluginBoundary>
          )}
        </div>
      </FloatingWindowFrame>
    </div>
  );
}

export function PluginWindowLayer({ sessionId, domain, t }: PluginWindowLayerProps) {
  const { rows, disable } = usePlugins();
  const [vp, setVp] = useState<Size>(() => getViewportSize());

  const activePluginIds = useMemo(
    () => new Set(rows.filter((r) => r.active).map((r) => r.manifest.id)),
    [rows],
  );

  const pluginNames = useMemo(
    () => new Map(rows.map((r) => [r.manifest.id, r.manifest.name])),
    [rows],
  );

  const all = usePluginWindows();
  // Windows of installed plugins are closed by the frame manager once their plugin is off.
  const windows = useMemo(
    () => all.filter((w) => w.installed || activePluginIds.has(w.pluginId)),
    [all, activePluginIds],
  );

  useEffect(() => ensureFocusTracking(), []);

  useEffect(() => {
    return registerMinimizeAllHandler('plugin-windows', () =>
      requestMinimizeVisiblePluginWindows({ sessionId, domain }),
    );
  }, [sessionId, domain]);

  useEffect(() => {
    const onResize = () => setVp(getViewportSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (windows.length === 0) return null;

  return (
    <div className="fixed inset-0 pointer-events-none">
      {windows.map((record, index) => {
        const isActive = Boolean(
          sessionId && domain && record.sessionId === sessionId && record.domain === domain,
        );
        return (
          <PluginWindowItem
            key={record.key}
            record={record}
            isActive={isActive}
            pluginName={pluginNames.get(record.pluginId) ?? record.pluginId}
            disablePlugin={() => disable(record.pluginId)}
            cascade={index}
            vp={vp}
            t={t}
          />
        );
      })}
    </div>
  );
}
