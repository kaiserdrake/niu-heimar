import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  EyeOff,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Send,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { PtySessionsState } from '../hooks/usePtySessions';
import { copyTextToClipboard } from '../lib/clipboard';
import type { PtyLeaf, PtySession, PtySessionTab } from '../lib/ptyApi';
import { buildAttachCommand, collectLeaves, terminalDisplayTitle } from '../lib/ptyTree';
import { useConfirm } from '../lib/useConfirm';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import { Modal } from './Modal';
import { ptyTerminalStatusColor } from './PtyPane';

export interface PtySidebarProps {
  pty: PtySessionsState;
  onCollapse: () => void;
  /** Optional hook into PtyView's new-session modal; falls back to an inline modal if omitted. */
  onRequestNewSession?: () => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
  t: ThemeTokens;
}

type OpenMenuState =
  | { kind: 'session'; id: string }
  | { kind: 'tab'; id: string }
  | { kind: 'terminal'; address: string }
  | null;

type DropTarget =
  | { kind: 'session'; id: string }
  | { kind: 'tab'; id: string }
  | null;

type RenameState =
  | { kind: 'session'; id: string; current: string }
  | { kind: 'tab'; id: string; current: string }
  | { kind: 'terminal'; address: string; current: string }
  | null;

const EXPANDED_STORAGE_KEY = 'niu:ptySidebarExpanded';

