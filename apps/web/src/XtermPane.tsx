import { copyTextToClipboard } from './lib/clipboard';
import {
  CAPTURE_STOPPED,
  captureTarget,
  deliverCapture,
  endCapture,
  startCapture,
  useCapture,
} from './lib/captureStore';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Circle,
  ClipboardPaste,
  Copy,
  Eraser,
  FileCode,
  FileText,
  LayoutGrid,
  Link2,
  MessageSquarePlus,
  OctagonX,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  TextSelect,
} from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search';
import { addLeftRightMargins } from './lib/xtermMargins';
import { addClipboardWrites } from './lib/xtermClipboard';
import { isSearchHotkey } from './lib/searchHotkey';
import { Terminal, type ITheme } from '@xterm/xterm';
import { hubFetch, readFileAsBase64 } from './api';
import {
  TerminalContextMenu,
  type TerminalContextMenuGroup,
} from './components/TerminalContextMenu';
import { TerminalSearchBar, type TerminalSearchResults } from './components/TerminalSearchBar';

const SEARCH_HIGHLIGHT_LIMIT = 2000;

/** Match highlight colors (#RRGGBB only) that stay readable against the terminal background. */
function searchDecorations(background: string): NonNullable<ISearchOptions['decorations']> {
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background);
  const light = rgb ? rgb.slice(1).reduce((sum, hex) => sum + parseInt(hex, 16), 0) > 382 : false;
  const match = light ? '#fde68a' : '#5c4d1a';
  const active = light ? '#fb923c' : '#a85a00';
  return {
    matchBackground: match,
    matchOverviewRuler: match,
    activeMatchBackground: active,
    activeMatchColorOverviewRuler: active,
  };
}

