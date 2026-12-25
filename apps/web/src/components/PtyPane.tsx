import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Columns2,
  Copy,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Rows2,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { XtermPane } from './LazyXtermPane';
import type { XtermPaneActions } from '../XtermPane';
import { copyTextToClipboard } from '../lib/clipboard';
import { ptyWsPath, type PtyDirection, type PtyLeaf, type PtyNode, type PtySessionTab, type PtyTerminal } from '../lib/ptyApi';
import {
  buildAttachCommand,
  getChildWeights,
  isPtyLeaf,
  subtreeContains,
  terminalDisplayTitle,
} from '../lib/ptyTree';
import { getXtermTheme, type ThemeTokens } from '../theme';

export function ptyTerminalStatusColor(terminal: PtyTerminal | undefined, t: ThemeTokens): string {
  const st = terminal?.status?.state || terminal?.state || '';
  if (st === 'blocked' || st === 'waiting' || st === 'recovering') return t.yellow;
  if (st === 'error' || st === 'failed') return t.red;
  if (st === 'working' || st === 'running' || st === 'active') return t.green;
  if (st === 'finished' || st === 'exited' || st === 'missing') return t.textMuted;
  return t.cyan;
}

export interface PtyPaneProps {
  leaf: PtyLeaf;
  terminal?: PtyTerminal;
  slotIndex: number;
  isFocused: boolean;
  isZoomed: boolean;
  isRecovered?: boolean;
  prefixActive: boolean;
  visible: boolean;
  focusSeq: number;
  fontSize: number;
  fontFamily: string;
  otherTabs: PtySessionTab[];
  onFocus: () => void;
  onKey: (event: KeyboardEvent) => boolean;
  onToggleZoom: () => void;
  onClosePane: () => void;
  onEndTerminal: () => void;
  onRenameTerminal: () => void;
  onSplit: (direction: PtyDirection) => void;
  onMoveToTab: (targetTabId: string) => void;
  onSendCtrlBackslash: () => void;
  onDismissRecovered?: () => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
  registerActions?: (address: string, actions: XtermPaneActions | null) => void;
  t: ThemeTokens;
}

