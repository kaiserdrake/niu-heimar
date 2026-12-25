import { useEffect, useRef, useState } from 'react';
import { ChevronUp, Eraser, Pin, PinOff, RotateCw, Search, Terminal } from 'lucide-react';
import { XtermPane } from './LazyXtermPane';
import type { XtermPaneActions } from '../XtermPane';
import { getXtermTheme, type ThemeTokens } from '../theme';

export type QuakeConnState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'exited';

export interface QuakeTerminalDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  initialCommand?: string | null;
  branchName?: string | null;
  worktreePath?: string | null;
  fontSize: number;
  fontFamily: string;
  focusSeq: number;
  onSendSelectionToChat?: (text: string) => void;
  onOpenPtyPage?: () => void;
  onNotify?: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  onConnChange?: (conn: QuakeConnState) => void;
  t: ThemeTokens;
}

const HEIGHT_STORAGE_KEY = 'niu:quakeTerminalHeightPct';
const DEFAULT_HEIGHT_PCT = 45;
const HEIGHT_PRESETS = [35, 50, 80] as const;

function readInitialHeightPct(): number {
  try {
    const raw = Number(localStorage.getItem(HEIGHT_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 20 && raw <= 85) return Math.round(raw);
  } catch {
    // ignore
  }
  return DEFAULT_HEIGHT_PCT;
}

function getZoomScale(): number {
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

export function QuakeTerminalDrawer({
  open,
  onClose,
  sessionId,
  initialCommand,
  branchName,
  worktreePath,
  fontSize,
  fontFamily,
  focusSeq,
  onSendSelectionToChat,
  onOpenPtyPage,
  onNotify,
  onConnChange,
  t,
}: QuakeTerminalDrawerProps) {
  const [mountedSessionId, setMountedSessionId] = useState<string | null>(() =>
    open && sessionId ? sessionId : null
  );
  const [heightPct, setHeightPct] = useState<number>(readInitialHeightPct);
  const [resizing, setResizing] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [conn, setConn] = useState<QuakeConnState>('idle');
  const [internalFocusSeq, setInternalFocusSeq] = useState(0);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<XtermPaneActions | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // Lazy-mount XtermPane on first open for a given session, then keep alive while hidden
  useEffect(() => {
    if (open && sessionId && mountedSessionId !== sessionId) {
      setMountedSessionId(sessionId);
    }
  }, [open, sessionId, mountedSessionId]);

  // If session changes while hidden, reset mountedSessionId so we don't hold onto an old session's WS
  useEffect(() => {
    if (!open && mountedSessionId && mountedSessionId !== sessionId) {
      setMountedSessionId(null);
      setConn('idle');
      onConnChange?.('idle');
    }
  }, [open, sessionId, mountedSessionId, onConnChange]);

  // Apply DOM `inert` when hidden so Tab focus never leaks into hidden drawer controls or xterm helper textarea
  useEffect(() => {
    const el = drawerRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (el) {
      el.inert = !open;
    }
  }, [open]);

  // Save/restore focus across open/close transitions
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !drawerRef.current?.contains(active)) {
        prevFocusRef.current = active;
      }
      setInternalFocusSeq((s) => s + 1);
    } else if (!open && wasOpenRef.current) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        window.requestAnimationFrame(() => prev.focus({ preventScroll: true }));
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const drawer = drawerRef.current;
    const parent = drawer?.parentElement;
    if (!drawer || !parent) return;

    const scale = getZoomScale();
    const startY = e.clientY;
    const startHeightPx = drawer.getBoundingClientRect().height / scale;
    const parentHeightPx = Math.max(300, parent.getBoundingClientRect().height / scale);
    const minPx = 180;
    const maxPx = parentHeightPx * 0.85;

    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);

    let latestPct = heightPct;

    const onMove = (ev: PointerEvent) => {
      const deltaY = (ev.clientY - startY) / scale;
      const nextPx = Math.max(minPx, Math.min(maxPx, startHeightPx + deltaY));
      latestPct = Math.round((nextPx / parentHeightPx) * 100);
      setHeightPct(latestPct);
    };

    const onUp = () => {
      setResizing(false);
      try {
        localStorage.setItem(HEIGHT_STORAGE_KEY, String(latestPct));
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      actionsRef.current?.refit();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const snapHeight = (pct: number) => {
    setHeightPct(pct);
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(pct));
    } catch {
      // ignore
    }
    window.setTimeout(() => actionsRef.current?.refit(), 60);
  };

  const isLight = t.id === 'one-light-pro';
  const statusDotColor =
    conn === 'open'
      ? t.green
      : conn === 'connecting' || conn === 'reconnecting'
        ? t.yellow
        : conn === 'exited'
          ? t.red
          : t.textMuted;

  return (
    <>
      {/* Subtle click-to-dismiss backdrop scrim */}
      <div
        aria-hidden="true"
        onMouseDown={() => {
          if (open && !pinned) onClose();
        }}
        className="absolute top-0 bottom-0 left-12 right-0 z-[34] transition-opacity duration-150"
        style={{
          backgroundColor: isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(0, 0, 0, 0.34)',
          opacity: open ? 1 : 0,
          pointerEvents: open && !pinned ? 'auto' : 'none',
        }}
      />

      {/* Quake Drop-Down Drawer */}
      <div
        ref={drawerRef}
        role="region"
        aria-label="Quake Terminal"
        aria-hidden={!open}
        data-open={open ? 'true' : 'false'}
        data-resizing={resizing ? 'true' : 'false'}
        onTransitionEnd={(e) => {
          if (e.target === drawerRef.current && open) {
            actionsRef.current?.refit();
            actionsRef.current?.focus();
          }
        }}
        className="niu-quake-drawer absolute top-0 left-12 right-0 z-[35] flex flex-col overflow-hidden"
        style={{
          height: `${heightPct}%`,
          minHeight: 180,
          backgroundColor: t.bgPty,
          borderBottom: `1px solid ${t.border}`,
          boxShadow: open
            ? isLight
              ? '0 16px 36px -8px rgba(15, 23, 42, 0.18), 0 4px 12px -2px rgba(15, 23, 42, 0.10)'
              : '0 18px 44px -8px rgba(0, 0, 0, 0.62), 0 4px 14px -2px rgba(0, 0, 0, 0.4)'
            : 'none',
        }}
      >
        {/* 32px Compact Header Bar */}
        <div
          className="h-8 px-3 flex items-center justify-between gap-2 shrink-0 select-none font-mono"
          style={{
            backgroundColor: t.bgChrome,
            borderBottom: `1px solid ${t.borderSubtle}`,
          }}
        >
          {/* Left: status dot, title, branch/session */}
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                conn === 'connecting' || conn === 'reconnecting' ? 'animate-pulse' : ''
              }`}
              style={{ backgroundColor: statusDotColor }}
              title={`Shell PTY: ${conn}`}
            />
            <Terminal className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
            <span className="text-[11px] font-semibold shrink-0" style={{ color: t.textPrimary }}>
              Terminal
            </span>
            {(branchName || sessionId) && (
              <span
                className="text-[10.5px] truncate max-w-[360px]"
                style={{ color: t.textSecondary }}
                title={worktreePath || branchName || sessionId}
              >
                {branchName ? `${branchName} · ` : ''}
                <span style={{ color: t.textMuted }}>{sessionId}</span>
              </span>
            )}
          </div>

          {/* Right: height presets, clear, reconnect, pin, shortcut hint, hide */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className="hidden sm:inline-flex items-center rounded p-0.5 text-[10px]"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
            >
              {HEIGHT_PRESETS.map((preset) => {
                const active = Math.abs(heightPct - preset) <= 3;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => snapHeight(preset)}
                    className="px-1.5 py-0.5 rounded transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? t.bgElevated : 'transparent',
                      color: active ? t.textPrimary : t.textMuted,
                    }}
                    title={`Set terminal height to ${preset}%`}
                  >
                    {preset}%
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => actionsRef.current?.openSearch()}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Find in terminal (Alt+/)"
              aria-label="Find in terminal"
            >
              <Search className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => actionsRef.current?.clear()}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Clear terminal (Ctrl+L)"
              aria-label="Clear terminal"
            >
              <Eraser className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              disabled={Boolean(initialCommand)}
              onClick={() => actionsRef.current?.reconnect()}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{ color: conn === 'exited' || conn === 'reconnecting' ? t.yellow : t.textSecondary }}
              title="Reconnect shell PTY"
              aria-label="Reconnect shell PTY"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              aria-pressed={pinned}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{
                backgroundColor: pinned ? `${t.cyan}22` : 'transparent',
                color: pinned ? t.cyan : t.textSecondary,
              }}
              title={pinned ? 'Unpin drawer (click outside to dismiss)' : 'Pin drawer (keep open when clicking outside)'}
              aria-label={pinned ? 'Unpin terminal drawer' : 'Pin terminal drawer'}
            >
              {pinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
            </button>

            <span
              className="hidden md:inline-block text-[10px] px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: t.bgElevated,
                color: t.textMuted,
                border: `1px solid ${t.borderSubtle}`,
              }}
            >
              Ctrl+¥ · Esc
            </span>

            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Hide terminal (Esc)"
              aria-label="Hide terminal"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Live Session XtermPane */}
        <div className="flex-1 min-h-0 px-3 py-1.5 overflow-hidden" style={{ backgroundColor: t.bgPty }}>
          {mountedSessionId ? (
            <XtermPane
              key={mountedSessionId}
              initialCommand={initialCommand}
              wsPath={initialCommand ? '/ws/deps-terminal' : `/ws/terminal/${encodeURIComponent(mountedSessionId)}`}
              visible={open}
              autoFocus={open}
              focusSeq={focusSeq + internalFocusSeq}
              fontSize={fontSize}
              fontFamily={fontFamily}
              theme={getXtermTheme(t, { cursor: t.cyan })}
              actionsRef={actionsRef}
              searchButton={false}
              onSendSelectionToChat={onSendSelectionToChat}
              onOpenPtyPage={onOpenPtyPage}
              onNotify={onNotify}
              onConnChange={(next) => {
                setConn(next);
                onConnChange?.(next);
              }}
              onEscapeNormalBuffer={onClose}
            />
          ) : (
            <div
              className="h-full flex items-center justify-center text-xs font-mono"
              style={{ color: t.textMuted }}
            >
              Select a session to open its shell terminal.
            </div>
          )}
        </div>

        {/* Bottom Drag-Resize Handle */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize Quake terminal height"
          aria-valuenow={heightPct}
          tabIndex={0}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={() => snapHeight(DEFAULT_HEIGHT_PCT)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              snapHeight(Math.min(85, heightPct + 5));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              snapHeight(Math.max(20, heightPct - 5));
            }
          }}
          title="Drag to resize · Double-click to reset (45%)"
          className="h-2 -mt-1 relative cursor-ns-resize group shrink-0 flex items-center justify-center"
        >
          <span
            className="w-12 h-1 rounded-full transition-colors"
            style={{ backgroundColor: resizing ? t.blue : t.border }}
          />
        </div>
      </div>
    </>
  );
}
