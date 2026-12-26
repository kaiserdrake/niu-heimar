import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  Download,
  Keyboard,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import { Modal } from '../components/Modal';
import { PtySplitTree } from '../components/PtyPane';
import { TUI_LAYOUT_OPTIONS, TuiLayoutIcon } from '../components/TuiLayoutIcons';
import type { PtySessionsState } from '../hooks/usePtySessions';
import { copyTextToClipboard } from '../lib/clipboard';
import type { PtyDirection, PtyNode, PtyPreset, PtySession, PtySessionTab } from '../lib/ptyApi';
import {
  initialPtyKeyState,
  ptyKeyName,
  readPtyKeySwitches,
  stepPtyKeys,
  type PtyBinding,
  type PtyKeyState,
} from '../lib/ptyKeys';
import {
  applyLocalResize,
  buildAttachCommand,
  buildTmuxLayoutCommand,
  collectLeaves,
  findLeaf,
  findResizeTarget,
  findSpatialNeighbor,
  hasRunningProgram,
  PTY_PRESET_CYCLE,
  terminalDisplayTitle,
} from '../lib/ptyTree';
import { useConfirm } from '../lib/useConfirm';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import type { XtermPaneActions } from '../XtermPane';

export type PtyCommandAction =
  | { type: 'new-session' }
  | { type: 'open-session'; sessionId: string }
  | { type: 'new-tab' }
  | { type: 'split-right' }
  | { type: 'split-down' }
  | { type: 'layout'; preset: PtyPreset | '2x2' }
  | { type: 'zoom' }
  | { type: 'next-pane' }
  | { type: 'prev-pane' }
  | { type: 'rename-tab' }
  | { type: 'rename-session' }
  | { type: 'copy-attach' }
  | { type: 'copy-tmux' }
  | { type: 'adopt' }
  | { type: 'kill-terminal' }
  | { type: 'kill-tab' }
  | { type: 'kill-session' }
  | { type: 'keys' };

export interface PtyCommandHandle {
  run: (action: PtyCommandAction) => void;
  newSession: () => void;
  openSession: (sessionId: string) => void;
  newTab: () => void;
  splitRight: () => void;
  splitDown: () => void;
  applyPreset: (preset: PtyPreset | '2x2') => void;
  toggleZoom: () => void;
  focusNextPane: () => void;
  focusPrevPane: () => void;
  renameTab: () => void;
  renameSession: () => void;
  copyAttach: () => void;
  copyTmuxLayout: () => void;
  adoptShell: () => void;
  killTerminal: () => void;
  killTab: () => void;
  killSession: () => void;
  showKeys: () => void;
}

export interface PtyViewProps {
  pty: PtySessionsState;
  fontSize: number;
  fontFamily: string;
  paneGaps?: boolean;
  leftOpen?: boolean;
  onOpenSidebar?: () => void;
  /** Called by `prefix d` to leave the PTY page while keeping all shells running. */
  onLeavePage?: () => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
  /** Imperative command surface for §9 palette commands. */
  commandRef?: React.MutableRefObject<PtyCommandHandle | null>;
  /** Optional queued palette command executed on mount or seq change (for cross-view palette jumps). */
  pendingCommand?: { action: PtyCommandAction; seq: number } | null;
  onPendingCommandHandled?: () => void;
  /** Suppress prefix bindings while the command palette or Quake drawer is open. */
  paletteOpen?: boolean;
  quakeOpen?: boolean;
  t: ThemeTokens;
}

interface AdoptableTerminal {
  address: string;
  name?: string | null;
  cwd?: string;
}

type RenameModalState =
  | { kind: 'session'; id: string; title: string; initial: string }
  | { kind: 'tab'; id: string; title: string; initial: string }
  | { kind: 'terminal'; address: string; title: string; initial: string }
  | null;

const DIRECT_BINDING_GROUPS: Array<{
  label: string;
  keys: string;
  bindings: PtyBinding[];
}> = [
  { label: 'Previous / next tab', keys: 'Shift+Left / Shift+Right', bindings: ['previous-tab-direct', 'next-tab-direct'] },
  { label: 'Move focus between panes', keys: 'Alt+Arrows', bindings: ['focus-left', 'focus-right', 'focus-up', 'focus-down'] },
  { label: 'Focus pane by number', keys: 'Alt+1 – Alt+4', bindings: ['focus-1', 'focus-2', 'focus-3', 'focus-4'] },
  { label: 'Zoom focused pane', keys: 'Alt+Z', bindings: ['zoom-direct'] },
  { label: 'Cycle layout preset', keys: 'Alt+[ / Alt+]', bindings: ['cycle-layout-reverse', 'cycle-layout'] },
];

const PREFIX_BINDING_ROWS: Array<[string, string]> = [
  ['Ctrl+B Ctrl+B', 'Send literal Ctrl+B to the program'],
  ['prefix c', 'New tab'],
  ['prefix v / s', 'Split side by side / stacked'],
  ['prefix n / p, 1–9', 'Next, previous, or tab by number'],
  ['prefix H J K L', 'Resize focused pane'],
  ['prefix x', 'Choose PTY session'],
  ['prefix X / &', 'End terminal / end tab'],
  ['prefix z', 'Zoom / restore pane'],
  ['prefix Space', 'Next layout preset'],
  ['prefix , / $', 'Rename tab / rename session'],
  ['prefix [', 'Search scrollback'],
  ['prefix d', 'Leave PTY page (programs keep running)'],
  ['prefix ?', 'Show this key bindings dialog'],
];

function normalizePresetArg(preset: PtyPreset | '2x2'): PtyPreset {
  return preset === '2x2' ? 'grid-2x2' : preset;
}

function writePtyKeySwitches(switches: Partial<Record<PtyBinding, boolean>>): void {
  try {
    window.localStorage.setItem('niu:ptyKeys', JSON.stringify(switches));
  } catch {
    // ignore storage errors
  }
}