/** Quote a path for the shell-like prompt line unless it is already safe. */
function quotePathForPrompt(p: string): string {
  if (/^[\w./-]+$/.test(p)) return p;
  return `'${p.replace(/'/g, `'\\''`)}'`;
}

/** Read the current root View Scale factor (1.0 at 100%, 1.25 at 125%). */
function getViewScaleFactor(): number {
  if (typeof document === 'undefined') return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--niu-view-scale').trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** Images on a clipboard that holds no text. Empty when the browser cannot say. */
async function readClipboardImages(): Promise<File[]> {
  if (typeof navigator.clipboard.read !== 'function') return [];
  try {
    const items = await navigator.clipboard.read();
    if (items.some(item => item.types.includes('text/plain'))) return [];
    return await Promise.all(items.flatMap(item => {
      const type = item.types.find(candidate => candidate.startsWith('image/'));
      if (!type) return [];
      return [item.getType(type).then(blob => new File([blob], `pasted-${Date.now()}.${type.slice(6)}`, { type }))];
    }));
  } catch {
    return [];
  }
}

/** Copy text reliably on both HTTPS/localhost and non-HTTPS LAN/Tailscale HTTP origins. */
export interface XtermPaneActions {
  focus: () => void;
  clear: () => void;
  reset: () => void;
  reconnect: () => void;
  scrollToBottom: () => void;
  sendInterrupt: () => void;
  copySelection: () => boolean;
  pasteFromClipboard: () => Promise<void>;
  refit: () => void;
  openSearch: () => void;
}

interface Props {
  /** Optional key interceptor. Return true to consume the event. */
  onKey?: (event: KeyboardEvent) => boolean;
  /** herdr-core terminal id. When set, files pasted or dropped on the pane are staged and typed into it. */
  herdrId?: string;
  /** View-only: keystrokes are not sent to the agent. */
  readOnly?: boolean;
  /** Font size in px (defaults to 12). */
  fontSize?: number;
  /** Font family CSS stack. */
  fontFamily?: string;
  /** Whether the pane is currently visible (e.g. false when hidden behind Stream view). */
  visible?: boolean;
  wsPath: string;
  /** One-shot PTYs acknowledge input readiness after their first resize. */
  initialCommand?: string | null;
  background?: string;
  foreground?: string;
  cursor?: string;
  /** Full xterm palette override (e.g. a light-theme ANSI palette); background/foreground/cursor still win. */
  theme?: ITheme;
  autoFocus?: boolean;
  /** Increment to programmatically focus this terminal pane. */
  focusSeq?: number;
  onFocus?: () => void;
  onExit?: (exitCode: number | null) => void;
  /** Allow TUI multiplexer Alt+* shortcuts (Alt+1..4, Alt+Z, Alt+L, Alt+[/], Alt+W) to bubble without emitting ESC bytes. */
  passthroughAltShortcuts?: boolean;
  /** Enable rich right-click context menu (defaults to true; Shift+Right-Click preserves browser DevTools menu). */
  contextMenu?: boolean;
  /** Optional: send selected terminal text back to ADE prompt composer. */
  onSendSelectionToChat?: (text: string) => void;
  /** Optional: jump to the PTY page. */
  onOpenPtyPage?: () => void;
  /** Optional: toast notification callback for clipboard / action feedback. */
  onNotify?: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  /** Optional: report live connection state to parent. */
  onConnChange?: (conn: 'connecting' | 'open' | 'reconnecting' | 'exited') => void;
  /** Optional: called when Esc is pressed in normal screen buffer (or Shift+Esc). */
  onEscapeNormalBuffer?: () => void;
  /** The parent's currently selected pane: Alt+/ searches it even when no input has focus. */
  active?: boolean;
  /** Floating magnifier over the terminal. Turn off when the parent's title bar has its own. */
  searchButton?: boolean;
  /** Optional imperative actions handle for parent header buttons. */
  actionsRef?: React.MutableRefObject<XtermPaneActions | null>;
}

const DEFAULT_ANSI_THEME: ITheme = {
  background: '#1e2227',
  foreground: '#abb2bf',
  cursor: '#61afef',
  cursorAccent: '#1e2227',
  selectionBackground: 'rgba(97, 175, 239, 0.28)',
  black: '#1e2227',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#abb2bf',
  brightBlack: '#5c6370',
  brightRed: '#e06c75',
  brightGreen: '#98c379',
  brightYellow: '#e5c07b',
  brightBlue: '#61afef',
  brightMagenta: '#c678dd',
  brightCyan: '#56b6c2',
  brightWhite: '#ffffff',
};

export function XtermPane({
  onKey,
  herdrId,
  readOnly = false,
  fontSize = 12,
  fontFamily = '"JetBrainsMono Nerd Font", "JetBrainsMono Nerd Font Mono", "JetBrainsMono NF", "JetBrainsMono NFM", "JetBrains Mono", monospace',
  visible = true,
  wsPath,
  initialCommand,
  background,
  foreground,
  cursor,
  theme,
  autoFocus = false,
  focusSeq = 0,
  onFocus,
  onExit,
  passthroughAltShortcuts = false,
  contextMenu = true,
  onSendSelectionToChat,
  onOpenPtyPage,
  onNotify,
  onConnChange,
  onEscapeNormalBuffer,
  active = false,
  searchButton = true,
  actionsRef,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const stickToBottomRef = useRef(true);
  const sendResizeRef = useRef<(() => void) | null>(null);
  const scrollToBottomRef = useRef<(() => void) | null>(null);
  const reconnectRef = useRef<(() => void) | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchOpenRef = useRef(false);
  const openSearchRef = useRef<(() => void) | null>(null);
  const sendRawInputRef = useRef<((data: string) => boolean) | null>(null);
  const onKeyRef = useRef(onKey);
  const onFocusRef = useRef(onFocus);
  const onExitRef = useRef(onExit);
  const onNotifyRef = useRef(onNotify);
  const onConnChangeRef = useRef(onConnChange);
  const onEscapeNormalBufferRef = useRef(onEscapeNormalBuffer);
  const passthroughAltRef = useRef(passthroughAltShortcuts);
  const readOnlyRef = useRef(readOnly);
  // Set by the terminal effect. Returns null when this pane cannot take files.
  const stageFilesRef = useRef<((files: File[]) => Promise<void> | null) | null>(null);
  const fontSizeRef = useRef(fontSize);
  const fontFamilyRef = useRef(fontFamily);
  onKeyRef.current = onKey;
  onFocusRef.current = onFocus;
  onExitRef.current = onExit;
  onNotifyRef.current = onNotify;
  onConnChangeRef.current = onConnChange;
  onEscapeNormalBufferRef.current = onEscapeNormalBuffer;
  passthroughAltRef.current = passthroughAltShortcuts;
  readOnlyRef.current = readOnly;
  fontSizeRef.current = fontSize;
  fontFamilyRef.current = fontFamily;
  const [attachError, setAttachError] = useState<string | null>(null);
  const [conn, setConn] = useState<'connecting' | 'open' | 'reconnecting' | 'exited'>('connecting');
  // Terminals the hub holds are captured there. The rest (tmux, dependency installs) end with their
  // socket, so their capture reads this pane's buffer and ends with the pane.
  const target = captureTarget(wsPath);
  const { capture, busy: captureBusy } = useCapture(target, visible);
  const [localCapturing, setCapturing] = useState(false);
  const captureStartLineRef = useRef<number | null>(null);
  const capturing = target ? Boolean(capture) : localCapturing;
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCase, setSearchCase] = useState(false);
  const [searchResults, setSearchResults] = useState<TerminalSearchResults>({ index: -1, count: 0 });
  const [altScreen, setAltScreen] = useState(false);
  searchOpenRef.current = searchOpen;
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    selectedText: string;
    isScrolledUp: boolean;
  } | null>(null);

  useEffect(() => {
    onConnChangeRef.current?.(conn);
  }, [conn]);

  const fullTheme: ITheme = {
    ...DEFAULT_ANSI_THEME,
    ...(theme || {}),
    ...(background ? { background, cursorAccent: background } : {}),
    ...(foreground ? { foreground } : {}),
    ...(cursor ? { cursor } : {}),
  };
  const themeRef = useRef(fullTheme);
  themeRef.current = fullTheme;
  const themeKey = JSON.stringify(fullTheme);

  // Terminal + socket lifecycle: only a different target (wsPath / herdrId) recreates them.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: !readOnlyRef.current,
      disableStdin: readOnlyRef.current,
      fontSize: Math.max(8, Math.round(fontSizeRef.current * getViewScaleFactor())),
      lineHeight: 1.2,
      scrollback: 5000,
      fontFamily: fontFamilyRef.current,
      theme: themeRef.current,
      // Required by the search addon to draw match highlights.
      allowProposedApi: true,
    });
    termRef.current = term;
    addLeftRightMargins(term);
    addClipboardWrites(term, () => el.contains(document.activeElement), text => {
      void copyTextToClipboard(text).then(ok => onNotifyRef.current?.(
        ok ? 'Copied to clipboard' : 'The browser blocked a clipboard copy from the terminal', ok ? 'info' : 'error'));
    });

    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    const search = new SearchAddon({ highlightLimit: SEARCH_HIGHLIGHT_LIMIT });
    searchRef.current = search;
    term.loadAddon(search);
    term.open(el);
    const resultsDisp = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setSearchResults({ index: resultIndex, count: resultCount })
    );
    const bufferDisp = term.buffer.onBufferChange((buf) => setAltScreen(buf.type === 'alternate'));

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let retryMs = 1000;
    let exited = false;
    let hasConnected = false;
    let scrollRafId: number | null = null;
    let userScrollIntentUntil = 0;
    let pointerScrolling = false;

    const markUserScrollIntent = (durationMs = 300) => {
      userScrollIntentUntil = Math.max(userScrollIntentUntil, performance.now() + durationMs);
    };

    const isUserScrollActive = () => pointerScrolling || performance.now() < userScrollIntentUntil;

    const isAtBottom = () => {
      const buf = term.buffer.active;
      return buf.viewportY >= buf.baseY - 1;
    };

    const scrollToBottomIfStuck = () => {
      if (disposed || !stickToBottomRef.current || el.offsetHeight === 0) return;
      term.scrollToBottom();
      if (scrollRafId !== null) return;
      scrollRafId = window.requestAnimationFrame(() => {
        scrollRafId = null;
        if (disposed || !stickToBottomRef.current || el.offsetHeight === 0) return;
        term.scrollToBottom();
        const vp = el.querySelector<HTMLElement>('.xterm-viewport');
        if (vp && vp.scrollHeight > vp.clientHeight) {
          vp.scrollTop = vp.scrollHeight;
        }
      });
    };
    scrollToBottomRef.current = scrollToBottomIfStuck;

    const sendResize = () => {
      if (el.offsetHeight === 0 || el.offsetWidth === 0) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      if (stickToBottomRef.current) {
        scrollToBottomIfStuck();
      }
      if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    sendResizeRef.current = sendResize;

    let rafId: number | null = null;
    const scheduleResize = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        sendResize();
      });
    };

    let commandSent = false;
    const connect = () => {
      if (disposed) return;
      setConn(hasConnected ? 'reconnecting' : 'connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${window.location.host}${wsPath}`);
      ws = sock;

      sock.onopen = () => {
        if (disposed) return;
        // The Hub replays recent history on attach, so start from a clean screen on reconnect.
        if (hasConnected) term.reset();
        hasConnected = true;
        retryMs = 1000;
        if (!initialCommand) setConn('open');
        sendResize();
      };

      sock.onmessage = (ev) => {
        if (disposed || ws !== sock) return;
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string; exitCode?: number | null };
          if (msg.type === 'ready' && initialCommand && !commandSent) {
            commandSent = true;
            sock.send(JSON.stringify({ type: 'start', data: initialCommand + '\n' }));
            setConn('open');
            term.focus();
          } else if (msg.type === 'data' && typeof msg.data === 'string') {
            term.write(msg.data, () => {
              scrollToBottomIfStuck();
            });
          } else if (msg.type === 'exit') {
            exited = true;
            if (initialCommand) term.write(`\r\n[Exit ${msg.exitCode}. Click Recheck in Settings → Updates.]\r\n`);
            setConn('exited');
            onExitRef.current?.(typeof msg.exitCode === 'number' ? msg.exitCode : null);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      sock.onclose = () => {
        if (disposed || exited || ws !== sock) return;
        if (initialCommand) {
          // A new connection would create a new shell and could repeat an install.
          term.write('\r\n[Terminal disconnected. Recheck dependencies before retrying.]\r\n');
          setConn('exited');
          return;
        }
        setConn('reconnecting');
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 10000);
      };
    };

    scheduleResize();
    sendRawInputRef.current = (data: string) => {
      if (readOnlyRef.current || !ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify({ type: 'input', data }));
      return true;
    };

    reconnectRef.current = () => {
      if (disposed || initialCommand) return;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      exited = false;
      retryMs = 1000;
      const old = ws;
      ws = null;
      if (old) {
        try {
          old.onclose = null;
          old.close();
        } catch {
          // ignore
        }
      }
      connect();
    };

    connect();
    if (autoFocus) {
      window.setTimeout(() => {
        // Mounting on its own must not pull the cursor out of a note editor.
        if (!disposed && !document.activeElement?.closest('[data-note-window]')) term.focus();
      }, 60);
    }

    const disp = term.onData((data) => {
      if (!readOnlyRef.current && ws && ws.readyState === WebSocket.OPEN) {
        // Focus in/out reports are not typing: they must not pull the view off a search match.
        if (data !== '\x1b[I' && data !== '\x1b[O') {
          stickToBottomRef.current = true;
          scrollToBottomIfStuck();
        }
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const handleScroll = () => {
      if (disposed || el.offsetHeight === 0) return;
      if (isAtBottom()) {
        // While searching, a match near the bottom must not re-arm the stick.
        if (!searchOpenRef.current) stickToBottomRef.current = true;
      } else if (isUserScrollActive()) {
        stickToBottomRef.current = false;
      }
    };
    const onWheel = () => markUserScrollIntent(300);
    const onTouch = () => markUserScrollIntent(500);
    const onKeyDownScroll = (e: KeyboardEvent) => {
      if (
        e.shiftKey &&
        (e.key === 'PageUp' ||
          e.key === 'PageDown' ||
          e.key === 'Home' ||
          e.key === 'End' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown')
      ) {
        markUserScrollIntent(300);
      }
    };
    const onViewportPointerDown = () => {
      pointerScrolling = true;
    };
    const onWindowPointerUp = () => {
      if (!pointerScrolling) return;
      pointerScrolling = false;
      markUserScrollIntent(250);
    };

    const scrollDisp = term.onScroll(handleScroll);
    const viewport = el.querySelector<HTMLElement>('.xterm-viewport');
    viewport?.addEventListener('scroll', handleScroll, { passive: true });
    viewport?.addEventListener('pointerdown', onViewportPointerDown, { passive: true });
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerUp, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true, capture: true });
    el.addEventListener('touchstart', onTouch, { passive: true, capture: true });
    el.addEventListener('touchmove', onTouch, { passive: true, capture: true });
    el.addEventListener('keydown', onKeyDownScroll, true);

    const handleFocusDom = () => onFocusRef.current?.();
    const textarea = el.querySelector('textarea');
    textarea?.addEventListener('focus', handleFocusDom);

    // Reliable terminal clipboard shortcuts:
    // - Ctrl+Shift+C: always copy selection (never sends SIGINT)
    // - Ctrl+C: copy when text is selected, otherwise send SIGINT (^C) as normal
    // - Ctrl+Shift+V: paste from clipboard without sending ^V
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;
      if (onKeyRef.current?.(ev)) { ev.preventDefault(); return false; }
      const isYenKey =
        ev.code === 'IntlYen' || ev.code === 'Backslash' || ev.key === '¥' || ev.key === '\\';
      // Always let Ctrl+¥ bubble to window for Quake terminal toggle (and never emit SIGQUIT ^\)
      if (ev.ctrlKey && !ev.altKey && !ev.metaKey && isYenKey) {
        return false;
      }
      // Alt+Shift+E toggles between a floating note editor and this terminal.
      if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'KeyE') {
        return false;
      }
      // Single hide shortcut: Esc on normal screen buffer (passes through to Vim/less/htop in alternate buffer)
      if (ev.key === 'Escape' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey && onEscapeNormalBufferRef.current) {
        if (term.buffer.active.type !== 'alternate') {
          ev.preventDefault();
          onEscapeNormalBufferRef.current();
          return false;
        }
        return true;
      }
      if (isSearchHotkey(ev)) {
        ev.preventDefault();
        openSearchRef.current?.();
        return false;
      }
      if (
        passthroughAltRef.current &&
        ev.altKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        /^[1-4zZlLwW[\]]$/.test(ev.key)
      ) {
        return false;
      }
      const isCtrlShift = ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey;
      const isCtrlOnly = ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey;
      if ((isCtrlShift || isCtrlOnly) && (ev.key === 'C' || ev.key === 'c')) {
        if (term.hasSelection()) {
          ev.preventDefault();
          copyTextToClipboard(term.getSelection());
          if (isCtrlOnly) term.clearSelection();
          return false;
        }
        if (isCtrlShift) {
          ev.preventDefault();
          return false;
        }
      }
      // Leave the key to the browser: its own paste event needs no clipboard permission.
      if (isCtrlShift && (ev.key === 'V' || ev.key === 'v')) return false;
      return true;
    });

    // Files (pasted screenshots, dropped files) cannot travel through the pty byte stream.
    // Stage them with hc put and type their paths into the prompt instead.
    const acceptsFiles = () => Boolean(herdrId) && !readOnlyRef.current;
    const stageAndType = async (files: File[]) => {
      if (!herdrId || files.length === 0) return;
      try {
        const payload = await Promise.all(
          files.map(async (file) => ({
            name: file.name || `pasted-${Date.now()}`,
            mimeType: file.type || 'application/octet-stream',
            dataBase64: await readFileAsBase64(file),
          }))
        );
        const uploaded = await hubFetch<{ attachments: Array<{ id: string; name: string }> }>('/api/attachments', {
          method: 'POST',
          body: JSON.stringify({ files: payload }),
        });
        // Keep the PTY guard even if the target lost its membership since attach.
        const stage = wsPath.startsWith('/ws/pty/') ? 'stage?pty=1' : 'stage';
        const staged = await hubFetch<{ paths: string[] }>(`/api/hc/${encodeURIComponent(herdrId)}/${stage}`, {
          method: 'POST',
          body: JSON.stringify({ attachments: uploaded.attachments }),
        });
        if (disposed) return;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: `${staged.paths.map(quotePathForPrompt).join(' ')} ` }));
        }
        setAttachError(null);
        term.focus();
      } catch (err: unknown) {
        if (!disposed) setAttachError(err instanceof Error ? err.message : String(err));
      }
    };

    stageFilesRef.current = (files) => (acceptsFiles() ? stageAndType(files) : null);

    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (!acceptsFiles() || !files || files.length === 0) return;
      e.preventDefault();
      e.stopPropagation(); // keep xterm from receiving the paste
      void stageAndType(Array.from(files));
    };
    const onDragOver = (e: DragEvent) => {
      if (acceptsFiles() && e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      const files = e.dataTransfer?.files;
      if (!acceptsFiles() || !files || files.length === 0) return;
      e.preventDefault();
      e.stopPropagation(); // stop the grid's drop handler from also attaching to the composer
      void stageAndType(Array.from(files));
    };
    el.addEventListener('paste', onPaste, true);
    el.addEventListener('dragover', onDragOver, true);
    el.addEventListener('drop', onDrop, true);

    const handleWindowResize = () => {
      const scaledFont = Math.max(8, Math.round(fontSizeRef.current * getViewScaleFactor()));
      if (term.options.fontSize !== scaledFont) {
        term.options.fontSize = scaledFont;
      }
      scheduleResize();
    };
    const ro = new ResizeObserver(() => scheduleResize());
    ro.observe(el);
    window.addEventListener('resize', handleWindowResize);
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!disposed) scheduleResize();
      });
    }

    return () => {
      disposed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (scrollRafId !== null) window.cancelAnimationFrame(scrollRafId);
      ro.disconnect();
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
      textarea?.removeEventListener('focus', handleFocusDom);
      viewport?.removeEventListener('scroll', handleScroll);
      viewport?.removeEventListener('pointerdown', onViewportPointerDown);
      el.removeEventListener('wheel', onWheel, true);
      el.removeEventListener('touchstart', onTouch, true);
      el.removeEventListener('touchmove', onTouch, true);
      el.removeEventListener('keydown', onKeyDownScroll, true);
      el.removeEventListener('paste', onPaste, true);
      el.removeEventListener('dragover', onDragOver, true);
      el.removeEventListener('drop', onDrop, true);
      scrollDisp.dispose();
      disp.dispose();
      resultsDisp.dispose();
      bufferDisp.dispose();
      searchRef.current = null;
      setSearchOpen(false);
      setAltScreen(false);
      ws?.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      sendResizeRef.current = null;
      scrollToBottomRef.current = null;
    };
    // theme/readOnly/font are read via refs and applied live by the effects below, so they are not deps here.
  }, [herdrId, wsPath, initialCommand]);

  // Live theme updates (no reconnect, scrollback kept).
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = themeRef.current;
  }, [themeKey]);

  // Live font family & size updates (scaled by root View Scale since container counter-zooms to 1:1).
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = Math.max(8, Math.round(fontSize * getViewScaleFactor()));
    term.options.fontFamily = fontFamily;
    sendResizeRef.current?.();
  }, [fontSize, fontFamily]);

  // When switching back from Stream -> PTY, refit and auto-scroll to bottom unless user anchored higher.
  useEffect(() => {
    if (!visible) return;
    let raf2: number | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      sendResizeRef.current?.();
      raf2 = window.requestAnimationFrame(() => {
        scrollToBottomRef.current?.();
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    };
  }, [visible]);

  // Live read-only toggle.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.disableStdin = readOnly;
    term.options.cursorBlink = !readOnly;
  }, [readOnly]);

  // Programmatic focus trigger (e.g., jumping from ATTENTION NEEDED to an agent's PTY).
  useEffect(() => {
    if (!focusSeq || !visible) return;
    const raf = window.requestAnimationFrame(() => {
      termRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusSeq, visible]);

  // Terminal search over xterm's buffer (screen plus scrollback).
  const runSearch = (query: string, direction: 'older' | 'newer', matchCase = searchCase) => {
    const term = termRef.current;
    const search = searchRef.current;
    if (!term || !search) return;
    if (!query) {
      search.clearDecorations();
      term.clearSelection();
      setSearchResults({ index: -1, count: 0 });
      return;
    }
    const options: ISearchOptions = {
      caseSensitive: matchCase,
      decorations: searchDecorations(fullTheme.background ?? ''),
    };
    const found = direction === 'older' ? search.findPrevious(query, options) : search.findNext(query, options);
    // Hold the view on the match while output keeps arriving.
    if (found) stickToBottomRef.current = false;
  };

  const focusSearchInput = () => {
    // Deferred: context menu close and pane activation both move focus to the terminal first.
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 60);
  };

  const openSearch = () => {
    const selected = termRef.current?.getSelection().trim() ?? '';
    const query = selected && !selected.includes('\n') ? selected : searchQuery;
    searchOpenRef.current = true;
    setSearchOpen(true);
    setSearchQuery(query);
    setAltScreen(termRef.current?.buffer.active.type === 'alternate');
    runSearch(query, 'older');
    focusSearchInput();
  };
  openSearchRef.current = openSearch;

  const closeSearch = () => {
    searchOpenRef.current = false;
    setSearchOpen(false);
    searchRef.current?.clearDecorations();
    const term = termRef.current;
    if (!term) return;
    // A leftover selection would turn the next Ctrl+C into a copy instead of an interrupt.
    term.clearSelection();
    const buf = term.buffer.active;
    stickToBottomRef.current = buf.viewportY >= buf.baseY - 1;
    term.focus();
  };

  // Alt+/ for the selected pane when focus is outside any terminal or text field.
  useEffect(() => {
    if (!active || !visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSearchHotkey(e) || e.defaultPrevented || !containerRef.current?.offsetHeight) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .xterm')) return;
      e.preventDefault();
      openSearchRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, visible]);

  // Imperative actions handle for parent controls (Quake header bar, etc.)
  const copySelectionAction = () => {
    const term = termRef.current;
    if (!term || !term.hasSelection()) return false;
    const sel = term.getSelection();
    if (!sel) return false;
    copyTextToClipboard(sel);
    term.clearSelection();
    onNotifyRef.current?.('Copied selection to clipboard', 'info');
    return true;
  };

  /** Used by the Paste menu item, which gets no paste event and so needs clipboard permission. */
  const pasteFromClipboardAction = async () => {
    const term = termRef.current;
    if (!term || readOnlyRef.current) return;
    const fail = (reason: string) => onNotifyRef.current?.(`Paste failed: ${reason}`, 'error');
    if (!navigator.clipboard?.readText) return fail('the browser only allows clipboard reads over HTTPS');
    try {
      const images = await readClipboardImages();
      const staged = images.length ? stageFilesRef.current?.(images) : null;
      if (staged) return await staged;
      const text = await navigator.clipboard.readText();
      if (!text) return fail('the clipboard has no text or image');
      term.paste(text);
      term.focus();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return fail('the browser blocks clipboard access for this site. Use Ctrl+Shift+V, or allow Clipboard in site settings');
      }
      fail(err instanceof Error ? err.message : 'clipboard read blocked');
    }
  };

  const clearTerminalAction = () => {
    const term = termRef.current;
    if (!term) return;
    term.clear();
    if (!readOnlyRef.current && term.buffer.active.type === 'normal') {
      sendRawInputRef.current?.('\x0c');
    }
    term.focus();
  };

  const resetTerminalAction = () => {
    const term = termRef.current;
    if (!term) return;
    term.reset();
    sendResizeRef.current?.();
    term.focus();
  };

  const scrollToBottomAction = () => {
    stickToBottomRef.current = true;
    scrollToBottomRef.current?.();
    termRef.current?.focus();
  };

  const sendInterruptAction = () => {
    if (sendRawInputRef.current?.('\x03')) {
      termRef.current?.focus();
    }
  };

  const reconnectAction = () => {
    reconnectRef.current?.();
    termRef.current?.focus();
  };

  const captureFailed = (what: string) => (err: unknown) =>
    onNotifyRef.current?.(`${what}: ${err instanceof Error ? err.message : String(err)}`, 'error');

  const startCaptureAction = () => {
    const term = termRef.current;
    if (!term) return;
    if (target) {
      term.focus();
      startCapture(target).then(
        () => onNotifyRef.current?.('Capture started — run commands, then right-click → End Capture', 'info'),
        captureFailed('Capture did not start')
      );
      return;
    }
    const buf = term.buffer.active;
    // Record the exact rendered buffer line where the current prompt sits
    captureStartLineRef.current = buf.baseY + buf.cursorY;
    setCapturing(true);
    onNotifyRef.current?.('Capture started — run commands, then right-click → End Capture', 'info');
    term.focus();
  };

  const endCaptureAction = (sendToAde = false) => {
    if (target) {
      const send = sendToAde ? onSendSelectionToChat : undefined;
      endCapture(target).then(async result => {
        if (!result) return;
        await deliverCapture(result, onNotifyRef.current, send);
        if (!send) termRef.current?.focus();
      }, captureFailed('Capture did not end'));
      return;
    }
    const startLine = captureStartLineRef.current;
    captureStartLineRef.current = null;
    setCapturing(false);
    const term = termRef.current;
    if (!term || startLine === null) {
      onNotifyRef.current?.('Capture ended — no output was recorded', 'info');
      return;
    }

    const buf = term.buffer.active;
    // Exclude the live active prompt line at cursorY (which may contain an idle prompt or ghost autosuggestion)
    const endLine = Math.min(buf.length, buf.baseY + buf.cursorY);
    const lines: string[] = [];
    for (let i = Math.max(0, startLine); i < endLine; i++) {
      const line = buf.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length > 0) {
        lines[lines.length - 1] += text;
      } else {
        lines.push(text);
      }
    }

    while (lines.length > 0 && !lines[0].trim()) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    const cleaned = lines.join('\n');

    if (!cleaned) {
      onNotifyRef.current?.('Capture ended — no completed command output was recorded', 'info');
      term.focus();
      return;
    }

    copyTextToClipboard(cleaned);
    const lineCount = lines.length;
    if (sendToAde && onSendSelectionToChat) {
      onSendSelectionToChat(cleaned);
      onNotifyRef.current?.(
        `Captured ${lineCount} line${lineCount === 1 ? '' : 's'} — copied & sent to ADE`,
        'success'
      );
    } else {
      onNotifyRef.current?.(
        `Captured ${lineCount} line${lineCount === 1 ? '' : 's'} — copied to clipboard`,
        'success'
      );
      term.focus();
    }
  };

  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      focus: () => termRef.current?.focus(),
      clear: clearTerminalAction,
      reset: resetTerminalAction,
      reconnect: reconnectAction,
      scrollToBottom: scrollToBottomAction,
      sendInterrupt: sendInterruptAction,
      copySelection: copySelectionAction,
      pasteFromClipboard: pasteFromClipboardAction,
      refit: () => sendResizeRef.current?.(),
      openSearch: () => openSearchRef.current?.(),
    };
    return () => {
      if (actionsRef.current) actionsRef.current = null;
    };
  }, [actionsRef]);

  const contextMenuGroups = useMemo<TerminalContextMenuGroup[]>(() => {
    if (!ctxMenu) return [];
    const selected = ctxMenu.selectedText;
    const hasSelection = selected.length > 0;
    const urlMatch = hasSelection ? /https?:\/\/[^\s'"`<>)]+/i.exec(selected) : null;
    const pathMatch =
      !urlMatch && hasSelection
        ? /(?:\.{0,2}\/|~\/)[\w./-]+(?::\d+(?::\d+)?)?/.exec(selected)
        : null;
    const extractedTarget = urlMatch?.[0] || pathMatch?.[0] || null;
    const isUrl = Boolean(urlMatch);

    const group1: TerminalContextMenuGroup = {
      id: 'clipboard',
      items: [
        {
          id: 'copy',
          label: 'Copy',
          icon: <Copy className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+Shift+C',
          disabled: !hasSelection,
          onSelect: () => {
            copySelectionAction();
            termRef.current?.focus();
          },
        },
        ...(extractedTarget
          ? [
              {
                id: 'copy-extracted',
                label: isUrl ? 'Copy URL' : 'Copy Path',
                icon: isUrl ? <Link2 className="w-3.5 h-3.5" /> : <FileCode className="w-3.5 h-3.5" />,
                onSelect: () => {
                  copyTextToClipboard(extractedTarget);
                  onNotifyRef.current?.(`Copied ${isUrl ? 'URL' : 'path'}`, 'info');
                  termRef.current?.focus();
                },
              },
            ]
          : []),
        {
          id: 'paste',
          label: 'Paste',
          icon: <ClipboardPaste className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+Shift+V',
          disabled: readOnly,
          onSelect: () => {
            void pasteFromClipboardAction();
          },
        },
        {
          id: 'find',
          label: 'Find…',
          icon: <Search className="w-3.5 h-3.5" />,
          shortcut: 'Alt+/',
          onSelect: () => openSearchRef.current?.(),
        },
        {
          id: 'select-all',
          label: 'Select All',
          icon: <TextSelect className="w-3.5 h-3.5" />,
          onSelect: () => {
            termRef.current?.selectAll();
            termRef.current?.focus();
          },
        },
      ],
    };

    const group2: TerminalContextMenuGroup = {
      id: 'buffer',
      items: [
        ...(!capturing
          ? [
              {
                id: 'start-capture',
                label: 'Start Capture',
                icon: <Circle className="w-3 h-3 fill-current" />,
                accentColor: 'var(--niu-red, #e06c75)',
                disabled: Boolean(captureBusy),
                onSelect: startCaptureAction,
              },
            ]
          : [
              {
                id: 'end-capture',
                label: 'End Capture (Copy)',
                icon: <Square className="w-3 h-3 fill-current" />,
                accentColor: 'var(--niu-red, #e06c75)',
                disabled: Boolean(captureBusy),
                onSelect: () => endCaptureAction(false),
              },
              ...(onSendSelectionToChat
                ? [
                    {
                      id: 'end-capture-ade',
                      label: 'End Capture & Send to ADE',
                      icon: <MessageSquarePlus className="w-3.5 h-3.5" />,
                      accentColor: 'var(--niu-cyan, #56b6c2)',
                      disabled: Boolean(captureBusy),
                      onSelect: () => endCaptureAction(true),
                    },
                  ]
                : []),
            ]),
        ...(hasSelection && onSendSelectionToChat
          ? [
              {
                id: 'send-to-ade',
                label: 'Send Selection to ADE',
                icon: <MessageSquarePlus className="w-3.5 h-3.5" />,
                accentColor: 'var(--niu-cyan, #56b6c2)',
                onSelect: () => {
                  onSendSelectionToChat(selected);
                },
              },
            ]
          : []),
        {
          id: 'scroll-bottom',
          label: 'Scroll to Bottom',
          icon: <ArrowDownToLine className="w-3.5 h-3.5" />,
          dot: ctxMenu.isScrolledUp,
          onSelect: scrollToBottomAction,
        },
        {
          id: 'copy-visible',
          label: 'Copy Visible Output',
          icon: <FileText className="w-3.5 h-3.5" />,
          onSelect: () => {
            const term = termRef.current;
            if (!term) return;
            const buf = term.buffer.active;
            const start = Math.max(0, buf.length - 200);
            const lines: string[] = [];
            for (let i = start; i < buf.length; i++) {
              lines.push(buf.getLine(i)?.translateToString(true) ?? '');
            }
            while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
            while (lines.length > 0 && !lines[0].trim()) lines.shift();
            const text = lines.join('\n');
            if (text) {
              copyTextToClipboard(text);
              onNotifyRef.current?.('Copied terminal output to clipboard', 'info');
            }
            term.focus();
          },
        },
        {
          id: 'clear',
          label: 'Clear Terminal',
          icon: <Eraser className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+L',
          onSelect: clearTerminalAction,
        },
      ],
    };

    const group3: TerminalContextMenuGroup = {
      id: 'process',
      items: [
        {
          id: 'interrupt',
          label: 'Send Interrupt (^C)',
          icon: <OctagonX className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+C',
          disabled: readOnly || conn !== 'open',
          accentColor: readOnly || conn !== 'open' ? undefined : 'var(--niu-yellow, #e5c07b)',
          onSelect: sendInterruptAction,
        },
        {
          id: 'reset',
          label: 'Reset Terminal',
          icon: <RotateCcw className="w-3.5 h-3.5" />,
          onSelect: resetTerminalAction,
        },
        {
          id: 'reconnect',
          label: 'Reconnect TUI',
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          accentColor: conn === 'exited' || conn === 'reconnecting' ? 'var(--niu-yellow, #e5c07b)' : undefined,
          onSelect: reconnectAction,
        },
      ],
    };

    const groups: TerminalContextMenuGroup[] = [group1, group2, group3];
    if (onOpenPtyPage) {
      groups.push({
        id: 'workspace',
        items: [
          {
            id: 'open-pty-page',
            label: 'Open PTY page',
            icon: <LayoutGrid className="w-3.5 h-3.5" />,
            onSelect: onOpenPtyPage,
          },
        ],
      });
    }
    return groups;
  }, [ctxMenu, readOnly, conn, capturing, captureBusy, wsPath, onSendSelectionToChat, onOpenPtyPage]);

  return (
    <div className="group/term relative h-full w-full">
      <div
        ref={containerRef}
        onMouseDown={(e) => {
          // Guard button === 0 so right-clicking preserves text selection for Copy / Send to ADE
          if (e.button !== 0) return;
          termRef.current?.focus();
          onFocusRef.current?.();
        }}
        onContextMenu={(e) => {
          if (!contextMenu || e.shiftKey) return;
          e.preventDefault();
          e.stopPropagation();
          const term = termRef.current;
          const selectedText = term?.hasSelection() ? term.getSelection().trim() : '';
          const buf = term?.buffer.active;
          const isScrolledUp = buf ? buf.viewportY < buf.baseY - 1 : false;
          setCtxMenu({ x: e.clientX, y: e.clientY, selectedText, isScrolledUp });
        }}
        className="h-full w-full overflow-hidden"
        style={{
          backgroundColor: fullTheme.background,
          // Counter-zoom xterm back to effective 1.0 scale so mouse selection coordinates stay exact
          // when root View Scale != 100%, while fontSize is scaled natively by --niu-view-scale.
          zoom: 'calc(1 / var(--niu-view-scale, 1))',
        }}
      />
      {searchOpen ? (
        <TerminalSearchBar
          inputRef={searchInputRef}
          query={searchQuery}
          results={searchResults}
          caseSensitive={searchCase}
          screenOnly={altScreen}
          limit={SEARCH_HIGHLIGHT_LIMIT}
          background={fullTheme.background ?? '#1e2227'}
          foreground={fullTheme.foreground ?? '#abb2bf'}
          onQueryChange={(query) => {
            setSearchQuery(query);
            runSearch(query, 'older');
          }}
          onToggleCase={() => {
            setSearchCase(!searchCase);
            runSearch(searchQuery, 'older', !searchCase);
            searchInputRef.current?.focus();
          }}
          onOlder={() => runSearch(searchQuery, 'older')}
          onNewer={() => runSearch(searchQuery, 'newer')}
          onClose={closeSearch}
        />
      ) : (
        searchButton &&
        !capturing &&
        conn === 'open' && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => {
              onFocusRef.current?.();
              openSearch();
            }}
            title="Find in terminal (Alt+/)"
            aria-label="Find in terminal"
            className="absolute top-1 right-3 p-1 rounded-md z-10 cursor-pointer opacity-35 group-hover/term:opacity-80 hover:!opacity-100"
            style={{ backgroundColor: fullTheme.background, color: fullTheme.foreground }}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
        )
      )}
      {ctxMenu && (
        <TerminalContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          groups={contextMenuGroups}
          onClose={() => {
            setCtxMenu(null);
            termRef.current?.focus();
          }}
        />
      )}
      {(capturing || captureBusy) && (
        <button
          type="button"
          disabled={Boolean(captureBusy)}
          onClick={() => endCaptureAction(false)}
          title="Click to end capture and copy output to clipboard"
          className="absolute top-2 right-2 px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1.5 z-10 cursor-pointer hover:opacity-90"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--niu-red) 18%, transparent)',
            color: 'var(--niu-red)',
            border: '1px solid color-mix(in srgb, var(--niu-red) 50%, transparent)',
          }}
        >
          <span className={`w-2 h-2 rounded-full bg-current ${capture?.state === 'ended' ? '' : 'animate-pulse'}`} />
          <span>
            {captureBusy === 'starting'
              ? 'Starting capture…'
              : captureBusy === 'ending'
                ? 'Preparing capture…'
                : capture?.state === 'ended'
                  ? `Capture stopped${capture.reason ? ` (${CAPTURE_STOPPED[capture.reason]})` : ''} — Copy`
                  : 'Capturing… End & Copy'}
          </span>
        </button>
      )}
      {!capturing && !captureBusy && (conn === 'reconnecting' || conn === 'exited') && (
        <div
          role="status"
          className="absolute top-2 right-2 px-2 py-1 rounded text-[11px] font-mono pointer-events-none z-10"
          style={{
            backgroundColor: conn === 'exited'
              ? 'color-mix(in srgb, var(--niu-text-muted) 22%, transparent)'
              : 'color-mix(in srgb, var(--niu-yellow) 18%, transparent)',
            color: conn === 'exited' ? fullTheme.foreground : 'var(--niu-yellow)',
            border: `1px solid ${conn === 'exited'
              ? 'color-mix(in srgb, var(--niu-text-muted) 45%, transparent)'
              : 'color-mix(in srgb, var(--niu-yellow) 45%, transparent)'}`,
          }}
        >
          {conn === 'exited' ? 'Process exited' : 'Disconnected, reconnecting…'}
        </div>
      )}
      {attachError && (
        <button
          type="button"
          onClick={() => setAttachError(null)}
          className="absolute bottom-2 left-2 right-2 px-2 py-1 rounded text-left text-[11px] font-mono"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--niu-red) 16%, transparent)',
            color: 'var(--niu-red)',
            border: '1px solid color-mix(in srgb, var(--niu-red) 45%, transparent)',
          }}
          title="Click to dismiss"
        >
          Attachment failed: {attachError}
        </button>
      )}
    </div>
  );
}