export function PtyPane({
  leaf,
  terminal,
  slotIndex,
  isFocused,
  isZoomed,
  isRecovered: isRecoveredProp = false,
  prefixActive,
  visible,
  focusSeq,
  fontSize,
  fontFamily,
  otherTabs,
  onFocus,
  onKey,
  onToggleZoom,
  onClosePane,
  onEndTerminal,
  onRenameTerminal,
  onSplit,
  onMoveToTab,
  onSendCtrlBackslash,
  onDismissRecovered,
  onNotify,
  registerActions,
  t,
}: PtyPaneProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [recoveredDismissed, setRecoveredDismissed] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<XtermPaneActions | null>(null);

  useEffect(() => {
    if (!registerActions) return;
    const proxy: XtermPaneActions = {
      focus: () => actionsRef.current?.focus(),
      clear: () => actionsRef.current?.clear(),
      reset: () => actionsRef.current?.reset(),
      reconnect: () => actionsRef.current?.reconnect(),
      scrollToBottom: () => actionsRef.current?.scrollToBottom(),
      sendInterrupt: () => actionsRef.current?.sendInterrupt(),
      copySelection: () => actionsRef.current?.copySelection() ?? false,
      pasteFromClipboard: () => actionsRef.current?.pasteFromClipboard() ?? Promise.resolve(),
      refit: () => actionsRef.current?.refit(),
      openSearch: () => actionsRef.current?.openSearch(),
    };
    registerActions(leaf.terminal, proxy);
    return () => registerActions(leaf.terminal, null);
  }, [leaf.terminal, registerActions]);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const title = terminalDisplayTitle(leaf, terminal);
  const statusState = terminal?.status?.state || terminal?.state || '';
  const isBlocked = statusState === 'blocked';
  const isError = statusState === 'error';
  const isRecovered = isRecoveredProp || statusState === 'recovered';
  const isRecovering = statusState === 'recovering';

  const borderColor = isBlocked
    ? t.yellow
    : isError
      ? t.red
      : isFocused
        ? t.blue
        : t.border;

  const ptyBg = isFocused ? t.bgPty : t.bgElevated;
  const wsPath = ptyWsPath(leaf.terminal);
  const statusDotColor = ptyTerminalStatusColor(terminal, t);

  const handleCopyAttach = async () => {
    setMenuOpen(false);
    const cmd = buildAttachCommand(leaf.terminal);
    const ok = await copyTextToClipboard(cmd);
    onNotify?.(ok ? `Copied: ${cmd}` : 'Failed to copy attach command', ok ? 'success' : 'error');
  };

  return (
    <div
      data-pty-pane={leaf.terminal}
      onMouseDown={onFocus}
      className={`rounded-xl overflow-hidden flex flex-col flex-1 min-w-0 min-h-0 transition-colors ${
        visible ? '' : 'hidden'
      }`}
      style={{
        backgroundColor: ptyBg,
        border: `${isBlocked || isError ? '1.5px' : '1px'} solid ${borderColor}`,
        boxShadow: isFocused ? `0 0 0 1px ${t.blue}33` : undefined,
      }}
    >
      {/* 36px Pane Header (matches TuiPane) */}
      <div
        onDoubleClick={onToggleZoom}
        className="h-9 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none"
        style={{
          backgroundColor: t.bgMain,
          borderBottom: `1px solid ${t.borderSubtle}`,
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span
            className="w-4 h-4 rounded flex items-center justify-center text-[9.5px] font-mono shrink-0"
            style={{ backgroundColor: t.bgElevated, color: isFocused ? t.textPrimary : t.textMuted }}
            title={`Pane ${slotIndex + 1}${slotIndex < 4 ? ` (Alt+${slotIndex + 1})` : ''}`}
          >
            {slotIndex + 1}
          </span>

          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: statusDotColor }}
            title={statusState || 'running'}
          />

          <span
            className="text-[12px] font-medium truncate"
            style={{ color: isFocused ? t.textPrimary : t.textSecondary }}
            title={terminal?.cwd ? `${title} · ${terminal.cwd}` : title}
          >
            {title}
          </span>

          <span
            className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
            style={{ backgroundColor: t.bgElevated, color: t.cyan }}
            title={`Terminal address: ${leaf.terminal}`}
          >
            {leaf.terminal}
          </span>

          {prefixActive && isFocused && (
            <span
              className="text-[9.5px] font-mono font-semibold px-1.5 py-0.5 rounded shrink-0 animate-pulse"
              style={{
                backgroundColor: `${t.yellow}26`,
                color: t.yellow,
                border: `1px solid ${t.yellow}66`,
              }}
              title="Prefix active (Ctrl+B): press a binding key or Esc to cancel"
            >
              PREFIX
            </span>
          )}

          {isRecovering && (
            <span
              className="text-[9.5px] font-mono px-1.5 py-0.5 rounded shrink-0"
              style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
            >
              Recovering…
            </span>
          )}

          {terminal?.cwd && (
            <span
              className="hidden xl:inline text-[10px] font-mono truncate"
              style={{ color: t.textMuted }}
              title={terminal.cwd}
            >
              {terminal.cwd}
            </span>
          )}
        </div>

        {/* Pane Controls */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocus();
              actionsRef.current?.openSearch();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title="Find in terminal (Alt+/ or prefix [)"
            aria-label="Find in terminal"
          >
            <Search className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleZoom();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: isZoomed ? t.blue : t.textMuted }}
            title={isZoomed ? 'Restore split layout (Alt+Z or prefix z)' : 'Zoom pane (Alt+Z or prefix z)'}
            aria-label={isZoomed ? 'Restore pane' : 'Zoom pane'}
          >
            {isZoomed ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>

          {/* Pane action menu */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((o) => !o);
              }}
              className="p-1 rounded-md niu-hover-surface transition-colors"
              style={{ color: menuOpen ? t.textPrimary : t.textMuted }}
              title="Pane actions"
              aria-label={`Actions for ${leaf.terminal}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full right-0 mt-1 w-52 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onRenameTerminal();
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Rename pane</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onSplit('row');
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Columns2 className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Split right</span>
                  <span className="ml-auto text-[10px] font-mono" style={{ color: t.textMuted }}>^B v</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onSplit('column');
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Rows2 className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Split down</span>
                  <span className="ml-auto text-[10px] font-mono" style={{ color: t.textMuted }}>^B s</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    actionsRef.current?.refit();
                    actionsRef.current?.focus();
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Fit here</span>
                </button>

                <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleCopyAttach()}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Copy className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Copy attach command</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onSendCtrlBackslash();
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Send className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span>Send Ctrl+\</span>
                </button>

                {otherTabs.length > 0 && (
                  <>
                    <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />
                    <div
                      className="px-2.5 py-1 text-[9.5px] uppercase tracking-wider font-semibold"
                      style={{ color: t.textMuted }}
                    >
                      Move to tab
                    </div>
                    {otherTabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onMoveToTab(tab.id);
                        }}
                        className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                        style={{ color: t.textSecondary }}
                      >
                        <ArrowRightLeft className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
                        <span className="truncate">{tab.name}</span>
                      </button>
                    ))}
                  </>
                )}

                <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onEndTerminal();
                  }}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.red }}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>End terminal</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClosePane();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title={`Close pane (ends ${leaf.terminal})`}
            aria-label={`Close pane ${leaf.terminal}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* §5 Reboot/crash recovery notice */}
      {isRecovered && !recoveredDismissed && (
        <div
          className="px-2.5 py-1 text-[11px] flex items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: `${t.yellow}18`,
            borderBottom: `1px solid ${t.yellow}44`,
            color: t.yellow,
          }}
        >
          <span>Restarted after a reboot or crash. Earlier programs are not running.</span>
          <button
            type="button"
            onClick={() => {
              setRecoveredDismissed(true);
              onDismissRecovered?.();
            }}
            className="p-0.5 rounded hover:opacity-80 shrink-0"
            aria-label="Dismiss recovery notice"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Live XtermPane Body */}
      <div
        className="flex-1 min-h-0 px-2.5 pt-1.5 pb-1 overflow-hidden transition-colors"
        style={{ backgroundColor: ptyBg }}
      >
        <XtermPane
          herdrId={leaf.terminal}
          wsPath={wsPath}
          visible={visible}
          fontSize={fontSize}
          fontFamily={fontFamily}
          theme={getXtermTheme(t, { background: ptyBg, cursor: t.blue })}
          focusSeq={isFocused ? focusSeq : 0}
          onFocus={onFocus}
          onKey={onKey}
          onNotify={onNotify}
          active={isFocused}
          actionsRef={actionsRef}
          searchButton={false}
        />
      </div>
    </div>
  );
}