function readExpandedSessions(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeExpandedSessions(map: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function sessionStatusColor(
  session: PtySession,
  terminalsByAddress: PtySessionsState['terminalsByAddress'],
  t: ThemeTokens
): string {
  let hasBlocked = false;
  let hasRunning = false;
  let hasAny = false;
  for (const tab of session.tabs) {
    for (const leaf of collectLeaves(tab.root)) {
      hasAny = true;
      const term = terminalsByAddress.get(leaf.terminal);
      const st = term?.status?.state || term?.state || '';
      if (st === 'error' || st === 'failed') return t.red;
      if (st === 'blocked' || st === 'waiting' || st === 'recovering') hasBlocked = true;
      else if (st === 'working' || st === 'running' || st === 'active') hasRunning = true;
    }
  }
  if (hasBlocked) return t.yellow;
  if (hasRunning) return t.green;
  return hasAny ? t.textMuted : 'transparent';
}

function sessionTerminalCount(session: PtySession): number {
  let count = 0;
  for (const tab of session.tabs) {
    count += collectLeaves(tab.root).length;
  }
  return count;
}

export function PtySidebar({
  pty,
  onCollapse,
  onRequestNewSession,
  onNotify,
  t,
}: PtySidebarProps) {
  const [query, setQuery] = useState('');
  const [sessionsCollapsed, setSessionsCollapsed] = useState(false);
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>(() =>
    readExpandedSessions()
  );
  const [openMenu, setOpenMenu] = useState<OpenMenuState>(null);
  const [renameTarget, setRenameTarget] = useState<RenameState>(null);
  const [renameValue, setRenameValue] = useState('');
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [newSessionCwd, setNewSessionCwd] = useState('');
  const [dragAddress, setDragAddress] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const initializedSelectedRef = useRef(false);
  const { ask, dialog: confirmDialog } = useConfirm(t);

  const selectedSession = pty.selectedSession;

  // Persist expansion state whenever it changes.
  useEffect(() => {
    writeExpandedSessions(expandedSessions);
  }, [expandedSessions]);

  // Ensure the initially selected session starts expanded unless explicitly collapsed in storage.
  useEffect(() => {
    if (initializedSelectedRef.current) return;
    const sid = selectedSession?.id;
    if (!sid) return;
    initializedSelectedRef.current = true;
    setExpandedSessions((prev) => (sid in prev ? prev : { ...prev, [sid]: true }));
  }, [selectedSession?.id]);

  // Close open row menu on outside click or Escape.
  useEffect(() => {
    if (!openMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest('[data-pty-sidebar-menu]')) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const normalizedQuery = query.trim().toLowerCase();

  const isSessionExpanded = (sessionId: string): boolean => {
    if (normalizedQuery) return true;
    if (sessionId in expandedSessions) return expandedSessions[sessionId];
    return !initializedSelectedRef.current && sessionId === selectedSession?.id;
  };

  const setSessionExpanded = (sessionId: string, expanded: boolean) => {
    setExpandedSessions((prev) => (prev[sessionId] === expanded ? prev : { ...prev, [sessionId]: expanded }));
  };

  const toggleSessionExpanded = (sessionId: string) => {
    setExpandedSessions((prev) => {
      const current =
        sessionId in prev
          ? prev[sessionId]
          : !initializedSelectedRef.current && sessionId === selectedSession?.id;
      return { ...prev, [sessionId]: !current };
    });
  };

  const sessionTree = useMemo(() => {
    return pty.sessions
      .map((session) => {
        const sessionMatches =
          !normalizedQuery || session.name.toLowerCase().includes(normalizedQuery);
        const tabs = session.tabs
          .map((tab, index) => {
            const allLeaves = collectLeaves(tab.root);
            if (sessionMatches) return { tab, index, leaves: allLeaves };
            const tabMatches = tab.name.toLowerCase().includes(normalizedQuery);
            const leaves = tabMatches
              ? allLeaves
              : allLeaves.filter((leaf) => {
                  const term = pty.terminalsByAddress.get(leaf.terminal);
                  const label = terminalDisplayTitle(leaf, term).toLowerCase();
                  return (
                    label.includes(normalizedQuery) ||
                    leaf.terminal.toLowerCase().includes(normalizedQuery)
                  );
                });
            return { tab, index, leaves };
          })
          .filter((group) => sessionMatches || group.leaves.length > 0);

        if (!sessionMatches && tabs.length === 0) return null;
        return { session, tabs };
      })
      .filter(
        (
          entry
        ): entry is {
          session: PtySession;
          tabs: Array<{ tab: PtySessionTab; index: number; leaves: PtyLeaf[] }>;
        } => entry !== null
      );
  }, [pty.sessions, pty.terminalsByAddress, normalizedQuery]);

  const handleOpenNewSession = () => {
    if (onRequestNewSession) {
      onRequestNewSession();
      return;
    }
    setNewSessionName('');
    setNewSessionCwd('');
    setNewSessionOpen(true);
  };

  const handleCreateSessionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSessionName.trim();
    if (!name) return;
    const res = await pty.createSession({
      name,
      ...(newSessionCwd.trim() ? { cwd: newSessionCwd.trim() } : {}),
    });
    if (res) {
      if (res.sessionId) setSessionExpanded(res.sessionId, true);
      setNewSessionOpen(false);
    }
  };

  const handleNewTerminalForSession = async (session: PtySession, explicitTabId?: string) => {
    const targetTabId =
      explicitTabId ??
      (session.id === selectedSession?.id ? pty.selectedTab?.id : undefined) ??
      session.tabs[0]?.id;
    if (!targetTabId) return;
    setSessionExpanded(session.id, true);
    await pty.createTerminal(targetTabId);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const next = renameValue.trim();
    if (!next) return;
    if (renameTarget.kind === 'session') {
      await pty.updateSession(renameTarget.id, { name: next });
    } else if (renameTarget.kind === 'tab') {
      await pty.updateTab(renameTarget.id, { name: next });
    } else {
      await pty.updateTerminal(renameTarget.address, { title: next });
    }
    setRenameTarget(null);
  };

  const handleEndSession = async (session: PtySession) => {
    setOpenMenu(null);
    const count = sessionTerminalCount(session);
    const version = pty.version;
    const ok = await ask({
      title: `End PTY session "${session.name}"?`,
      facts: [
        { label: 'Terminals', value: `${count} terminal${count === 1 ? '' : 's'}` },
      ],
      detail: 'All running programs in this session will be terminated.',
      confirmLabel: 'End session',
      danger: true,
    });
    if (ok) {
      await pty.deleteSession(session.id, version);
    }
  };

  const handleEndTab = async (tab: PtySessionTab) => {
    setOpenMenu(null);
    const count = collectLeaves(tab.root).length;
    const version = pty.version;
    const ok = await ask({
      title: `End tab "${tab.name}"?`,
      facts: [
        { label: 'Terminals', value: `${count} terminal${count === 1 ? '' : 's'}` },
      ],
      detail: 'All running programs in this tab will be terminated.',
      confirmLabel: 'End tab',
      danger: true,
    });
    if (ok) {
      await pty.deleteTab(tab.id, version);
    }
  };

  const handleEndTerminal = async (leaf: PtyLeaf) => {
    setOpenMenu(null);
    const term = pty.terminalsByAddress.get(leaf.terminal);
    const label = terminalDisplayTitle(leaf, term);
    const version = pty.version;
    const ok = await ask({
      title: `End terminal "${label}"?`,
      facts: [
        { label: 'Address', value: leaf.terminal },
        ...(term?.foreground?.name ? [{ label: 'Running', value: term.foreground.name }] : []),
      ],
      detail: 'The shell and any foreground program in this pane will exit.',
      confirmLabel: 'End terminal',
      danger: true,
    });
    if (ok) {
      await pty.deleteTerminal(leaf.terminal, version);
    }
  };

  const handleCopyAttach = async (address: string) => {
    setOpenMenu(null);
    const cmd = buildAttachCommand(address);
    const ok = await copyTextToClipboard(cmd);
    onNotify?.(ok ? `Copied: ${cmd}` : 'Failed to copy attach command', ok ? 'success' : 'error');
  };

  const handleDropOnTab = async (session: PtySession, targetTab: PtySessionTab, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const addr = e.dataTransfer.getData('text/plain') || dragAddress;
    setDragAddress(null);
    setDropTarget(null);
    if (!addr) return;
    if (collectLeaves(targetTab.root).some((l) => l.terminal === addr)) return;
    setSessionExpanded(session.id, true);
    await pty.updateTerminal(addr, { tabId: targetTab.id });
    pty.focusTerminal(addr, { sessionId: session.id, tabId: targetTab.id });
  };

  return (
    <aside
      className="w-64 shrink-0 flex flex-col overflow-hidden select-none"
      style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.borderSubtle}` }}
      aria-label="PTY sessions sidebar"
    >
      {/* Top Search pill + Sidebar collapse toggle (matches Workspace sidebar) */}
      <div className="h-11 px-2.5 flex items-center gap-1.5 shrink-0">
        <div
          className="flex-1 min-w-0 h-8 px-2.5 rounded-lg flex items-center gap-2 text-xs focus-within:outline-2 focus-within:outline-[var(--niu-focus-ring)]"
          style={{
            backgroundColor: t.bgElevated,
            border: `1px solid ${t.borderSubtle}`,
            color: t.textSecondary,
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation();
                setQuery('');
              }
            }}
            placeholder="Search PTYs…"
            aria-label="Search PTY sessions and terminals"
            className="flex-1 min-w-0 bg-transparent outline-none text-[11.5px]"
            style={{ color: t.textPrimary }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="p-0.5 rounded hover:opacity-80"
              style={{ color: t.textMuted }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onCollapse}
          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 niu-hover-surface transition-colors"
          style={{ color: t.textSecondary }}
          title="Hide sidebar"
          aria-label="Hide sidebar"
        >
          <PanelLeft className="w-4 h-4" />
        </button>
      </div>

      {/* Merged PTY Sessions + Terminals Tree (two visual levels) */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5">
        <div>
          <div className="px-1.5 mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setSessionsCollapsed((c) => !c)}
              className="flex items-center gap-1 text-[11px] font-medium hover:opacity-80"
              style={{ color: t.textMuted }}
              aria-expanded={!sessionsCollapsed}
            >
              {sessionsCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              <span>PTY sessions ({pty.sessions.length})</span>
            </button>
            <button
              type="button"
              onClick={handleOpenNewSession}
              className="p-1 rounded niu-hover-surface transition-colors"
              style={{ color: t.textMuted }}
              title="New PTY session (/pty new)"
              aria-label="New PTY session"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {!sessionsCollapsed && (
            <div className="space-y-1">
              {sessionTree.length === 0 ? (
                <div className="px-2 py-2 text-[11px]" style={{ color: t.textMuted }}>
                  {pty.loading ? 'Loading…' : normalizedQuery ? 'No matching sessions or terminals' : 'No PTY sessions yet'}
                </div>
              ) : (
                sessionTree.map(({ session, tabs }) => {
                  const active = session.id === selectedSession?.id;
                  const expanded = isSessionExpanded(session.id);
                  const statusColor = sessionStatusColor(session, pty.terminalsByAddress, t);
                  const count = sessionTerminalCount(session);
                  const showTabLabels = session.tabs.length > 1;
                  const sessionMenuIsOpen = openMenu?.kind === 'session' && openMenu.id === session.id;
                  const defaultDropTab =
                    (active && pty.selectedTab ? pty.selectedTab : session.tabs[0]) ?? null;
                  const isSessionDropTarget =
                    dropTarget?.kind === 'session' && dropTarget.id === session.id;

                  const onSessionKeyDown = (e: React.KeyboardEvent) => {
                    if (e.key === 'ArrowRight' && !expanded) {
                      e.preventDefault();
                      setSessionExpanded(session.id, true);
                    } else if (e.key === 'ArrowLeft' && expanded) {
                      e.preventDefault();
                      setSessionExpanded(session.id, false);
                    }
                  };

                  return (
                    <div key={session.id} className="space-y-0.5">
                      {/* Level 1: Session Row */}
                      <div
                        data-pty-sidebar-menu
                        onDragOver={(e) => {
                          if (!dragAddress || !defaultDropTab) return;
                          e.preventDefault();
                          if (dropTarget?.kind !== 'session' || dropTarget.id !== session.id) {
                            setDropTarget({ kind: 'session', id: session.id });
                          }
                        }}
                        onDragLeave={(e) => {
                          if (
                            dropTarget?.kind === 'session' &&
                            dropTarget.id === session.id &&
                            !e.currentTarget.contains(e.relatedTarget as Node | null)
                          ) {
                            setDropTarget(null);
                          }
                        }}
                        onDrop={(e) => {
                          if (defaultDropTab) void handleDropOnTab(session, defaultDropTab, e);
                        }}
                        className={`relative group rounded-lg flex items-center gap-0.5 px-1 transition-colors ${
                          active ? '' : 'niu-hover-surface'
                        }`}
                        style={{
                          backgroundColor: isSessionDropTarget
                            ? `${t.blue}18`
                            : active
                              ? t.bgElevated
                              : 'transparent',
                          border: active ? `1px solid ${t.borderSubtle}` : '1px solid transparent',
                          outline: isSessionDropTarget ? `1px dashed ${t.blue}` : undefined,
                        }}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSessionExpanded(session.id);
                          }}
                          onKeyDown={onSessionKeyDown}
                          className="w-5 h-5 rounded flex items-center justify-center shrink-0 hover:opacity-80"
                          style={{ color: t.textMuted }}
                          aria-expanded={expanded}
                          aria-label={expanded ? `Collapse ${session.name}` : `Expand ${session.name}`}
                          title={expanded ? `Collapse ${session.name}` : `Expand ${session.name}`}
                        >
                          {expanded ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => pty.selectSession(session.id)}
                          onKeyDown={onSessionKeyDown}
                          className="flex-1 min-w-0 px-1 py-1.5 flex items-center gap-1.5 text-left rounded-md"
                          style={{ color: active ? t.textPrimary : t.textSecondary }}
                          title={`${session.name} · ${session.cwd}`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: statusColor }}
                            aria-hidden={statusColor === 'transparent'}
                          />
                          <span className="text-[12px] font-medium truncate flex-1">{session.name}</span>
                          <span
                            className="text-[10.5px] font-mono shrink-0"
                            style={{ color: t.textMuted }}
                          >
                            {count}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleNewTerminalForSession(session);
                          }}
                          disabled={pty.mutating || session.tabs.length === 0}
                          className={`p-1 rounded niu-hover-surface transition-opacity shrink-0 disabled:opacity-50 ${
                            active || sessionMenuIsOpen
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                          }`}
                          style={{ color: t.textMuted }}
                          title={`New terminal in ${session.name}`}
                          aria-label={`New terminal in ${session.name}`}
                        >
                          <Plus className="w-3 h-3" />
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenu(sessionMenuIsOpen ? null : { kind: 'session', id: session.id });
                          }}
                          className={`p-1 rounded niu-hover-surface transition-opacity shrink-0 ${
                            sessionMenuIsOpen
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                          }`}
                          style={{ color: t.textMuted }}
                          aria-label={`Session actions for ${session.name}`}
                          aria-haspopup="menu"
                          aria-expanded={sessionMenuIsOpen}
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>

                        {sessionMenuIsOpen && (
                          <div
                            role="menu"
                            className="absolute top-full right-1 mt-1 w-44 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              disabled={pty.mutating || session.tabs.length === 0}
                              onClick={() => {
                                setOpenMenu(null);
                                void handleNewTerminalForSession(session);
                              }}
                              className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface disabled:opacity-50"
                              style={{ color: t.textPrimary }}
                            >
                              <Plus className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                              <span>New terminal</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenu(null);
                                setRenameValue(session.name);
                                setRenameTarget({ kind: 'session', id: session.id, current: session.name });
                              }}
                              className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                              style={{ color: t.textPrimary }}
                            >
                              <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                              <span>Rename session</span>
                            </button>
                            <div
                              className="my-1"
                              style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                            />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => void handleEndSession(session)}
                              className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                              style={{ color: t.red }}
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                              <span>End session</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Level 2: Nested Terminals (with small non-collapsible tab labels only when >1 tab) */}
                      {expanded && (
                        <div className="pl-3.5 space-y-0.5 mt-0.5">
                          {tabs.map(({ tab, index, leaves }, groupIdx) => {
                            const isTabActive = active && tab.id === pty.selectedTab?.id;
                            const isTabDropTarget =
                              dropTarget?.kind === 'tab' && dropTarget.id === tab.id;
                            const tabMenuIsOpen = openMenu?.kind === 'tab' && openMenu.id === tab.id;
                            const otherTabs = session.tabs.filter((other) => other.id !== tab.id);

                            return (
                              <div
                                key={tab.id}
                                onDragOver={(e) => {
                                  if (!dragAddress) return;
                                  e.preventDefault();
                                  if (dropTarget?.kind !== 'tab' || dropTarget.id !== tab.id) {
                                    setDropTarget({ kind: 'tab', id: tab.id });
                                  }
                                }}
                                onDragLeave={(e) => {
                                  if (
                                    dropTarget?.kind === 'tab' &&
                                    dropTarget.id === tab.id &&
                                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                                  ) {
                                    setDropTarget(null);
                                  }
                                }}
                                onDrop={(e) => void handleDropOnTab(session, tab, e)}
                                className="rounded-md space-y-0.5 transition-colors"
                                style={{
                                  backgroundColor: isTabDropTarget ? `${t.blue}18` : 'transparent',
                                  outline: isTabDropTarget ? `1px dashed ${t.blue}` : undefined,
                                }}
                              >
                                {showTabLabels && (
                                  <div
                                    data-pty-sidebar-menu
                                    className={`relative group/tab flex items-center gap-1 pr-1 ${
                                      groupIdx === 0 ? 'pt-0.5 pb-0.5' : 'pt-1.5 pb-0.5'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => pty.selectTab(tab.id, session.id)}
                                      className="flex-1 min-w-0 px-1.5 py-0.5 flex items-center gap-1.5 text-left rounded niu-hover-surface transition-colors"
                                      style={{ color: isTabActive ? t.textSecondary : t.textMuted }}
                                      title={`Tab ${index + 1}: ${tab.name} (drop a terminal here to move)`}
                                    >
                                      <span
                                        className="text-[9.5px] font-mono shrink-0"
                                        style={{ color: isTabActive ? t.blue : t.textMuted }}
                                      >
                                        {index + 1}
                                      </span>
                                      <span className="text-[10px] font-medium uppercase tracking-wider truncate">
                                        {tab.name}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenMenu(tabMenuIsOpen ? null : { kind: 'tab', id: tab.id });
                                      }}
                                      className={`p-0.5 rounded niu-hover-surface transition-opacity shrink-0 ${
                                        tabMenuIsOpen
                                          ? 'opacity-100'
                                          : 'opacity-0 group-hover/tab:opacity-100 focus:opacity-100'
                                      }`}
                                      style={{ color: t.textMuted }}
                                      aria-label={`Tab actions for ${tab.name}`}
                                      aria-haspopup="menu"
                                      aria-expanded={tabMenuIsOpen}
                                    >
                                      <MoreHorizontal className="w-3 h-3" />
                                    </button>

                                    {tabMenuIsOpen && (
                                      <div
                                        role="menu"
                                        className="absolute top-full right-1 mt-1 w-44 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                                        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                                      >
                                        <button
                                          type="button"
                                          role="menuitem"
                                          disabled={pty.mutating}
                                          onClick={() => {
                                            setOpenMenu(null);
                                            void handleNewTerminalForSession(session, tab.id);
                                          }}
                                          className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface disabled:opacity-50"
                                          style={{ color: t.textPrimary }}
                                        >
                                          <Plus className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                                          <span>New terminal</span>
                                        </button>
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => {
                                            setOpenMenu(null);
                                            setRenameValue(tab.name);
                                            setRenameTarget({ kind: 'tab', id: tab.id, current: tab.name });
                                          }}
                                          className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                          style={{ color: t.textPrimary }}
                                        >
                                          <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                                          <span>Rename tab</span>
                                        </button>
                                        <div
                                          className="my-1"
                                          style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                                        />
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => void handleEndTab(tab)}
                                          className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                          style={{ color: t.red }}
                                        >
                                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                          <span>End tab</span>
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {leaves.map((leaf) => {
                                  const term = pty.terminalsByAddress.get(leaf.terminal);
                                  const label = terminalDisplayTitle(leaf, term);
                                  const isFocused = isTabActive && pty.focusedTerminal === leaf.terminal;
                                  const dotColor = ptyTerminalStatusColor(term, t);
                                  const menuIsOpen =
                                    openMenu?.kind === 'terminal' && openMenu.address === leaf.terminal;

                                  return (
                                    <div
                                      key={leaf.terminal}
                                      data-pty-sidebar-menu
                                      draggable
                                      onDragStart={(e) => {
                                        setDragAddress(leaf.terminal);
                                        e.dataTransfer.effectAllowed = 'move';
                                        e.dataTransfer.setData('text/plain', leaf.terminal);
                                      }}
                                      onDragEnd={() => {
                                        setDragAddress(null);
                                        setDropTarget(null);
                                      }}
                                      className={`relative group rounded-md flex items-center gap-1 pr-1 transition-colors ${
                                        isFocused ? '' : 'niu-hover-surface'
                                      }`}
                                      style={{
                                        backgroundColor: isFocused ? t.bgElevated : 'transparent',
                                      }}
                                    >
                                      <button
                                        type="button"
                                        onClick={() =>
                                          pty.focusTerminal(leaf.terminal, {
                                            sessionId: session.id,
                                            tabId: tab.id,
                                            bumpFocus: true,
                                          })
                                        }
                                        className="flex-1 min-w-0 px-1.5 py-1 flex items-center gap-1.5 text-left rounded-md"
                                        style={{ color: isFocused ? t.textPrimary : t.textSecondary }}
                                        title={`${label} (${leaf.terminal}) · Drag to move`}
                                      >
                                        <span
                                          className="w-1.5 h-1.5 rounded-full shrink-0"
                                          style={{ backgroundColor: dotColor }}
                                        />
                                        <span className="text-[11.5px] truncate flex-1">{label}</span>
                                        {pty.zoomedByTab[tab.id] && pty.zoomedByTab[tab.id] !== leaf.terminal && (
                                          <span
                                            className="shrink-0"
                                            role="img"
                                            aria-label="Not visible in this layout"
                                            title="Not visible in this layout"
                                          >
                                            <EyeOff className="w-3 h-3" style={{ color: t.textMuted }} />
                                          </span>
                                        )}
                                        <span
                                          className="text-[10px] font-mono shrink-0"
                                          style={{ color: t.cyan }}
                                        >
                                          {leaf.terminal}
                                        </span>
                                      </button>

                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setOpenMenu(
                                            menuIsOpen ? null : { kind: 'terminal', address: leaf.terminal }
                                          );
                                        }}
                                        className={`p-1 rounded niu-hover-surface transition-opacity shrink-0 ${
                                          menuIsOpen
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                                        }`}
                                        style={{ color: t.textMuted }}
                                        aria-label={`Terminal actions for ${leaf.terminal}`}
                                        aria-haspopup="menu"
                                        aria-expanded={menuIsOpen}
                                      >
                                        <MoreHorizontal className="w-3 h-3" />
                                      </button>

                                      {menuIsOpen && (
                                        <div
                                          role="menu"
                                          className="absolute top-full right-1 mt-1 w-48 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                                          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                                        >
                                          <button
                                            type="button"
                                            role="menuitem"
                                            onClick={() => {
                                              setOpenMenu(null);
                                              setRenameValue(leaf.title || label);
                                              setRenameTarget({
                                                kind: 'terminal',
                                                address: leaf.terminal,
                                                current: label,
                                              });
                                            }}
                                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                            style={{ color: t.textPrimary }}
                                          >
                                            <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                                            <span>Rename</span>
                                          </button>

                                          <button
                                            type="button"
                                            role="menuitem"
                                            onClick={() => void handleCopyAttach(leaf.terminal)}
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
                                              setOpenMenu(null);
                                              void pty.sendCtrlBackslash(leaf.terminal);
                                            }}
                                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                            style={{ color: t.textPrimary }}
                                          >
                                            <Send className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                                            <span>Send Ctrl+\</span>
                                          </button>

                                          {otherTabs.length > 0 && (
                                            <>
                                              <div
                                                className="my-1"
                                                style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                                              />
                                              <div
                                                className="px-2.5 py-1 text-[9.5px] uppercase tracking-wider font-semibold"
                                                style={{ color: t.textMuted }}
                                              >
                                                Move to tab
                                              </div>
                                              {otherTabs.map((dest) => (
                                                <button
                                                  key={dest.id}
                                                  type="button"
                                                  role="menuitem"
                                                  onClick={() => {
                                                    setOpenMenu(null);
                                                    void pty.updateTerminal(leaf.terminal, { tabId: dest.id });
                                                  }}
                                                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                                  style={{ color: t.textSecondary }}
                                                >
                                                  <ArrowRightLeft
                                                    className="w-3 h-3 shrink-0"
                                                    style={{ color: t.textMuted }}
                                                  />
                                                  <span className="truncate">{dest.name}</span>
                                                </button>
                                              ))}
                                            </>
                                          )}

                                          <div
                                            className="my-1"
                                            style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                                          />

                                          <button
                                            type="button"
                                            role="menuitem"
                                            onClick={() => void handleEndTerminal(leaf)}
                                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                                            style={{ color: t.red }}
                                          >
                                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                            <span>End terminal</span>
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Rename Modal */}
      {renameTarget && (
        <Modal
          onClose={() => setRenameTarget(null)}
          ariaLabel={
            renameTarget.kind === 'session'
              ? 'Rename PTY session'
              : renameTarget.kind === 'tab'
                ? 'Rename tab'
                : 'Rename terminal'
          }
        >
          <form
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="w-full max-w-sm rounded-xl p-4 shadow-2xl space-y-3"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
              {renameTarget.kind === 'session'
                ? 'Rename PTY session'
                : renameTarget.kind === 'tab'
                  ? 'Rename tab'
                  : 'Rename terminal'}
            </h2>
            <input
              type="text"
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              placeholder="Name"
              className="w-full px-3 py-1.5 rounded-lg text-xs"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.border}`,
                color: t.textPrimary,
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-3 py-1.5 rounded-lg text-xs niu-hover-surface"
                style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!renameValue.trim()}
                className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                Save
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Fallback New Session Modal (used if onRequestNewSession isn't supplied) */}
      {newSessionOpen && (
        <Modal onClose={() => setNewSessionOpen(false)} ariaLabel="New PTY session">
          <form
            onSubmit={(e) => void handleCreateSessionSubmit(e)}
            className="w-full max-w-sm rounded-xl p-4 shadow-2xl space-y-3"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4" style={{ color: t.blue }} />
              <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                New PTY session
              </h2>
            </div>
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px]" style={{ color: t.textSecondary }}>Name</span>
                <input
                  type="text"
                  autoFocus
                  value={newSessionName}
                  onChange={(e) => setNewSessionName(e.target.value)}
                  placeholder="e.g. dev"
                  className="w-full px-3 py-1.5 rounded-lg text-xs"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.border}`,
                    color: t.textPrimary,
                  }}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px]" style={{ color: t.textSecondary }}>Folder (optional)</span>
                <input
                  type="text"
                  value={newSessionCwd}
                  onChange={(e) => setNewSessionCwd(e.target.value)}
                  placeholder="~/WORKSPACE"
                  className="w-full px-3 py-1.5 rounded-lg text-xs font-mono"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.border}`,
                    color: t.textPrimary,
                  }}
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewSessionOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs niu-hover-surface"
                style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!newSessionName.trim() || pty.mutating}
                className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                Create
              </button>
            </div>
          </form>
        </Modal>
      )}

      {confirmDialog}
    </aside>
  );
}