export function PtyView({
  pty,
  fontSize,
  fontFamily,
  paneGaps = true,
  leftOpen = true,
  onOpenSidebar,
  onLeavePage,
  onNotify,
  commandRef,
  pendingCommand,
  onPendingCommandHandled,
  paletteOpen = false,
  quakeOpen = false,
  t,
}: PtyViewProps) {
  const { ask, dialog: confirmDialog } = useConfirm(t);

  // Prefix key state machine (§8)
  const keyStateRef = useRef<PtyKeyState>(initialPtyKeyState);
  const prefixTimerRef = useRef<number | null>(null);
  const [prefixActive, setPrefixActive] = useState(false);
  const [keySwitches, setKeySwitches] = useState<Partial<Record<PtyBinding, boolean>>>(() =>
    typeof window !== 'undefined' ? readPtyKeySwitches(window.localStorage) : {}
  );
  const keySwitchesRef = useRef(keySwitches);
  keySwitchesRef.current = keySwitches;

  // Imperative XtermPane actions registry (for prefix `[` search, etc.)
  const paneActionsMapRef = useRef(new Map<string, XtermPaneActions>());
  const registerPaneActions = useCallback((address: string, actions: XtermPaneActions | null) => {
    if (actions) paneActionsMapRef.current.set(address, actions);
    else paneActionsMapRef.current.delete(address);
  }, []);

  // Local optimistic resize preview during pointer drag
  const [resizePreview, setResizePreview] = useState<{ tabId: string; root: PtyNode } | null>(null);
  const selectedTab = pty.selectedTab;
  const selectedSession = pty.selectedSession;

  useEffect(() => {
    setResizePreview(null);
  }, [selectedTab?.id, selectedTab?.root]);

  // Menus & dialogs
  const [tabMenuId, setTabMenuId] = useState<string | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [newSessionCwd, setNewSessionCwd] = useState('');
  const [newSessionPreset, setNewSessionPreset] = useState<PtyPreset>('lead-stack');

  const [renameModal, setRenameModal] = useState<RenameModalState>(null);
  const [renameInput, setRenameInput] = useState('');

  const [sessionChooserOpen, setSessionChooserOpen] = useState(false);
  const [sessionChooserQuery, setSessionChooserQuery] = useState('');

  const [keyHelpOpen, setKeyHelpOpen] = useState(false);

  const [adoptOpen, setAdoptOpen] = useState(false);
  const [adoptLoading, setAdoptLoading] = useState(false);
  const [adoptError, setAdoptError] = useState<string | null>(null);
  const [adoptCandidates, setAdoptCandidates] = useState<AdoptableTerminal[]>([]);

  // Close tab dropdown on outside click or Escape
  useEffect(() => {
    if (!tabMenuId) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest('[data-pty-tab-menu]')) {
        setTabMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabMenuId(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tabMenuId]);

  useEffect(() => {
    return () => {
      if (prefixTimerRef.current !== null) window.clearTimeout(prefixTimerRef.current);
    };
  }, []);

  const displayRoot = useMemo(() => {
    if (!selectedTab) return null;
    if (resizePreview && resizePreview.tabId === selectedTab.id) return resizePreview.root;
    return selectedTab.root;
  }, [selectedTab, resizePreview]);

  const tabLeaves = useMemo(() => (displayRoot ? collectLeaves(displayRoot) : []), [displayRoot]);

  const leafIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    tabLeaves.forEach((leaf, idx) => map.set(leaf.terminal, idx));
    return map;
  }, [tabLeaves]);

  const activeFocusedAddress = useMemo(() => {
    if (pty.focusedTerminal && leafIndexMap.has(pty.focusedTerminal)) return pty.focusedTerminal;
    return tabLeaves[0]?.terminal ?? null;
  }, [pty.focusedTerminal, leafIndexMap, tabLeaves]);

  const otherTabs = useMemo(
    () => (selectedSession && selectedTab ? selectedSession.tabs.filter((tab) => tab.id !== selectedTab.id) : []),
    [selectedSession, selectedTab]
  );

  // ---- Actions ----

  const openNewSessionDialog = useCallback(() => {
    setNewSessionName('');
    setNewSessionCwd('');
    setNewSessionPreset('lead-stack');
    setNewSessionOpen(true);
  }, []);

  const handleCreateSessionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSessionName.trim();
    if (!name) return;
    const res = await pty.createSession({
      name,
      preset: newSessionPreset,
      ...(newSessionCwd.trim() ? { cwd: newSessionCwd.trim() } : {}),
    });
    if (res) {
      setNewSessionOpen(false);
    }
  };

  const handleNewTab = useCallback(() => {
    if (!selectedSession) {
      openNewSessionDialog();
      return;
    }
    void pty.createTab(selectedSession.id);
  }, [selectedSession, pty, openNewSessionDialog]);

  const handleSplit = useCallback(
    (direction: PtyDirection, besideAddress?: string) => {
      if (!selectedTab) return;
      const beside = besideAddress ?? activeFocusedAddress ?? undefined;
      void pty.createTerminal(selectedTab.id, { beside, direction });
    },
    [selectedTab, activeFocusedAddress, pty]
  );

  const handleAddPane = useCallback(() => {
    if (!selectedTab) return;
    void pty.createTerminal(selectedTab.id);
  }, [selectedTab, pty]);

  const handleApplyPreset = useCallback(
    (preset: PtyPreset | '2x2') => {
      if (!selectedTab) return;
      void pty.applyPreset(selectedTab.id, normalizePresetArg(preset));
    },
    [selectedTab, pty]
  );

  const handleCyclePreset = useCallback(
    (delta: 1 | -1) => {
      if (!selectedTab) return;
      const currentPreset: PtyPreset = pty.zoomedTerminal
        ? 'single'
        : selectedTab.preset === 'custom'
          ? 'split-h'
          : selectedTab.preset;
      const idx = PTY_PRESET_CYCLE.indexOf(currentPreset);
      const next = PTY_PRESET_CYCLE[(idx + delta + PTY_PRESET_CYCLE.length) % PTY_PRESET_CYCLE.length];
      void pty.applyPreset(selectedTab.id, next);
    },
    [selectedTab, pty]
  );

  const handleCopyAttach = useCallback(
    async (address?: string | null) => {
      const target = address ?? activeFocusedAddress;
      if (!target) {
        onNotify?.('No active PTY terminal to copy', 'info');
        return;
      }
      const cmd = buildAttachCommand(target);
      const ok = await copyTextToClipboard(cmd);
      onNotify?.(ok ? `Copied: ${cmd}` : 'Failed to copy attach command', ok ? 'success' : 'error');
    },
    [activeFocusedAddress, onNotify]
  );

  const handleCopyTmuxLayout = useCallback(
    async (tab?: PtySessionTab | null) => {
      const target = tab ?? selectedTab;
      if (!target) {
        onNotify?.('No active PTY tab to copy', 'info');
        return;
      }
      const cmd = buildTmuxLayoutCommand(target);
      const ok = await copyTextToClipboard(cmd);
      onNotify?.(ok ? `Copied tmux layout for "${target.name}"` : 'Failed to copy tmux layout', ok ? 'success' : 'error');
    },
    [selectedTab, onNotify]
  );

  const openRenameSession = useCallback(
    (session?: PtySession | null) => {
      const target = session ?? selectedSession;
      if (!target) return;
      setRenameInput(target.name);
      setRenameModal({ kind: 'session', id: target.id, title: 'Rename PTY session', initial: target.name });
    },
    [selectedSession]
  );

  const openRenameTab = useCallback(
    (tab?: PtySessionTab | null) => {
      const target = tab ?? selectedTab;
      if (!target) return;
      setRenameInput(target.name);
      setRenameModal({ kind: 'tab', id: target.id, title: 'Rename tab', initial: target.name });
    },
    [selectedTab]
  );

  const openRenameTerminal = useCallback(
    (address?: string | null) => {
      const target = address ?? activeFocusedAddress;
      if (!target || !selectedTab) return;
      const leaf = findLeaf(selectedTab.root, target);
      const term = pty.terminalsByAddress.get(target);
      const current = leaf ? terminalDisplayTitle(leaf, term) : target;
      setRenameInput(leaf?.title || current);
      setRenameModal({ kind: 'terminal', address: target, title: `Rename pane (${target})`, initial: current });
    },
    [activeFocusedAddress, selectedTab, pty.terminalsByAddress]
  );

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameModal) return;
    const next = renameInput.trim();
    if (!next) return;
    if (renameModal.kind === 'session') {
      await pty.updateSession(renameModal.id, { name: next });
    } else if (renameModal.kind === 'tab') {
      await pty.updateTab(renameModal.id, { name: next });
    } else {
      await pty.updateTerminal(renameModal.address, { title: next });
    }
    setRenameModal(null);
  };

  const handleConfirmEndTerminal = useCallback(
    async (address: string, forceConfirm: boolean) => {
      // Foreground processes can change without a layout event. Recheck ×
      // against a new snapshot and stop if the original pane has moved.
      const fresh = forceConfirm ? pty : await pty.refresh();
      if (!fresh) return;
      const { version } = fresh;
      const session = fresh.sessions.find((item) => item.id === selectedSession?.id);
      const tab = session?.tabs.find((item) => item.id === selectedTab?.id);
      const leaf = tab && findLeaf(tab.root, address);
      if (!session || !leaf) return;
      const term = fresh.terminals.find((item) => item.address === address);
      const label = terminalDisplayTitle(leaf, term);
      const isLastInSession = session.tabs.reduce((sum, item) => sum + collectLeaves(item.root).length, 0) <= 1;
      const running = hasRunningProgram(term);

      if (forceConfirm || running || isLastInSession) {
        const ok = await ask({
          title: `End terminal "${label}"?`,
          facts: [
            { label: 'Address', value: address },
            ...(term?.foreground?.name ? [{ label: 'Running', value: term.foreground.name }] : []),
          ],
          detail: isLastInSession
            ? 'This is the last terminal in the session. Ending it will also end the PTY session.'
            : 'The shell and any foreground program in this pane will exit.',
          confirmLabel: 'End terminal',
          danger: true,
        });
        if (!ok) return;
      }
      await pty.deleteTerminal(address, version);
    },
    [pty, selectedTab, selectedSession, ask]
  );

  const handleConfirmEndTab = useCallback(
    async (tab?: PtySessionTab | null) => {
      const target = tab ?? selectedTab;
      if (!target) return;
      const leaves = collectLeaves(target.root);
      const isLastTab = selectedSession !== null && selectedSession.tabs.length <= 1;
      const version = pty.version;
      const ok = await ask({
        title: `End tab "${target.name}"?`,
        facts: [
          { label: 'Terminals', value: `${leaves.length} terminal${leaves.length === 1 ? '' : 's'}` },
        ],
        detail: isLastTab
          ? 'This is the only tab in the session. Ending it will end the PTY session and all its programs.'
          : 'All terminals and running programs in this tab will be terminated.',
        confirmLabel: 'End tab',
        danger: true,
      });
      if (ok) {
        await pty.deleteTab(target.id, version);
      }
    },
    [selectedTab, selectedSession, ask, pty]
  );

  const handleConfirmEndSession = useCallback(
    async (session?: PtySession | null) => {
      const target = session ?? selectedSession;
      if (!target) return;
      const count = target.tabs.reduce((sum, tab) => sum + collectLeaves(tab.root).length, 0);
      const version = pty.version;
      const ok = await ask({
        title: `End PTY session "${target.name}"?`,
        facts: [
          { label: 'Terminals', value: `${count} terminal${count === 1 ? '' : 's'}` },
        ],
        detail: 'All tabs and running programs in this session will be terminated.',
        confirmLabel: 'End session',
        danger: true,
      });
      if (ok) {
        await pty.deleteSession(target.id, version);
      }
    },
    [selectedSession, ask, pty]
  );

  const handleFocusCyclePane = useCallback(
    (delta: 1 | -1) => {
      if (tabLeaves.length <= 1) return;
      const curIdx = activeFocusedAddress
        ? Math.max(0, tabLeaves.findIndex((l) => l.terminal === activeFocusedAddress))
        : 0;
      const next = tabLeaves[(curIdx + delta + tabLeaves.length) % tabLeaves.length];
      if (next) pty.focusTerminal(next.terminal, { bumpFocus: true });
    },
    [tabLeaves, activeFocusedAddress, pty]
  );

  const handleSwitchTabDelta = useCallback(
    (delta: 1 | -1) => {
      if (!selectedSession || selectedSession.tabs.length <= 1) return;
      const curIdx = selectedTab
        ? Math.max(0, selectedSession.tabs.findIndex((t) => t.id === selectedTab.id))
        : 0;
      const next = selectedSession.tabs[(curIdx + delta + selectedSession.tabs.length) % selectedSession.tabs.length];
      if (next) pty.selectTab(next.id, selectedSession.id);
    },
    [selectedSession, selectedTab, pty]
  );

  const openAdoptDialog = useCallback(async () => {
    setAdoptOpen(true);
    setAdoptLoading(true);
    setAdoptError(null);
    try {
      const res = await hubFetch<{ terminals: AdoptableTerminal[] }>('/api/pty/adoptable');
      setAdoptCandidates(res.terminals);
    } catch (err) {
      setAdoptError(errorMessage(err));
      setAdoptCandidates([]);
    } finally {
      setAdoptLoading(false);
    }
  }, []);

  const handleAdoptTerminal = async (address: string) => {
    const snap = await pty.adoptTerminal(selectedSession?.id ?? null, address);
    if (snap) {
      setAdoptOpen(false);
      onNotify?.(`Adopted ${address} into "${selectedSession?.name ?? address}"`, 'success');
    }
  };

  // ---- Keyboard binding execution (§8) ----

  const runBinding = useCallback(
    (binding: PtyBinding) => {
      switch (binding) {
        case 'new-tab':
          handleNewTab();
          return;
        case 'split-right':
          handleSplit('row');
          return;
        case 'split-down':
          handleSplit('column');
          return;
        case 'next-tab':
        case 'next-tab-direct':
          handleSwitchTabDelta(1);
          return;
        case 'previous-tab':
        case 'previous-tab-direct':
          handleSwitchTabDelta(-1);
          return;
        case 'tab-1':
        case 'tab-2':
        case 'tab-3':
        case 'tab-4':
        case 'tab-5':
        case 'tab-6':
        case 'tab-7':
        case 'tab-8':
        case 'tab-9': {
          const idx = Number(binding.slice(4)) - 1;
          const target = selectedSession?.tabs[idx];
          if (target) pty.selectTab(target.id, selectedSession.id);
          return;
        }
        case 'focus-1':
        case 'focus-2':
        case 'focus-3':
        case 'focus-4': {
          const idx = Number(binding.slice(6)) - 1;
          const target = tabLeaves[idx];
          if (target) pty.focusTerminal(target.terminal, { bumpFocus: true });
          return;
        }
        case 'focus-left':
        case 'focus-right':
        case 'focus-up':
        case 'focus-down': {
          if (!displayRoot || !activeFocusedAddress) return;
          const dir = binding.slice(6) as 'left' | 'right' | 'up' | 'down';
          const neighbor = findSpatialNeighbor(displayRoot, activeFocusedAddress, dir);
          if (neighbor) pty.focusTerminal(neighbor, { bumpFocus: true });
          return;
        }
        case 'resize-left':
        case 'resize-right':
        case 'resize-up':
        case 'resize-down': {
          if (!selectedTab || !displayRoot || !activeFocusedAddress) return;
          const dir = binding.slice(7) as 'left' | 'right' | 'up' | 'down';
          const target = findResizeTarget(displayRoot, activeFocusedAddress, dir);
          if (target) {
            setResizePreview({ tabId: selectedTab.id, root: applyLocalResize(displayRoot, target.path, target.weights) });
            void pty.resizeTab(selectedTab.id, target.path, target.weights);
          }
          return;
        }
        case 'choose-session':
          setSessionChooserQuery('');
          setSessionChooserOpen(true);
          return;
        case 'end-terminal':
          if (activeFocusedAddress) void handleConfirmEndTerminal(activeFocusedAddress, true);
          return;
        case 'end-tab':
          void handleConfirmEndTab();
          return;
        case 'zoom':
        case 'zoom-direct':
          pty.toggleZoom(activeFocusedAddress);
          return;
        case 'next-layout':
        case 'cycle-layout':
          handleCyclePreset(1);
          return;
        case 'cycle-layout-reverse':
          handleCyclePreset(-1);
          return;
        case 'rename-tab':
          openRenameTab();
          return;
        case 'rename-session':
          openRenameSession();
          return;
        case 'search':
          if (activeFocusedAddress) {
            paneActionsMapRef.current.get(activeFocusedAddress)?.openSearch();
          }
          return;
        case 'leave':
          onLeavePage?.();
          return;
        case 'help':
          setKeyHelpOpen(true);
          return;
      }
    },
    [
      handleNewTab,
      handleSplit,
      handleSwitchTabDelta,
      selectedSession,
      pty,
      tabLeaves,
      displayRoot,
      activeFocusedAddress,
      selectedTab,
      handleConfirmEndTerminal,
      handleConfirmEndTab,
      handleCyclePreset,
      openRenameTab,
      openRenameSession,
      onLeavePage,
    ]
  );

  const runBindingRef = useRef(runBinding);
  runBindingRef.current = runBinding;

  const handleTerminalKey = useCallback(
    (event: KeyboardEvent): boolean => {
      // Ignore while any modal dialog, command palette, or Quake drawer is open (§8).
      if (paletteOpen || quakeOpen || document.querySelector('[aria-modal="true"]')) {
        return false;
      }
      const name = ptyKeyName(event);
      if (!name) return false;
      const result = stepPtyKeys(keyStateRef.current, name, Date.now(), keySwitchesRef.current);
      keyStateRef.current = result.state;
      setPrefixActive(result.prefix);

      if (prefixTimerRef.current !== null) {
        window.clearTimeout(prefixTimerRef.current);
        prefixTimerRef.current = null;
      }
      if (result.prefix) {
        prefixTimerRef.current = window.setTimeout(() => {
          keyStateRef.current = initialPtyKeyState;
          setPrefixActive(false);
          prefixTimerRef.current = null;
        }, 2000);
      }

      if (result.binding) {
        runBindingRef.current(result.binding);
      }
      return result.consumed;
    },
    [paletteOpen, quakeOpen]
  );

  // ---- §9 Imperative & queued command surface ----

  const runCommand = useCallback(
    (action: PtyCommandAction) => {
      switch (action.type) {
        case 'new-session':
          openNewSessionDialog();
          return;
        case 'open-session':
          pty.selectSession(action.sessionId);
          return;
        case 'new-tab':
          handleNewTab();
          return;
        case 'split-right':
          handleSplit('row');
          return;
        case 'split-down':
          handleSplit('column');
          return;
        case 'layout':
          handleApplyPreset(action.preset);
          return;
        case 'zoom':
          pty.toggleZoom(activeFocusedAddress);
          return;
        case 'next-pane':
          handleFocusCyclePane(1);
          return;
        case 'prev-pane':
          handleFocusCyclePane(-1);
          return;
        case 'rename-tab':
          openRenameTab();
          return;
        case 'rename-session':
          openRenameSession();
          return;
        case 'copy-attach':
          void handleCopyAttach();
          return;
        case 'copy-tmux':
          void handleCopyTmuxLayout();
          return;
        case 'adopt':
          void openAdoptDialog();
          return;
        case 'kill-terminal':
          if (activeFocusedAddress) void handleConfirmEndTerminal(activeFocusedAddress, true);
          return;
        case 'kill-tab':
          void handleConfirmEndTab();
          return;
        case 'kill-session':
          void handleConfirmEndSession();
          return;
        case 'keys':
          setKeyHelpOpen(true);
          return;
      }
    },
    [
      openNewSessionDialog,
      pty,
      handleNewTab,
      handleSplit,
      handleApplyPreset,
      activeFocusedAddress,
      handleFocusCyclePane,
      openRenameTab,
      openRenameSession,
      handleCopyAttach,
      handleCopyTmuxLayout,
      openAdoptDialog,
      handleConfirmEndTerminal,
      handleConfirmEndTab,
      handleConfirmEndSession,
    ]
  );

  const commandHandle = useMemo<PtyCommandHandle>(
    () => ({
      run: runCommand,
      newSession: () => runCommand({ type: 'new-session' }),
      openSession: (sessionId) => runCommand({ type: 'open-session', sessionId }),
      newTab: () => runCommand({ type: 'new-tab' }),
      splitRight: () => runCommand({ type: 'split-right' }),
      splitDown: () => runCommand({ type: 'split-down' }),
      applyPreset: (preset) => runCommand({ type: 'layout', preset }),
      toggleZoom: () => runCommand({ type: 'zoom' }),
      focusNextPane: () => runCommand({ type: 'next-pane' }),
      focusPrevPane: () => runCommand({ type: 'prev-pane' }),
      renameTab: () => runCommand({ type: 'rename-tab' }),
      renameSession: () => runCommand({ type: 'rename-session' }),
      copyAttach: () => runCommand({ type: 'copy-attach' }),
      copyTmuxLayout: () => runCommand({ type: 'copy-tmux' }),
      adoptShell: () => runCommand({ type: 'adopt' }),
      killTerminal: () => runCommand({ type: 'kill-terminal' }),
      killTab: () => runCommand({ type: 'kill-tab' }),
      killSession: () => runCommand({ type: 'kill-session' }),
      showKeys: () => runCommand({ type: 'keys' }),
    }),
    [runCommand]
  );

  useEffect(() => {
    if (!commandRef) return;
    commandRef.current = commandHandle;
    return () => {
      if (commandRef.current === commandHandle) commandRef.current = null;
    };
  }, [commandRef, commandHandle]);

  const lastHandledSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (pty.loading || !pendingCommand || pendingCommand.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = pendingCommand.seq;
    runCommand(pendingCommand.action);
    onPendingCommandHandled?.();
  }, [pty.loading, pendingCommand, runCommand, onPendingCommandHandled]);

  // ---- Drag-to-resize callbacks ----

  const handleResizePreview = useCallback(
    (path: number[], weights: number[]) => {
      if (!selectedTab) return;
      setResizePreview((prev) => {
        const base = prev && prev.tabId === selectedTab.id ? prev.root : selectedTab.root;
        return { tabId: selectedTab.id, root: applyLocalResize(base, path, weights) };
      });
    },
    [selectedTab]
  );

  const handleResizeCommit = useCallback(
    (path: number[], weights: number[]) => {
      if (!selectedTab) return;
      void pty.resizeTab(selectedTab.id, path, weights);
    },
    [selectedTab, pty]
  );

  // ---- Direct binding toggle helper ----

  const toggleDirectBindingGroup = (bindings: PtyBinding[]) => {
    setKeySwitches((prev) => {
      const currentlyEnabled = bindings.every((b) => prev[b] !== false);
      const next = { ...prev };
      for (const b of bindings) {
        next[b] = !currentlyEnabled;
      }
      writePtyKeySwitches(next);
      return next;
    });
  };

  const activePresetId = pty.zoomedTerminal ? 'single' : selectedTab?.preset ?? null;

  const filteredChooserSessions = useMemo(() => {
    const q = sessionChooserQuery.trim().toLowerCase();
    if (!q) return pty.sessions;
    return pty.sessions.filter((s) => s.name.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q));
  }, [pty.sessions, sessionChooserQuery]);

  return (
    <div
      className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{ backgroundColor: t.bgMain }}
    >
      {/* Top Tab & Preset Bar */}
      <header
        className="h-11 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
          {!leftOpen && onOpenSidebar && (
            <button
              type="button"
              onClick={onOpenSidebar}
              className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Show PTY sidebar"
              aria-label="Show PTY sidebar"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          )}

          {selectedSession ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setSessionChooserQuery('');
                  setSessionChooserOpen(true);
                }}
                className="px-2 py-1 rounded-lg flex items-center gap-1 text-xs font-semibold shrink-0 niu-hover-surface transition-colors"
                style={{ color: t.textPrimary }}
                title={`PTY session: ${selectedSession.name} (prefix x to switch)`}
              >
                <Terminal className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                <span className="max-w-[140px] truncate">{selectedSession.name}</span>
                <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
              </button>

              <span className="h-4 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />

              {/* Tabs */}
              <div className="flex items-center gap-1 min-w-0" role="tablist" aria-label="PTY tabs">
                {selectedSession.tabs.map((tab, idx) => {
                  const isActive = tab.id === selectedTab?.id;
                  const menuOpen = tabMenuId === tab.id;
                  return (
                    <div
                      key={tab.id}
                      data-pty-tab-menu
                      className="relative flex items-center rounded-lg shrink-0 transition-colors"
                      style={{
                        backgroundColor: isActive ? t.bgElevated : 'transparent',
                        border: `1px solid ${isActive ? t.border : 'transparent'}`,
                      }}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => pty.selectTab(tab.id, selectedSession.id)}
                        onDoubleClick={() => openRenameTab(tab)}
                        className="pl-2 pr-1.5 py-1 flex items-center gap-1.5 text-[11.5px] rounded-l-lg"
                        style={{ color: isActive ? t.textPrimary : t.textSecondary }}
                        title={`Tab ${idx + 1}: ${tab.name} (double-click to rename)`}
                      >
                        <span
                          className="text-[10px] font-mono"
                          style={{ color: isActive ? t.blue : t.textMuted }}
                        >
                          {idx + 1}
                        </span>
                        <span className="max-w-[120px] truncate font-medium">{tab.name}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setTabMenuId(menuOpen ? null : tab.id);
                        }}
                        className={`p-1 mr-0.5 rounded niu-hover-surface transition-opacity ${
                          isActive || menuOpen ? 'opacity-100' : 'opacity-0 hover:opacity-100 focus:opacity-100'
                        }`}
                        style={{ color: t.textMuted }}
                        aria-label={`Tab actions for ${tab.name}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                      >
                        <MoreHorizontal className="w-3 h-3" />
                      </button>

                      {menuOpen && (
                        <div
                          role="menu"
                          className="absolute top-full left-0 mt-1 w-48 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabMenuId(null);
                              openRenameTab(tab);
                            }}
                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                            style={{ color: t.textPrimary }}
                          >
                            <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                            <span>Rename tab</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabMenuId(null);
                              void handleCopyTmuxLayout(tab);
                            }}
                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                            style={{ color: t.textPrimary }}
                          >
                            <Copy className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                            <span>Copy tmux layout</span>
                          </button>

                          <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabMenuId(null);
                              void handleConfirmEndTab(tab);
                            }}
                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                            style={{ color: t.red }}
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span>End tab</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={handleNewTab}
                  disabled={pty.mutating}
                  className="p-1.5 rounded-lg niu-hover-surface transition-colors disabled:opacity-50 shrink-0"
                  style={{ color: t.textMuted }}
                  title="New tab (prefix c)"
                  aria-label="New tab"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          ) : (
            <span className="text-xs font-medium px-1" style={{ color: t.textSecondary }}>
              PTY
            </span>
          )}
        </div>

        {/* Right Controls: PREFIX chip, + Pane, Presets, Copy tmux layout, Key help */}
        <div className="flex items-center gap-1.5 shrink-0">
          {prefixActive && (
            <span
              className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md animate-pulse"
              style={{
                backgroundColor: `${t.yellow}26`,
                color: t.yellow,
                border: `1px solid ${t.yellow}66`,
              }}
            >
              PREFIX
            </span>
          )}

          {selectedTab && (
            <>
              <button
                type="button"
                onClick={handleAddPane}
                disabled={pty.mutating}
                className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium niu-hover-surface transition-colors disabled:opacity-50"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.borderSubtle}`,
                  color: t.textSecondary,
                }}
                title="Add terminal to tab (re-applies preset)"
              >
                <Plus className="w-3 h-3" />
                <span>Pane</span>
              </button>

              {/* Preset Switcher (reusing TUI_LAYOUT_OPTIONS & TuiLayoutIcon) */}
              <div
                className="flex items-center rounded-lg p-0.5 gap-0.5"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                role="group"
                aria-label="Layout presets"
              >
                {TUI_LAYOUT_OPTIONS.map((opt) => {
                  const active = activePresetId === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleApplyPreset(opt.id)}
                      className="p-1.5 rounded-md transition-colors"
                      style={{
                        backgroundColor: active ? t.bgElevated : 'transparent',
                        color: active ? t.blue : t.textMuted,
                      }}
                      title={`${opt.label} (/pty layout ${opt.id === 'grid-2x2' ? '2x2' : opt.id})`}
                      aria-label={opt.label}
                      aria-pressed={active}
                    >
                      <TuiLayoutIcon layout={opt.id} className="w-3.5 h-3" />
                    </button>
                  );
                })}
                {selectedTab.preset === 'custom' && !pty.zoomedTerminal && (
                  <span
                    className="px-1.5 text-[9.5px] font-mono"
                    style={{ color: t.textMuted }}
                    title="Custom split layout (manually split or resized)"
                  >
                    Custom
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleCopyTmuxLayout()}
                className="p-1.5 rounded-lg niu-hover-surface transition-colors"
                style={{ color: t.textMuted }}
                title="Copy tmux layout command for this tab (/pty copy-tmux)"
                aria-label="Copy tmux layout"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void openAdoptDialog()}
            className="p-1.5 rounded-lg niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title="Adopt an existing hc shell (/pty adopt)"
            aria-label="Adopt existing hc shell"
          >
            <Download className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setKeyHelpOpen(true)}
            className="p-1.5 rounded-lg niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title="PTY key bindings (prefix ?)"
            aria-label="PTY key bindings"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <div className={`flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden ${paneGaps ? 'p-2' : 'p-0'}`}>
        {pty.error && pty.sessions.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="text-sm font-medium" style={{ color: t.red }}>
              Could not load PTY sessions
            </div>
            <div className="text-xs font-mono max-w-md break-words" style={{ color: t.textMuted }}>
              {pty.error}
            </div>
            <button
              type="button"
              onClick={() => void pty.refresh()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5"
              style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : pty.loading && pty.sessions.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs font-mono" style={{ color: t.textMuted }}>
            Loading PTY sessions…
          </div>
        ) : !selectedSession || !selectedTab || !displayRoot ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}` }}
            >
              <Terminal className="w-6 h-6" style={{ color: t.blue }} />
            </div>
            <div className="space-y-1 max-w-md">
              <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                No PTY sessions
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                Persistent shells backed by herdr-core. Programs keep running when you close the browser or restart the hub, and can be attached from a real terminal with{' '}
                <code className="font-mono px-1 py-0.5 rounded" style={{ backgroundColor: t.bgElevated, color: t.cyan }}>
                  hc attach
                </code>
                .
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={openNewSessionDialog}
                className="px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New PTY session</span>
              </button>
              <button
                type="button"
                onClick={() => void openAdoptDialog()}
                className="px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 niu-hover-surface"
                style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Adopt hc shell</span>
              </button>
            </div>
          </div>
        ) : (
          <PtySplitTree
            key={selectedTab.id}
            node={displayRoot}
            terminalsByAddress={pty.terminalsByAddress}
            leafIndexMap={leafIndexMap}
            focusedTerminal={activeFocusedAddress}
            zoomedTerminal={pty.zoomedTerminal}
            recoveredAddresses={pty.recoveredAddresses}
            prefixActive={prefixActive}
            focusSeq={pty.focusSeq}
            fontSize={fontSize}
            fontFamily={fontFamily}
            otherTabs={otherTabs}
            onFocusTerminal={(address) => pty.focusTerminal(address, { bumpFocus: false })}
            onKey={handleTerminalKey}
            onToggleZoom={(address) => pty.toggleZoom(address)}
            onClosePane={(address) => void handleConfirmEndTerminal(address, false)}
            onEndTerminal={(address) => void handleConfirmEndTerminal(address, true)}
            onRenameTerminal={(address) => openRenameTerminal(address)}
            onSplit={(address, dir) => handleSplit(dir, address)}
            onMoveToTab={(address, targetTabId) => void pty.updateTerminal(address, { tabId: targetTabId })}
            onSendCtrlBackslash={(address) => void pty.sendCtrlBackslash(address)}
            onDismissRecovered={pty.dismissRecovered}
            onResizePreview={handleResizePreview}
            onResizeCommit={handleResizeCommit}
            onNotify={onNotify}
            registerActions={registerPaneActions}
            t={t}
          />
        )}
      </div>

      {/* New PTY Session Modal */}
      {newSessionOpen && (
        <Modal onClose={() => setNewSessionOpen(false)} ariaLabel="New PTY session">
          <form
            onSubmit={(e) => void handleCreateSessionSubmit(e)}
            className="w-full max-w-md rounded-xl p-4 shadow-2xl space-y-3.5"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4" style={{ color: t.blue }} />
                <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                  New PTY session
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setNewSessionOpen(false)}
                className="p-1 rounded niu-hover-surface"
                style={{ color: t.textMuted }}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium" style={{ color: t.textSecondary }}>
                  Session name
                </span>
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
                <span className="text-[11px] font-medium" style={{ color: t.textSecondary }}>
                  Working folder (optional)
                </span>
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

              <div className="space-y-1">
                <span className="text-[11px] font-medium block" style={{ color: t.textSecondary }}>
                  Default layout preset
                </span>
                <div className="grid grid-cols-5 gap-1.5">
                  {TUI_LAYOUT_OPTIONS.map((opt) => {
                    const selected = newSessionPreset === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setNewSessionPreset(opt.id)}
                        className="p-2 rounded-lg flex flex-col items-center gap-1 text-[10px] transition-colors"
                        style={{
                          backgroundColor: selected ? `${t.blue}22` : t.bgMain,
                          border: `1px solid ${selected ? t.blue : t.borderSubtle}`,
                          color: selected ? t.blue : t.textSecondary,
                        }}
                        title={opt.label}
                      >
                        <TuiLayoutIcon layout={opt.id} className="w-4 h-3.5" />
                        <span className="truncate max-w-full">{opt.id === 'grid-2x2' ? '2×2' : opt.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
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
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                Create
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Rename Modal (session / tab / terminal) */}
      {renameModal && (
        <Modal onClose={() => setRenameModal(null)} ariaLabel={renameModal.title}>
          <form
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="w-full max-w-sm rounded-xl p-4 shadow-2xl space-y-3"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
              {renameModal.title}
            </h2>
            <input
              type="text"
              autoFocus
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder={renameModal.initial}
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
                onClick={() => setRenameModal(null)}
                className="px-3 py-1.5 rounded-lg text-xs niu-hover-surface"
                style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!renameInput.trim() || pty.mutating}
                className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                Save
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Choose Session Modal (prefix x) */}
      {sessionChooserOpen && (
        <Modal onClose={() => setSessionChooserOpen(false)} align="top" ariaLabel="Choose PTY session">
          <div
            className="w-full max-w-md rounded-xl shadow-2xl overflow-hidden"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="px-3 py-2.5 flex items-center gap-2" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
              <Terminal className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
              <input
                type="text"
                autoFocus
                value={sessionChooserQuery}
                onChange={(e) => setSessionChooserQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredChooserSessions.length > 0) {
                    e.preventDefault();
                    pty.selectSession(filteredChooserSessions[0].id);
                    setSessionChooserOpen(false);
                  }
                }}
                placeholder="Switch PTY session…"
                className="flex-1 bg-transparent text-xs outline-none"
                style={{ color: t.textPrimary }}
              />
              <button
                type="button"
                onClick={() => {
                  setSessionChooserOpen(false);
                  openNewSessionDialog();
                }}
                className="px-2 py-1 rounded text-[11px] font-medium"
                style={{ backgroundColor: t.bgElevated, color: t.blue }}
              >
                + New
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto py-1">
              {filteredChooserSessions.length === 0 ? (
                <div className="px-3 py-4 text-xs text-center" style={{ color: t.textMuted }}>
                  No matching PTY sessions
                </div>
              ) : (
                filteredChooserSessions.map((session) => {
                  const active = session.id === selectedSession?.id;
                  const count = session.tabs.reduce((sum, tab) => sum + collectLeaves(tab.root).length, 0);
                  return (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => {
                        pty.selectSession(session.id);
                        setSessionChooserOpen(false);
                      }}
                      className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 niu-hover-surface"
                      style={{
                        backgroundColor: active ? t.bgElevated : 'transparent',
                        color: active ? t.textPrimary : t.textSecondary,
                      }}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{session.name}</div>
                        <div className="text-[10.5px] font-mono truncate" style={{ color: t.textMuted }}>
                          {session.cwd}
                        </div>
                      </div>
                      <span className="text-[10.5px] font-mono shrink-0" style={{ color: t.cyan }}>
                        {session.tabs.length}t · {count}p
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Adopt Existing hc Shell Modal (/pty adopt) */}
      {adoptOpen && (
        <Modal onClose={() => setAdoptOpen(false)} ariaLabel="Adopt existing hc shell">
          <div
            className="w-full max-w-md rounded-xl p-4 shadow-2xl space-y-3"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                Adopt existing hc shell
              </h2>
              <button
                type="button"
                onClick={() => setAdoptOpen(false)}
                className="p-1 rounded niu-hover-surface"
                style={{ color: t.textMuted }}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11.5px]" style={{ color: t.textSecondary }}>
              {selectedSession
                ? `Pick an hc terminal to add to "${selectedSession.name}". Agent terminals are excluded.`
                : 'Pick a terminal to create a PTY session named after its address.'}
            </p>
            {adoptLoading ? (
              <div className="py-6 text-center text-xs font-mono" style={{ color: t.textMuted }}>
                Loading hc terminals…
              </div>
            ) : adoptError ? (
              <div className="py-4 text-xs font-mono" style={{ color: t.red }}>
                {adoptError}
              </div>
            ) : adoptCandidates.length === 0 ? (
              <div className="py-6 text-center text-xs" style={{ color: t.textMuted }}>
                No hc terminals available to adopt.
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-1">
                {adoptCandidates.map((cand) => (
                  <button
                    key={cand.address}
                    type="button"
                    disabled={pty.mutating}
                    onClick={() => void handleAdoptTerminal(cand.address)}
                    className="w-full px-3 py-2 rounded-lg text-left flex items-center justify-between gap-2 niu-hover-surface disabled:opacity-50"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate" style={{ color: t.textPrimary }}>
                        {cand.name || cand.address}
                      </div>
                      {cand.cwd && (
                        <div className="text-[10.5px] font-mono truncate" style={{ color: t.textMuted }}>
                          {cand.cwd}
                        </div>
                      )}
                    </div>
                    <span className="text-[11px] font-mono shrink-0" style={{ color: t.cyan }}>
                      {cand.address}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Key Bindings Help & Direct-Binding Switches Modal (prefix ? / /pty keys) */}
      {keyHelpOpen && (
        <Modal onClose={() => setKeyHelpOpen(false)} ariaLabel="PTY key bindings">
          <div
            className="w-full max-w-lg rounded-xl p-4 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4" style={{ color: t.blue }} />
                <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                  PTY key bindings
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setKeyHelpOpen(false)}
                className="p-1 rounded niu-hover-surface"
                style={{ color: t.textMuted }}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                Prefix bindings (prefix = Ctrl+B)
              </div>
              <div
                className="rounded-lg divide-y"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
              >
                {PREFIX_BINDING_ROWS.map(([keys, desc]) => (
                  <div
                    key={keys}
                    className="px-3 py-1.5 flex items-center justify-between gap-3 text-[11.5px]"
                    style={{ borderColor: t.borderSubtle }}
                  >
                    <kbd
                      className="font-mono text-[10.5px] px-1.5 py-0.5 rounded shrink-0"
                      style={{ backgroundColor: t.bgElevated, color: t.cyan }}
                    >
                      {keys}
                    </kbd>
                    <span className="text-right" style={{ color: t.textSecondary }}>
                      {desc}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                Direct bindings (toggle off if a program needs them)
              </div>
              <div
                className="rounded-lg divide-y"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
              >
                {DIRECT_BINDING_GROUPS.map((group) => {
                  const enabled = group.bindings.every((b) => keySwitches[b] !== false);
                  return (
                    <label
                      key={group.keys}
                      className="px-3 py-2 flex items-center justify-between gap-3 text-[11.5px] cursor-pointer"
                      style={{ borderColor: t.borderSubtle }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <kbd
                          className="font-mono text-[10.5px] px-1.5 py-0.5 rounded shrink-0"
                          style={{ backgroundColor: t.bgElevated, color: t.cyan }}
                        >
                          {group.keys}
                        </kbd>
                        <span className="truncate" style={{ color: t.textSecondary }}>
                          {group.label}
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={() => toggleDirectBindingGroup(group.bindings)}
                        className="accent-blue-500 shrink-0"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <p className="text-[11px] leading-relaxed" style={{ color: t.textMuted }}>
              In a real terminal with tmux, leave an attached PTY with{' '}
              <code className="font-mono" style={{ color: t.cyan }}>Ctrl+\</code> or by closing the tmux pane — not{' '}
              <code className="font-mono" style={{ color: t.cyan }}>exit</code>, which ends the PTY in 9hub too.
            </p>
          </div>
        </Modal>
      )}

      {confirmDialog}
    </div>
  );
}