export interface PtySplitTreeProps {
  node: PtyNode;
  path?: number[];
  terminalsByAddress: Map<string, PtyTerminal>;
  leafIndexMap: Map<string, number>;
  focusedTerminal: string | null;
  zoomedTerminal: string | null;
  recoveredAddresses?: ReadonlySet<string>;
  prefixActive: boolean;
  focusSeq: number;
  fontSize: number;
  fontFamily: string;
  otherTabs: PtySessionTab[];
  onFocusTerminal: (address: string) => void;
  onKey: (event: KeyboardEvent) => boolean;
  onToggleZoom: (address: string) => void;
  onClosePane: (address: string) => void;
  onEndTerminal: (address: string) => void;
  onRenameTerminal: (address: string) => void;
  onSplit: (address: string, direction: PtyDirection) => void;
  onMoveToTab: (address: string, targetTabId: string) => void;
  onSendCtrlBackslash: (address: string) => void;
  onDismissRecovered?: (address: string) => void;
  onResizePreview: (path: number[], weights: number[]) => void;
  onResizeCommit: (path: number[], weights: number[]) => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
  registerActions?: (address: string, actions: XtermPaneActions | null) => void;
  t: ThemeTokens;
}

const MIN_PANE_PCT = 10;

export function PtySplitTree({
  node,
  path = [],
  terminalsByAddress,
  leafIndexMap,
  focusedTerminal,
  zoomedTerminal,
  recoveredAddresses,
  prefixActive,
  focusSeq,
  fontSize,
  fontFamily,
  otherTabs,
  onFocusTerminal,
  onKey,
  onToggleZoom,
  onClosePane,
  onEndTerminal,
  onRenameTerminal,
  onSplit,
  onMoveToTab,
  onSendCtrlBackslash,
  onDismissRecovered,
  onResizePreview,
  onResizeCommit,
  onNotify,
  registerActions,
  t,
}: PtySplitTreeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draggingDivider, setDraggingDivider] = useState<number | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);
  // Unmounting mid-drag releases the listeners without committing a layout.
  useEffect(() => () => stopDragRef.current?.(), []);

  if (isPtyLeaf(node)) {
    const isZoomed = zoomedTerminal === node.terminal;
    const isVisible = !zoomedTerminal || isZoomed;
    return (
      <PtyPane
        leaf={node}
        terminal={terminalsByAddress.get(node.terminal)}
        slotIndex={leafIndexMap.get(node.terminal) ?? 0}
        isFocused={focusedTerminal === node.terminal}
        isZoomed={isZoomed}
        isRecovered={Boolean(recoveredAddresses?.has(node.terminal))}
        prefixActive={prefixActive}
        visible={isVisible}
        focusSeq={focusSeq}
        fontSize={fontSize}
        fontFamily={fontFamily}
        otherTabs={otherTabs}
        onFocus={() => onFocusTerminal(node.terminal)}
        onKey={onKey}
        onToggleZoom={() => onToggleZoom(node.terminal)}
        onClosePane={() => onClosePane(node.terminal)}
        onEndTerminal={() => onEndTerminal(node.terminal)}
        onRenameTerminal={() => onRenameTerminal(node.terminal)}
        onSplit={(dir) => onSplit(node.terminal, dir)}
        onMoveToTab={(targetTabId) => onMoveToTab(node.terminal, targetTabId)}
        onSendCtrlBackslash={() => onSendCtrlBackslash(node.terminal)}
        onDismissRecovered={() => onDismissRecovered?.(node.terminal)}
        onNotify={onNotify}
        registerActions={registerActions}
        t={t}
      />
    );
  }

  const isRow = node.type === 'row';
  const weights = getChildWeights(node.children);
  const hasZoomedInTree = Boolean(zoomedTerminal && subtreeContains(node, zoomedTerminal));
  const hideSelf = Boolean(zoomedTerminal && !hasZoomedInTree);

  const startDrag = (dividerIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    if (!container) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = container.getBoundingClientRect();
    const totalPx = isRow ? rect.width : rect.height;
    if (totalPx <= 0) return;

    const startPos = isRow ? e.clientX : e.clientY;
    const startWeights = weights.slice();
    const pairSum = startWeights[dividerIndex] + startWeights[dividerIndex + 1];
    let latestWeights = startWeights;

    setDraggingDivider(dividerIndex);
    document.body.style.cursor = isRow ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const deltaPx = (isRow ? ev.clientX : ev.clientY) - startPos;
      const deltaPct = (deltaPx / totalPx) * 100;
      const minA = Math.min(MIN_PANE_PCT, pairSum / 2);
      const nextA = Math.max(minA, Math.min(pairSum - minA, startWeights[dividerIndex] + deltaPct));
      const nextB = pairSum - nextA;
      latestWeights = startWeights.slice();
      latestWeights[dividerIndex] = Math.round(nextA * 10) / 10;
      latestWeights[dividerIndex + 1] = Math.round(nextB * 10) / 10;
      onResizePreview(path, latestWeights);
    };

    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      stopDragRef.current = null;
    };
    const finish = () => {
      stop();
      setDraggingDivider(null);
      onResizeCommit(path, latestWeights);
    };
    stopDragRef.current = stop;

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  return (
    <div
      ref={containerRef}
      className={`flex flex-1 min-w-0 min-h-0 ${isRow ? 'flex-row' : 'flex-col'} ${hideSelf ? 'hidden' : ''}`}
    >
      {node.children.map((child, idx) => {
        const childContainsZoom = Boolean(zoomedTerminal && subtreeContains(child, zoomedTerminal));
        const childHidden = Boolean(zoomedTerminal && !childContainsZoom);
        const showDivider = idx < node.children.length - 1 && !zoomedTerminal;
        const childKey = isPtyLeaf(child) ? child.terminal : `split-${path.join('.')}-${idx}`;

        return (
          <React.Fragment key={childKey}>
            <div
              className={`flex min-w-0 min-h-0 ${childHidden ? 'hidden' : ''}`}
              style={{
                flexGrow: zoomedTerminal ? (childContainsZoom ? 1 : 0) : weights[idx],
                flexShrink: 1,
                flexBasis: 0,
              }}
            >
              <PtySplitTree
                node={child}
                path={[...path, idx]}
                terminalsByAddress={terminalsByAddress}
                leafIndexMap={leafIndexMap}
                focusedTerminal={focusedTerminal}
                zoomedTerminal={zoomedTerminal}
                recoveredAddresses={recoveredAddresses}
                prefixActive={prefixActive}
                focusSeq={focusSeq}
                fontSize={fontSize}
                fontFamily={fontFamily}
                otherTabs={otherTabs}
                onFocusTerminal={onFocusTerminal}
                onKey={onKey}
                onToggleZoom={onToggleZoom}
                onClosePane={onClosePane}
                onEndTerminal={onEndTerminal}
                onRenameTerminal={onRenameTerminal}
                onSplit={onSplit}
                onMoveToTab={onMoveToTab}
                onSendCtrlBackslash={onSendCtrlBackslash}
                onDismissRecovered={onDismissRecovered}
                onResizePreview={onResizePreview}
                onResizeCommit={onResizeCommit}
                onNotify={onNotify}
                registerActions={registerActions}
                t={t}
              />
            </div>

            {showDivider && (
              <div
                role="separator"
                aria-orientation={isRow ? 'vertical' : 'horizontal'}
                onPointerDown={(e) => startDrag(idx, e)}
                className={`shrink-0 flex items-center justify-center group select-none ${
                  isRow ? 'w-2 cursor-col-resize' : 'h-2 cursor-row-resize'
                }`}
                title="Drag to resize"
              >
                <div
                  className={`rounded-full transition-colors ${
                    isRow ? 'w-0.5 h-8 group-hover:h-full' : 'h-0.5 w-8 group-hover:w-full'
                  }`}
                  style={{
                    backgroundColor: draggingDivider === idx ? t.blue : t.borderSubtle,
                  }}
                />
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
