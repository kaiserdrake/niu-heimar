import { sessionDot } from './lib/sessionDot';
import { applyStatuses, endRun, mergeFetchedAgents, startRun, type ActiveRuns, type StatusSnapshot } from './lib/runState';
import { byNewestSession } from './lib/sessionOrder';
import { createPromptDraftStore } from './lib/promptDraft';
import { isUnackedError, type SessionAttention } from '../../hub/src/sessionWaiting';
import { Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  BarChart3,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FileText,
  FlaskConical,
  Code2,
  Cpu,
  Folder,
  GitBranch,
  GitFork,
  Info,
  LayoutGrid,
  Loader2,
  Lock,
  MessageSquare,
  Monitor,
  PanelLeft,
  PanelRight,
  Pencil,
  Network,
  Plug,
  Plus,
  RefreshCw,
  Route,
  Search,
  Server,
  Settings,
  Sparkles,
  SquareTerminal,
  Terminal,
  Trash2,
  Workflow,
  Command,
  FolderOpen,
} from 'lucide-react';
import { setTabStatus, type TabStatus } from './lib/tabStatus';
import type { HealthcheckReport } from './components/HealthcheckPanel';
import type { SettingsTabId } from './views/SettingsView';
import { LiveSessionDiffDrawer, SshAgentNotice, TerminatedLeadNotice, ProviderIcon, TerminalSendContext, parseUnifiedDiffFiles } from './HerdrChat';
import { HerdrPtyGrid, resolvePtySlotWorkers, type LeadLoadState } from './HerdrPtyGrid';
import { XtermPane } from './components/LazyXtermPane';
import { MachineProjectsModal } from './components/MachineProjectsModal';
import { McpAddForm } from './components/McpAddForm';
import { HcPillOverlay, type HcFlightEvent } from './components/HcPillOverlay';
import { UsageLimitBar, type BackgroundActivity } from './components/UsageLimitBar';
import { WikiLogWindow, type WikiLogTarget } from './components/WikiLogWindow';
import type { ProjectInstructionsTarget } from './components/ProjectInstructionsModal';
import type { ActiveBlockedPrompt } from './components/StreamPromptCard';
import { errorMessage, hubFetch, HubHttpError } from './api';
import { useHubEvents } from './hooks/useHubEvents';
import { LiveText, useRerenderOnExpiry } from './lib/liveText';
import { createTranscriptWriter, loadTranscripts, MAX_TRANSCRIPT_BLOCKS } from './lib/transcriptStore';
import { formatRelativeShort, parseJsonArray } from './lib/format';
import { formatCompactTokens, getLeadProviderPreset, getModelContextWindow, resolveLeadTargets } from './lib/providers';
import {
  DEFAULT_FONT_ID,
  DEFAULT_FONT_SIZE,
  DEFAULT_VIEW_SCALE,
  getAccentTextColor,
  getProviderColor,
  getXtermTheme,
  THEMES,
  resolveFontStack,
  syncFontCssVars,
  syncThemeCssVars,
  syncViewScale,
} from './theme';
import { classifyBlockedOptionResolution, type BlockedResolutionRecord, type NiuTranscriptBlock } from './HerdrChat';
import type { AgentEdge, AgentNode, Automation, ChatAttachment, DomainName, McpRegistry, McpServerConfig, NavId, NewProviderInput, ProjectConfig, ProviderConfig, ProviderEntry, ProviderId, ProvidersStatePayload, ResearchTopicRecord, ResearchTopicSummary, RouteTarget, RoutingConfig, RunActivityItem, IdeLayout, SessionMcpState, SessionRecord, SkillRecord, SkillsSyncStatus, TranscriptBlock, TuiLayoutId, TuiSessionPaneState, VaultNoteRecord, ViewId, WorkspaceMachine } from './types';
import { normalizeAutomation, type NormalizedAutomation } from './components/automation/helpers';
import { ResearchTopicsSidebar } from './components/ResearchTopicsSidebar';
import type { EphemeralResearchDraft } from './views/ResearchView';
import { useConfirm } from './lib/useConfirm';
import { ArcSpinner } from './components/ArcSpinner';
import { CommandPalette, filterPaletteCommands, type PaletteCommand, type PaletteMode } from './components/CommandPalette';
import { LeadModelSelector } from './components/LeadModelSelector';
import { shortcutBlocked } from './plugins/registry';
import { pluginPaletteRows } from './lib/pluginSuggest';
import { PluginProvider, usePluginRuntime } from './plugins/PluginProvider';
import { refreshInstalledPlugins } from './plugins/installedApi';
import { PluginWindowLayer } from './plugins/PluginWindowLayer';
import {
  clearSessionPluginCards,
  removePluginCard,
  setPluginCardPlacement,
  usePluginCards,
} from './plugins/pluginCards';
import { clearSessionPluginWindows } from './plugins/pluginWindows';
import { inFloatingWindow, requestMinimizeVisibleWindows } from './lib/floatingWindows';
import { Modal } from './components/Modal';
import { ModernTooltip } from './components/ModernTooltip';
import { fileStatus } from './lib/filesApi';
import { directoryLabel, projectForSession, sessionMachine } from './lib/sessionProject';
import { NewSessionModal, type NewSessionPayload } from './components/NewSessionModal';
import { SessionMcpBar, SkillMcpConfirmModal } from './components/SessionMcpBar';
import { formatMcpError, isPairedBrowserError, parseSkillMcpConfirmError } from './lib/mcpConnections';
import { lockNow } from './lib/pinLock';
import { parseSettingsHash, settingsHash, VALID_SETTINGS_TABS } from './components/pluginSettingsModel';
import { QuakeTerminalDrawer, type QuakeConnState } from './components/QuakeTerminalDrawer';
import { SpawnModal } from './components/SpawnModal';
import { deriveDiffLeadState } from './components/diff/DiffReviewBar';
import { pruneOrphanDiffComments } from './lib/diffComments';
import { ToastStack, type ToastItem } from './components/Toast';
import { CaptureTray } from './components/CaptureTray';
import { NoteWindowLayer } from './components/notes/NoteWindowLayer';
import { openNoteEditor, publishNoteEvent, useNoteWindows } from './lib/noteWindows';
import { getPrimaryBookmarkedNote } from './lib/noteBookmark';
import { doubleEscapeDetector } from './lib/doubleEscape';
import { fetchNote, publishWikiJobsChanged, queueWikiUpdate, readSession } from './lib/vaultApi';
import { useWikiJobs, useWikiUpdateActive, WikiJobsContext } from './lib/useWikiJobs';
import { floatInsetRef } from './lib/floatInsets';
import type { NotesTarget } from './views/NotesVaultView';
import { AdeSuggestionPill } from './components/AdeSuggestionPill';
import {
  canOfferAdeMute,
  claimSwitchSuggestion,
  loadAdeMuted,
  recordAdeAccept,
  recordAdeDismissal,
  recordAdeIgnore,
  saveAdeMuted,
} from './lib/adeSuggest';
import { LAYOUT_CAPACITY } from './components/TuiLayoutIcons';
import { ProjectBadge } from './components/ProjectBadge';
import { SubAgentsContextPanel } from './panes/SubAgentsContextPanel';
import { RIGHT_SIDEBAR_WIDTH } from './lib/layout';
import { NotesSidebar } from './components/notes/NotesSidebar';
import { PtySidebar } from './components/PtySidebar';
import type { PtyCommandAction, PtyCommandHandle } from './views/PtyView';
import { emitPtyChanged, usePtySessions, type PtyChangedPayload } from './hooks/usePtySessions';
import { workspaceRoute } from './lib/workspaceRoute';
import { isPendingReview } from './lib/notesView';
import { TuiView } from './views/TuiView';
import { useIsMobile, useMobileViewportHeight, useVirtualKeyboardOpen } from './hooks/useIsMobile';
import { MobileHeader } from './components/mobile/MobileHeader';
import { MobileNavBar, type MobileNavId } from './components/mobile/MobileNavBar';
import { MobileDrawer } from './components/mobile/MobileDrawer';
import type { MobileSessionAttention } from './components/mobile/MobileSessionsList';

// Secondary views/panes are code-split: they load on first use instead of in the initial bundle.
const GitVcsPluginPane = lazy(() => import('./panes/GitVcsPluginPane').then((m) => ({ default: m.GitVcsPluginPane })));
const DiffView = lazy(() => import('./views/DiffView').then((m) => ({ default: m.DiffView })));
const preloadNotes = () => {
  void import('./views/NotesVaultView');
};
const NotesVaultView = lazy(() => import('./views/NotesVaultView').then((m) => ({ default: m.NotesVaultView })));
const ResearchView = lazy(() => import('./views/ResearchView').then((m) => ({ default: m.ResearchView })));
const RoutingView = lazy(() => import('./views/RoutingView').then((m) => ({ default: m.RoutingView })));
const ProvidersView = lazy(() => import('./views/ProvidersView').then((m) => ({ default: m.ProvidersView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const PluginsView = lazy(() => import('./views/PluginsView').then((m) => ({ default: m.PluginsView })));
const SkillsView = lazy(() => import('./views/SkillsView').then((m) => ({ default: m.SkillsView })));
const AutomationView = lazy(() => import('./views/AutomationView').then((m) => ({ default: m.AutomationView })));
const UsageView = lazy(() => import('./views/UsageView').then((m) => ({ default: m.UsageView })));
const PtyView = lazy(() => import('./views/PtyView').then((m) => ({ default: m.PtyView })));
const OnboardingModal = lazy(() => import('./components/OnboardingModal').then((m) => ({ default: m.OnboardingModal })));
const ProjectInstructionsModal = lazy(() => import('./components/ProjectInstructionsModal').then((m) => ({ default: m.ProjectInstructionsModal })));
const MobileNotesView = lazy(() => import('./components/mobile/MobileNotesView').then((m) => ({ default: m.MobileNotesView })));
const MobileSessionsList = lazy(() => import('./components/mobile/MobileSessionsList').then((m) => ({ default: m.MobileSessionsList })));

const VIEW_TABS: Array<{ id: ViewId; label: string; title?: string; icon: typeof Code2 }> = [
  { id: 'chat', label: 'ADE', title: 'ADE — Agentic Development Environment (Ctrl+Space, >)', icon: Code2 },
  { id: 'tui', label: 'TUI', title: 'TUI — Multi-pane live agent terminals', icon: SquareTerminal },
  { id: 'diff', label: 'Diff', icon: FileDiff },
  { id: 'git', label: 'Git', icon: GitBranch },
];

const isLeadNode = (a: AgentNode) => a.role === 'orchestrator' || !a.parent_agent_id;

function mergeRichLeadTranscript(
  existing: TranscriptBlock[],
  richBlocks: TranscriptBlock[]
): TranscriptBlock[] {
  // Keep inline subagent run cards (sub:*) and hc-report cards, and merge chronologically with rich Lead turns
  const preserved = existing.filter(
    (b) => b.workerHerdrId || b.id.startsWith('sub:') || b.kind === 'hc-report'
  );
  const combined = [...richBlocks, ...preserved];
  combined.sort((a, b) => {
    const ta = a.startedAt ?? a.createdAt ?? 0;
    const tb = b.startedAt ?? b.createdAt ?? 0;
    return ta - tb;
  });
  // Keep the objects that did not change, and the list itself when none did: rows are memoized on
  // identity and the transcript is saved whenever it changes.
  const previous = new Map(existing.map((b) => [b.id, b]));
  const next = combined.slice(-MAX_TRANSCRIPT_BLOCKS).map((b) => {
    const old = previous.get(b.id);
    return old && old !== b && sameJson(old, b) ? old : b;
  });
  return next.length === existing.length && next.every((b, i) => b === existing[i]) ? existing : next;
}

/** Deep equality of JSON data, whatever the order of the keys. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => k in right && sameJson(left[k], right[k]));
}

// ============================================================================
// Main Application (Wired to Live Hub Backend)
// ============================================================================

const WIKI_UPDATE_COMMAND = '/wiki-update';
const WIKI_BOOTSTRAP_COMMAND = '/wiki-bootstrap';
const TOAST_DURATION_MS = 3500;
/** How long a session keeps its "just finished" dot. */
const RECENT_DONE_MS = 180_000;
const NOTES_TOAST_DURATION_MS = 3000;

const VALID_NAV_IDS: ReadonlySet<NavId> = new Set([
  'workspace',
  'pty',
  'tmux',
  'notes',
  'skills',
  'automation',
  'plugins',
  'research',
  'routing',
  'usage',
  'providers',
  'settings',
]);
function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest('.xterm') !== null) return true;
  if (target.closest('[role="textbox"], [role="combobox"]') !== null) return true;
  return false;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const SESSION_VIEWS_KEY = 'niu:sessionViews';
const VIEW_IDS: readonly ViewId[] = ['chat', 'tui', 'diff', 'git'];

/** Each session remembers its own workstation view (Chat, TUI, Diff, Git). */
function readSessionViews(): Record<string, ViewId> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_VIEWS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readSessionView(sessionId: string): ViewId | null {
  const view = readSessionViews()[sessionId];
  return VIEW_IDS.includes(view) ? view : null;
}

function writeSessionView(sessionId: string, view: ViewId): void {
  if (!sessionId) return;
  const views = readSessionViews();
  if (views[sessionId] === view) return;
  views[sessionId] = view;
  try {
    localStorage.setItem(SESSION_VIEWS_KEY, JSON.stringify(views));
  } catch {
    // storage unavailable: the view just is not remembered
  }
}

function loadInitialRoute(): {
  activeNav: NavId;
  activeView: ViewId;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  initialQuakeOpen: boolean;
  initialAutomationId: string | null;
} {
  const savedNavRaw = localStorage.getItem('niu:activeNav') as NavId | null;
  const savedViewRaw = localStorage.getItem('niu:activeView');
  const savedTabRaw = localStorage.getItem('niu:settingsTab') as SettingsTabId | null;

  let activeNav: NavId = savedNavRaw && VALID_NAV_IDS.has(savedNavRaw) ? savedNavRaw : 'workspace';
  let initialQuakeOpen = savedViewRaw === 'terminal';
  let initialAutomationId: string | null = null;
  const savedRoute = workspaceRoute(savedViewRaw);
  let activeView = savedRoute.activeView;
  if (activeNav === 'workspace') activeNav = savedRoute.activeNav;
  let settingsOpen = localStorage.getItem('niu:settingsOpen') === '1';
  let settingsTab: SettingsTabId = savedTabRaw && VALID_SETTINGS_TABS.has(savedTabRaw) ? savedTabRaw : 'look';

  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  const queryView = new URLSearchParams(window.location.search).get('view');
  if (!hash && (queryView === 'pty' || queryView === 'tmux')) {
    activeNav = queryView;
    settingsOpen = false;
  } else if (hash) {
    const [head, sub] = hash.split('/');
    const settings = parseSettingsHash(hash, settingsTab);
    if (head === 'settings' && sub === 'plugins') {
      // Legacy deep link: Plugins moved out of Settings into its own page.
      settingsOpen = false;
      activeNav = 'plugins';
    } else if (head === 'notifications') {
      // Legacy deep link: Discord Notifications moved into Settings -> Alerts.
      settingsOpen = true;
      settingsTab = 'alerts';
    } else if (settings) {
      settingsOpen = true;
      settingsTab = settings.tab;
    } else if (head === 'automation') {
      settingsOpen = false;
      activeNav = 'automation';
      if (sub) initialAutomationId = safeDecodeURIComponent(sub);
    } else if (head === 'workspace') {
      settingsOpen = false;
      activeNav = 'workspace';
      if (sub === 'terminal') {
        activeView = 'chat';
        initialQuakeOpen = true;
      } else if (sub) {
        ({ activeNav, activeView } = workspaceRoute(sub, activeView));
      }
    } else if (VALID_NAV_IDS.has(head as NavId)) {
      settingsOpen = false;
      activeNav = head as NavId;
    }
  }

  return { activeNav, activeView, settingsOpen, settingsTab, initialQuakeOpen, initialAutomationId };
}

function SessionCheckoutIcon({ session, projectPath }: { session: SessionRecord; projectPath?: string }) {
  if (session.workspace_mode === 'directory') {
    const label = ['No workspace', session.worktree_path].filter(Boolean).join(' · ');
    return (
      <span role="img" aria-label={label} title={label} className="shrink-0 opacity-75">
        <FolderOpen aria-hidden="true" className="w-3 h-3" />
      </span>
    );
  }
  // The bootstrap session can have worktrees enabled but still use the project root.
  const worktree = session.worktree_path && (projectPath
    ? session.worktree_path !== projectPath
    : Boolean(session.worktree_enabled));
  // Only worktrees are marked, so the icon's presence alone tells them apart.
  if (!worktree) return null;
  const label = ['Git worktree', session.worktree_branch, session.worktree_path]
    .filter(Boolean).join(' · ');
  return (
    <span role="img" aria-label={label} title={label} className="shrink-0 opacity-75">
      <GitFork aria-hidden="true" className="w-3 h-3" />
    </span>
  );
}

export default function App() {
  const initialRoute = useMemo(loadInitialRoute, []);
  const [themeId, setThemeId] = useState<string>(() => localStorage.getItem('niu:theme') || 'one-dark-pro');
  const t = THEMES[themeId] || THEMES['one-dark-pro'];
  const [fontId, setFontId] = useState<string>(() => localStorage.getItem('niu:fontFamily') || DEFAULT_FONT_ID);
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('niu:fontSize'));
    return Number.isFinite(saved) && saved >= 10 && saved <= 18 ? saved : DEFAULT_FONT_SIZE;
  });
  const [viewScale, setViewScale] = useState<number>(() => {
    const saved = Number(localStorage.getItem('niu:viewScale'));
    return Number.isFinite(saved) && saved >= 75 && saved <= 175 ? saved : DEFAULT_VIEW_SCALE;
  });
  const [paneGaps, setPaneGaps] = useState<boolean>(() => localStorage.getItem('niu:paneGaps') === '1');
  const [settingsOpen, setSettingsOpen] = useState(initialRoute.settingsOpen);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>(initialRoute.settingsTab);
  const [mcpMenuOpen, setMcpMenuOpen] = useState(false);
  const [mcpToggleBusyId, setMcpToggleBusyId] = useState<string | null>(null);
  const [mcpFailedIds, setMcpFailedIds] = useState<Record<string, string>>({});

  const activeFontStack = useMemo(() => resolveFontStack(fontId), [fontId]);

  useEffect(() => {
    localStorage.setItem('niu:theme', themeId);
    syncThemeCssVars(t);
  }, [themeId]);

  useEffect(() => {
    localStorage.setItem('niu:fontFamily', fontId);
    localStorage.setItem('niu:fontSize', String(fontSize));
    syncFontCssVars(fontId, fontSize);
  }, [fontId, fontSize]);

  useEffect(() => {
    localStorage.setItem('niu:viewScale', String(viewScale));
    syncViewScale(viewScale);
  }, [viewScale]);

  useEffect(() => {
    localStorage.setItem('niu:paneGaps', paneGaps ? '1' : '0');
  }, [paneGaps]);

  const [activeNav, setActiveNav] = useState<NavId>(initialRoute.activeNav);
  const [notesVisited, setNotesVisited] = useState(false);
  useEffect(() => {
    if (activeNav === 'notes') setNotesVisited(true);
  }, [activeNav]);

  const isMobile = useIsMobile();
  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;
  const [selectedAutomationId, setSelectedAutomationId] = useState<string | null>(initialRoute.initialAutomationId);
  const [automations, setAutomations] = useState<NormalizedAutomation[]>([]);
  const [automationRefreshSeq, setAutomationRefreshSeq] = useState(0);
  const [runningAutomationIds, setRunningAutomationIds] = useState<Record<string, boolean>>({});
  const [automationLiveSteps, setAutomationLiveSteps] = useState<
    Record<string, Record<string, { status: string; tokensIn?: number; tokensOut?: number; durationMs?: number; error?: string }>>
  >({});
  const [activeView, setActiveView] = useState<ViewId>(initialRoute.activeView);
  const [quakeOpen, setQuakeOpen] = useState<boolean>(initialRoute.initialQuakeOpen);
  const [quakeFocusSeq, setQuakeFocusSeq] = useState(0);
  const quakeOpenRef = useRef(quakeOpen);
  quakeOpenRef.current = quakeOpen;
  const doubleEscapeRef = useRef(doubleEscapeDetector());
  const [quakeConn, setQuakeConn] = useState<QuakeConnState>('idle');
  const [dependencyRun, setDependencyRun] = useState<{ command: string; id: number } | null>(null);
  const dependencyCommand = dependencyRun?.command;
  // Hiding the drawer must not kill an in-progress package manager.
  useEffect(() => {
    if (dependencyRun && !quakeOpen && quakeConn === 'exited') {
      setDependencyRun(null);
      setQuakeConn('idle');
    }
  }, [dependencyRun, quakeOpen, quakeConn]);

  const runDependencyInTerminal = (command: string) => {
    setSettingsOpen(false);
    setQuakeOpen(true);
    setQuakeFocusSeq(s => s + 1);
    if (dependencyCommand && quakeConn !== 'exited') {
      throw new Error('Finish the current terminal operation first, then retry');
    }
    setQuakeConn('connecting');
    setDependencyRun(prev => ({ command, id: (prev?.id ?? 0) + 1 }));
    flashPill('Opened terminal for sudo. Click Recheck in Updates when done.');
  };

  const toggleQuakeTerminal = () => {
    setQuakeOpen((prev) => {
      const next = !prev;
      if (next) setQuakeFocusSeq((s) => s + 1);
      return next;
    });
  };
  const [ptySlots, setPtySlots] = useState<[string | null, string | null]>([null, null]);
  const [tuiLayout, setTuiLayout] = useState<TuiLayoutId>(() => {
    const saved = localStorage.getItem('niu:tuiLayout');
    if (
      saved === 'single' ||
      saved === 'split-h' ||
      saved === 'split-v' ||
      saved === 'lead-stack' ||
      saved === 'grid-2x2'
    ) {
      return saved;
    }
    return 'lead-stack';
  });
  const [tuiStateBySession, setTuiStateBySession] = useState<Record<string, TuiSessionPaneState>>({});

  useEffect(() => {
    try {
      localStorage.setItem('niu:tuiLayout', tuiLayout);
    } catch {
      // ignore
    }
  }, [tuiLayout]);
  const [hcFlights, setHcFlights] = useState<HcFlightEvent[]>([]);
  const hcFlightDedupeRef = useRef<Map<string, number>>(new Map());
  const triggerHcFlight = (direction: 'to-lead' | 'to-agent', agentHerdrId: string, label: string, delayMs = 0) => {
    const key = `${direction}:${agentHerdrId}`;
    const now = Date.now();
    const last = hcFlightDedupeRef.current.get(key) || 0;
    if (now - last < 1200) return;
    hcFlightDedupeRef.current.set(key, now);
    const enqueue = () => {
      setHcFlights((prev) => [
        ...prev.slice(-8),
        { id: `hc-${now}-${Math.random().toString(36).slice(2, 6)}`, label, direction, agentHerdrId },
      ]);
    };
    if (delayMs > 0) window.setTimeout(enqueue, delayMs);
    else enqueue();
  };
  const [leftOpen, setLeftOpen] = useState(true);
  const [layout, setLayout] = useState<IdeLayout>(() =>
    localStorage.getItem('niu:layout') === 'focus' ? 'focus' : 'default'
  );
  const [rightOpen, setRightOpen] = useState(true);
  const [pageNotesOpen, setPageNotesOpen] = useState(() => window.innerWidth >= 1280);
  const [panelMode, setPanelMode] = useState('agents');

  const [machines, setMachines] = useState<WorkspaceMachine[]>([]);
  const [machineStatus, setMachineStatus] = useState<
    Record<string, { online: boolean; latencyMs?: number; error?: string }>
  >({});
  const [checkingMachines, setCheckingMachines] = useState(false);
  const [projects, setProjects] = useState<ProjectConfig[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const vaultSessions = useMemo(() => {
    const domainByProjectId = new Map(projects.map((project) => [project.id, project.domain]));
    return sessions.filter(s => s.workspace_mode !== 'directory').map((session) => ({
      ...session,
      domain: domainByProjectId.get(session.project_id),
    }));
  }, [sessions, projects]);
  const [promptSendStatus, setPromptSendStatus] = useState<{ sessionId: string; text: string } | null>(null);
  useEffect(() => {
    if (!promptSendStatus) return;
    const timeout = window.setTimeout(() => setPromptSendStatus(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [promptSendStatus]);
  const [vcsBadgesBySession, setVcsBadgesBySession] = useState<
    Record<
      string,
      {
        actionNeeded: boolean;
        priority: 'high' | 'normal';
        reason: string;
        stagedCount: number;
        unstagedCount: number;
        unpushedCount: number;
        pushProposalsCount: number;
      }
    >
  >({});
  const [activeSessionId, setActiveSessionId] = useState<string>(() => localStorage.getItem('niu:activeSessionId') || '');

  useEffect(() => {
    function onHashChange() {
      const hash = window.location.hash.replace(/^#\/?/, '').trim();
      const [head, sub] = hash.split('/');
      const terminalPage = head === 'workspace' ? sub : head;
      if (terminalPage === 'pty' || terminalPage === 'tmux') {
        setSettingsOpen(false);
        setActiveNav(terminalPage);
        return;
      }
      if (head === 'notifications') {
        setSettingsTab('alerts');
        setSettingsOpen(true);
        return;
      }
      if (head === 'automation') {
        setSettingsOpen(false);
        setActiveNav('automation');
        setSelectedAutomationId(sub ? safeDecodeURIComponent(sub) : null);
        return;
      }
      const route = parseSettingsHash(window.location.hash);
      if (route) {
        setSettingsTab(route.tab);
        setSettingsOpen(true);
      } else {
        setSettingsOpen(false);
      }
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Remember the view for the session it was chosen in (the ref already points at the new session during a switch).
  useEffect(() => {
    writeSessionView(activeSessionIdRef.current, activeView);
  }, [activeView]);

  useEffect(() => {
    localStorage.setItem('niu:activeNav', activeNav);
    localStorage.setItem('niu:activeView', activeView);
    localStorage.setItem('niu:settingsOpen', settingsOpen ? '1' : '0');
    localStorage.setItem('niu:settingsTab', settingsTab);
    const previous = parseSettingsHash(window.location.hash);
    const nextHash = settingsOpen
      ? settingsHash(settingsTab)
      : activeNav === 'workspace'
        ? `#/workspace/${activeView}`
        : activeNav === 'automation' && selectedAutomationId
          ? `#/automation/${encodeURIComponent(selectedAutomationId)}`
          : `#/${activeNav}`;
    if (window.location.hash !== nextHash) {
      if (settingsOpen && previous && previous.tab !== settingsTab) {
        window.history.pushState(null, '', nextHash);
      } else {
        window.history.replaceState(null, '', nextHash);
      }
    }
  }, [activeNav, activeView, settingsOpen, settingsTab, selectedAutomationId]);

  useEffect(() => {
    if (activeSessionId) {
      localStorage.setItem('niu:activeSessionId', activeSessionId);
    } else {
      localStorage.removeItem('niu:activeSessionId');
    }
  }, [activeSessionId]);
  const [agents, setAgents] = useState<AgentNode[]>([]);
  const [sessionAttention, setSessionAttention] = useState<SessionAttention>({});
  const statusSnapshotRef = useRef<StatusSnapshot>({ at: 0, statuses: {} });
  const [blockedAgentsByKey, setBlockedAgentsByKey] = useState<Record<string, AgentNode>>({});
  const [blockedPromptsByKey, setBlockedPromptsByKey] = useState<Record<string, ActiveBlockedPrompt>>({});
  /** A card whose dialog is gone must not stay clickable: its keys would reach whatever is on screen now. */
  const dropBlockedPrompts = useCallback((keys: string[]) => {
    setBlockedPromptsByKey((prev) => {
      const stale = keys.filter((k) => k in prev);
      if (!stale.length) return prev;
      const next = { ...prev };
      for (const k of stale) delete next[k];
      return next;
    });
  }, []);
  const [blockedResolutionsByKey, setBlockedResolutionsByKey] = useState<Record<string, BlockedResolutionRecord[]>>(() => {
    try {
      const raw = sessionStorage.getItem('niu:blockedResolutions');
      return raw ? (JSON.parse(raw) as Record<string, BlockedResolutionRecord[]>) : {};
    } catch {
      return {};
    }
  });
  const recordBlockedResolution = useCallback(
    (
      sessionId: string,
      herdrId: string,
      kind: BlockedResolutionRecord['kind'],
      optionLabel?: string,
      dedupeWindowMs = 0
    ) => {
      if (!sessionId || !herdrId) return;
      const key = `${sessionId}:${herdrId}`;
      const now = Date.now();
      setBlockedResolutionsByKey((prev) => {
        const list = prev[key] || [];
        if (dedupeWindowMs > 0 && list.length > 0 && now - list[list.length - 1].resolvedAt < dedupeWindowMs) {
          return prev;
        }
        const nextList = [...list.slice(-19), { herdrId, kind, optionLabel, resolvedAt: now }];
        const next = { ...prev, [key]: nextList };
        try {
          sessionStorage.setItem('niu:blockedResolutions', JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    []
  );
  const [edges, setEdges] = useState<AgentEdge[]>([]);
  const [activeHerdrId, setActiveHerdrId] = useState('t1');
  const [selectedNodeId, setSelectedNodeId] = useState('t1');

  const [routing, setRouting] = useState<RoutingConfig | null>(null);
  const [mcpBuiltins, setMcpBuiltins] = useState<McpRegistry['builtins']>([]);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [sessionMcpState, setSessionMcpState] = useState<SessionMcpState>({ selected: [], pending: [] });
  const [skillMcpPrompt, setSkillMcpPrompt] = useState<{
    sessionId: string;
    herdrId: string;
    message: string;
    isRetryApproval: boolean;
    attached: ChatAttachment[];
    steerOpts?: { skillSlug?: string; btw?: boolean; bypassSlashCommands?: boolean };
    skillSlug: string;
    missingIds: string[];
    requestIds: string[];
  } | null>(null);
  // Keep the original composer submission pending through confirmation.
  // Only cancellation or a failed retry should restore its text and attachments.
  const skillSubmit = useRef<((sent: boolean) => void) | null>(null);
  const decidingSkill = useRef(false);
  const cancelSkillConfirmation = () => {
    skillSubmit.current?.(false);
    skillSubmit.current = null;
    setSkillMcpPrompt(null);
  };
  const [skillMcpBusy, setSkillMcpBusy] = useState(false);
  const [skillMcpError, setSkillMcpError] = useState<{ message: string; pairing: boolean } | null>(null);
  const [worktreeByDefault, setWorktreeByDefault] = useState(true);
  const [vaultNotes, setVaultNotes] = useState<VaultNoteRecord[]>([]);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [skillsSync, setSkillsSync] = useState<SkillsSyncStatus | null>(null);
  const [promptStore] = useState(createPromptDraftStore);
  const leadPromptDraft = useMemo(
    () => ({ subscribe: promptStore.subscribe, get: () => promptStore.read(activeSessionId) }),
    [promptStore, activeSessionId]
  );
  const setPromptValue = useCallback((value: string | ((prev: string) => string)) => {
    promptStore.update((prev) => {
      const scoped = prev.diffDrafts.get(activeSessionId);
      const text = typeof value === 'function' ? value(scoped ?? prev.text) : value;
      if (scoped === undefined) return { ...prev, text };
      const diffDrafts = new Map(prev.diffDrafts);
      diffDrafts.set(activeSessionId, text);
      return { ...prev, diffDrafts };
    });
  }, [activeSessionId, promptStore]);
  const [researchTopics, setResearchTopics] = useState<ResearchTopicSummary[]>([]);
  const [selectedResearchTopicId, setSelectedResearchTopicId] = useState<string | null>(null);
  // In-memory only ephemeral draft (never localStorage, never DB).
  const [ephemeralResearchDraft, setEphemeralResearchDraft] = useState<EphemeralResearchDraft>({
    draftTitle: '',
    modelSlot: 'primary',
    grounding: 'auto',
    messages: [],
  });
  const ephemeralResearchTarget =
    (ephemeralResearchDraft.modelSlot === 'secondary' ? routing?.researchDefault?.fallback : undefined) ??
    routing?.researchDefault;
  const [researchRefreshingIds, setResearchRefreshingIds] = useState<Record<string, string>>({});
  const [researchTopicRefreshSeq, setResearchTopicRefreshSeq] = useState(0);
  const pendingResearchSeqRef = useRef(0);
  const [pendingResearchPrompt, setPendingResearchPrompt] = useState<{ text: string; seq: number } | null>(null);
  const selectedResearchTopicIdRef = useRef<string | null>(null);
  selectedResearchTopicIdRef.current = selectedResearchTopicId;
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm(t);

  const [transcriptsByKey, setTranscriptsByKey] = useState<Record<string, TranscriptBlock[]>>(() => loadTranscripts(localStorage));
  const [activeRunsByKey, setActiveRunsByKey] = useState<ActiveRuns>({});
  const [recentDoneBySession, setRecentDoneBySession] = useState<Record<string, number>>({});
  useRerenderOnExpiry(recentDoneBySession, RECENT_DONE_MS);

  // Stream history survives Vite HMR reloads and browser refreshes.
  const [transcriptWriter] = useState(() => createTranscriptWriter(localStorage, transcriptsByKey));
  useEffect(() => transcriptWriter.update(transcriptsByKey), [transcriptWriter, transcriptsByKey]);
  useEffect(() => {
    // A phone may discard a hidden page without a `pagehide`.
    const flushHidden = () => { if (document.hidden) transcriptWriter.flush(); };
    window.addEventListener('pagehide', transcriptWriter.flush);
    document.addEventListener('visibilitychange', flushHidden);
    return () => {
      window.removeEventListener('pagehide', transcriptWriter.flush);
      document.removeEventListener('visibilitychange', flushHidden);
      transcriptWriter.flush();
    };
  }, [transcriptWriter]);
  const dropSessionTranscripts = useCallback((sessionId: string) => {
    transcriptWriter.dropSession(sessionId);
    setTranscriptsByKey((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        if (k.startsWith(`${sessionId}:`)) delete next[k];
      }
      return next;
    });
  }, [transcriptWriter]);
  const activeDomainRef = useRef<DomainName>('PERSONAL');
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const [bootState, setBootState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bootError, setBootError] = useState<string | null>(null);
  /** Bumped on agent activity in the active session; the Files tab refreshes (debounced) on change. */
  const [filesDirtySeq, setFilesDirtySeq] = useState(0);
  const [spawnBusy, setSpawnBusy] = useState(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [newSessionMachineId, setNewSessionMachineId] = useState<string>();
  const [newSessionModalProjectId, setNewSessionModalProjectId] = useState<string | null>(null);
  const [newSessionBusy, setNewSessionBusy] = useState(false);
  const [newSessionError, setNewSessionError] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProviderEntry[]>([]);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [providersChecking, setProvidersChecking] = useState(false);
  const [providersFetchingAll, setProvidersFetchingAll] = useState(false);
  const [providerFetchingById, setProviderFetchingById] = useState<Record<string, boolean>>({});
  const [providerFetchErrorById, setProviderFetchErrorById] = useState<Record<string, string | null>>({});
  const [providerInstallingById, setProviderInstallingById] = useState<Record<string, boolean>>({});
  const inDiffView = activeNav === 'workspace' && activeView === 'diff';
  const diffRequestRef = useRef<AbortController | null>(null);
  const diffSendsRef = useRef(new Set<string>());
  const [diffSends, setDiffSends] = useState<ReadonlySet<string>>(() => new Set());
  const [diffStaleHint, setDiffStaleHint] = useState(false);
  const [fullDiffLoading, setFullDiffLoading] = useState(false);
  const [fullDiffError, setFullDiffError] = useState<string | null>(null);
  const [diffReveal, setDiffReveal] = useState<{ sessionId: string; path: string } | null>(null);
  const clearDiffReveal = useCallback(() => setDiffReveal(null), []);
  const [permissionMode, setPermissionMode] = useState<'ask' | 'accept-edits' | 'plan' | 'auto'>(() => {
    try {
      const saved = localStorage.getItem('niu:permissionMode');
      if (saved === 'ask' || saved === 'accept-edits' || saved === 'plan' || saved === 'auto') return saved;
      if (localStorage.getItem('niu:autoApprove') === 'true') return 'auto';
    } catch {
      // ignore
    }
    return 'ask';
  });
  const autoApprove = permissionMode === 'auto';
  const permissionModeRef = useRef(permissionMode);
  permissionModeRef.current = permissionMode;
  const [diffSnapshot, setDiffSnapshot] = useState<{ sessionId: string; text: string } | null>(null);
  const diffText = diffSnapshot?.sessionId === activeSessionId ? diffSnapshot.text : '';
  const [gitStatus, setGitStatus] = useState<{
    staged: number;
    modified: number;
    untracked: number;
    additions: number;
    deletions: number;
    clean: boolean;
  } | null>(null);
  const [chatDiffOpen, setChatDiffOpen] = useState(false);
  const [chatDiffLoading, setChatDiffLoading] = useState(false);
  const [alert, setTitleAlert] = useState<{ panel: string; title: string; session: string } | null>(null);
  const [ptyFocusRequest, setPtyFocusRequest] = useState<{ herdrId: string; seq: number } | null>(null);
  const [toasts, setToasts] = useState<(ToastItem & { inNotes: boolean; expiresAt?: number })[]>([]);
  const visibleToasts = useMemo(
    () => toasts.filter((toast) => toast.inNotes === (activeNav === 'notes')),
    [toasts, activeNav],
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('commands');
  const [paletteQuery, setPaletteQuery] = useState('');
  const paletteStateRef = useRef({ open: false, mode: 'commands' as PaletteMode });
  paletteStateRef.current = { open: paletteOpen, mode: paletteMode };
  const [spawnModalOpen, setSpawnModalOpen] = useState(false);
  const [spawnRole, setSpawnRole] = useState('ui-design');
  const [spawnTask, setSpawnTask] = useState('');
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [workspaceProjectId, setWorkspaceProjectId] = useState('');
  const [spacesCollapsed, setSpacesCollapsed] = useState(() => localStorage.getItem('niu:spacesCollapsed') === '1');
  const [sessionsCollapsed, setSessionsCollapsed] = useState(() => localStorage.getItem('niu:sessionsCollapsed') === '1');
  useEffect(() => {
    localStorage.setItem('niu:spacesCollapsed', spacesCollapsed ? '1' : '0');
  }, [spacesCollapsed]);
  useEffect(() => {
    localStorage.setItem('niu:sessionsCollapsed', sessionsCollapsed ? '1' : '0');
  }, [sessionsCollapsed]);
  const [editSummaryTarget, setEditSummaryTarget] = useState<SessionRecord | null>(null);
  const [editSummaryDraft, setEditSummaryDraft] = useState('');
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<{ sessionId: string; top: number; left: number } | null>(null);
  const [sessionDetails, setSessionDetails] = useState<{ sessionId: string; mcp: SessionMcpState | null; error: string | null } | null>(null);
  const [spaceMenu, setSpaceMenu] = useState<{ projectId: string; top: number; left: number } | null>(null);
  const [collapsedMachines, setCollapsedMachines] = useState<Record<string, boolean>>({});
  const [settingsOpenAddMachine, setSettingsOpenAddMachine] = useState(false);
  const [projectPickerMachine, setProjectPickerMachine] = useState<WorkspaceMachine | null>(null);
  const [sessionActionBusyId, setSessionActionBusyId] = useState<string | null>(null);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<SessionRecord | null>(null);
  const [deleteRemoveWorktree, setDeleteRemoveWorktree] = useState(false);
  const [deleteSkipSummary, setDeleteSkipSummary] = useState(false);
  const [deleteSummaryError, setDeleteSummaryError] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [healthReport, setHealthReport] = useState<HealthcheckReport | null>(null);
  const [healthBusy, setHealthBusy] = useState<'check' | 'fix' | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [healthOptional, setHealthOptional] = useState(false);
  const healthRunning = useRef(false);
  const loadHealthcheck = async () => {
    if (healthRunning.current) return;
    healthRunning.current = true;
    setHealthBusy('check');
    setHealthError(null);
    try {
      const res = await hubFetch<HealthcheckReport>('/api/healthcheck');
      setHealthReport(res);
      setHealthError(null);
    } catch (err) {
      setHealthError((err as Error).message);
    } finally {
      healthRunning.current = false;
      setHealthBusy(null);
    }
  };

  const runHealthcheckFix = async (opts: { installDeps: boolean; includeOptional: boolean }) => {
    if (healthRunning.current) return;
    healthRunning.current = true;
    setHealthBusy('fix');
    setHealthError(null);
    try {
      const res = await hubFetch<HealthcheckReport>('/api/healthcheck/fix', {
        method: 'POST',
        body: JSON.stringify({
          installDeps: opts.installDeps,
          includeOptional: opts.includeOptional,
          onboard: true,
        }),
      });
      setHealthReport(res);
      const fixedCount = (res.actionsTaken || []).filter((a) => a.status === 'fixed').length;
      flashPill(
        fixedCount > 0
          ? `Healthcheck fixed ${fixedCount} issue${fixedCount === 1 ? '' : 's'} (${res.status})`
          : `Healthcheck complete (${res.status})`
      );
    } catch (err) {
      const msg = (err as Error).message;
      setHealthError(msg);
      notifyError(`Healthcheck failed: ${msg}`);
    } finally {
      healthRunning.current = false;
      setHealthBusy(null);
    }
  };

  const toastSeqRef = useRef(0);
  const dismissToast = (id: string) => setToasts((prev) => prev.filter((x) => x.id !== id));
  const notify = (message: string, kind: ToastItem['kind'] = 'info', action?: ToastItem['action']) => {
    const id = `toast-${++toastSeqRef.current}`;
    const inNotes = activeNavRef.current === 'notes';
    const duration = inNotes ? NOTES_TOAST_DURATION_MS : TOAST_DURATION_MS;
    const expiresAt = kind === 'error' ? undefined : performance.now() + duration;
    const toast = { id, message, kind, inNotes, expiresAt, action };
    setToasts((prev) => {
      if (inNotes) return [...prev, toast];
      const globalToasts = prev.filter((entry) => !entry.inNotes && entry.message !== message);
      return [...prev.filter((entry) => entry.inNotes), ...[...globalToasts, toast].slice(-5)];
    });
  };
  useEffect(() => {
    const nextExpiry = toasts.reduce((next, toast) => Math.min(next, toast.expiresAt ?? Infinity), Infinity);
    if (nextExpiry === Infinity) return;
    const timer = window.setTimeout(() => {
      const now = performance.now();
      setToasts((prev) => prev.filter(({ expiresAt }) => expiresAt === undefined || expiresAt > now));
    }, Math.ceil(nextExpiry - performance.now()));
    return () => window.clearTimeout(timer);
  }, [toasts]);
  const flashPill = (msg: string) => notify(msg);
  const notifyError = (msg: string) => notify(msg, 'error');

  // "Switch to ADE?" suggestion (docs/ADE_VIEW_SUGGESTION.md). `source` 'nav' = returned to Workspace
  // from another page (shown every time); 'switch' = changed Space/session (cooldown + backoff).
  const [adeSuggestion, setAdeSuggestion] = useState<{ view: ViewId; source: 'nav' | 'switch'; seq: number } | null>(
    null
  );
  const adeSeqRef = useRef(0);
  const [adeMuted, setAdeMuted] = useState(loadAdeMuted);
  const changeAdeMuted = (muted: boolean) => {
    saveAdeMuted(muted);
    setAdeMuted(muted);
    if (muted) setAdeSuggestion(null);
  };
  const showAdeSuggestion = (source: 'nav' | 'switch') =>
    setAdeSuggestion({ view: activeView, source, seq: ++adeSeqRef.current });
  const closeAdeSuggestion = (manual: boolean) => {
    if (adeSuggestion?.source === 'switch') recordAdeIgnore();
    if (manual) recordAdeDismissal();
    setAdeSuggestion(null);
  };

  const [leadLoadState, setLeadLoadState] = useState<LeadLoadState>('idle');
  const leadRequestRef = useRef(0);

  const syncBlockedAgentNode = (sid: string, node: AgentNode) => {
    if (!sid || !node?.herdr_id) return;
    const key = `${sid}:${node.herdr_id}`;
    setBlockedAgentsByKey((prev) => {
      if (node.status === 'blocked' && node.role !== 'orchestrator-parked') {
        if (
          prev[key] &&
          prev[key].status === node.status &&
          prev[key].summary === node.summary &&
          prev[key].name === node.name
        ) {
          return prev;
        }
        return { ...prev, [key]: node };
      }
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const syncBlockedSessionNodes = (sid: string, nodes: AgentNode[]) => {
    if (!sid) return;
    const prefix = `${sid}:`;
    setBlockedAgentsByKey((prev) => {
      const next: Record<string, AgentNode> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      for (const n of nodes) {
        if (n.status === 'blocked' && n.role !== 'orchestrator-parked') {
          next[`${sid}:${n.herdr_id}`] = n;
        }
      }
      return next;
    });
  };

  const loadAttentionAgents = async () => {
    try {
      const res = await hubFetch<{ nodes: AgentNode[] }>('/api/agents/attention');
      const next: Record<string, AgentNode> = {};
      for (const n of res.nodes || []) {
        if (n.status === 'blocked' && n.role !== 'orchestrator-parked') {
          next[`${n.session_id}:${n.herdr_id}`] = n;
        }
      }
      setBlockedAgentsByKey(next);
    } catch {
      // best-effort
    }
  };

  const loadSessionAgents = async (sid: string, ensureLead = true) => {
    if (!sid) return;
    type Graph = { nodes: AgentNode[]; edges: AgentEdge[] };
    const base = `/api/sessions/${encodeURIComponent(sid)}`;
    const request = ensureLead ? ++leadRequestRef.current : leadRequestRef.current;
    const isCurrent = () => sid === activeSessionIdRef.current && request === leadRequestRef.current;
    const applyGraph = (data: Graph, requestedAt: number) => {
      if (!isCurrent()) return;
      syncBlockedSessionNodes(sid, data.nodes);
      setAgents(mergeFetchedAgents(data.nodes, requestedAt, statusSnapshotRef.current));
      setEdges(data.edges);
      const fallback = (data.nodes.find(isLeadNode) || data.nodes[0])?.herdr_id;
      if (fallback) {
        // Functional updates: always compare against the *current* focus, never a stale closure value.
        const keepOrFallback = (prev: string) => (data.nodes.some((n) => n.herdr_id === prev) ? prev : fallback);
        setActiveHerdrId(keepOrFallback);
        setSelectedNodeId(keepOrFallback);
      }
    };
    const reportError = (err: unknown) => {
      if (isCurrent()) notifyError(`Could not load agents: ${errorMessage(err)}`);
    };
    const ensure = async () => {
      const requestedAt = Date.now();
      const permissionMode = permissionModeRef.current;
      const data = await hubFetch<Graph>(`${base}/ensure-lead`, {
        method: 'POST',
        body: JSON.stringify({ bypassPermissions: permissionMode === 'auto', permissionMode }),
      });
      applyGraph(data, requestedAt);
    };

    if (ensureLead && (!agents.length || sid !== activeSessionId)) setLeadLoadState('restoring');
    try {
      const requestedAt = Date.now();
      const data = await hubFetch<Graph>(`${base}/agents`);
      if (!isCurrent()) return;
      if (!ensureLead || data.nodes.some(isLeadNode)) {
        applyGraph(data, requestedAt);
        if (ensureLead) void ensure().catch(reportError);
        return;
      }
      setLeadLoadState('starting');
      await ensure();
    } catch (err) {
      reportError(err);
    } finally {
      if (ensureLead && isCurrent()) setLeadLoadState('idle');
    }
  };

  const loadSessionMcps = useCallback(async (sid: string) => {
    if (!sid) {
      setSessionMcpState({ selected: [], pending: [] });
      return;
    }
    try {
      const next = await hubFetch<SessionMcpState>(
        `/api/sessions/${encodeURIComponent(sid)}/mcps`
      );
      if (activeSessionIdRef.current !== sid) return;
      setSessionMcpState({
        selected: Array.isArray(next.selected) ? next.selected : [],
        pending: Array.isArray(next.pending) ? next.pending : [],
        agents: Array.isArray(next.agents) ? next.agents : undefined,
      });
    } catch {
      if (activeSessionIdRef.current !== sid) return;
      setSessionMcpState({ selected: [], pending: [] });
    }
  }, []);

  /** Switch the active session: clear the previous session's agents right away, then load the new ones. */
  const selectSession = (sid: string, opts?: { source: 'user' }) => {
    if (!sid) return;
    setWorkspaceProjectId('');
    if (sid === activeSessionId && sid === activeSessionIdRef.current && agents.length > 0) {
      void loadSessionMcps(sid);
      return;
    }
    activeSessionIdRef.current = sid;
    setActiveSessionId(sid);
    if (sid !== activeSessionId) {
      setActiveView(readSessionView(sid) ?? 'chat');
      setAgents([]);
      setEdges([]);
      setDiffSnapshot(null);
      setAdeSuggestion(null);
      setSessionMcpState({ selected: [], pending: [] });
      cancelSkillConfirmation();
      setSkillMcpError(null);
      if (
        opts?.source === 'user' &&
        !adeMuted &&
        activeNav === 'workspace' &&
        activeView !== 'chat' &&
        bootState === 'ready' &&
        !quakeOpen &&
        !quakeModalBlockedRef.current &&
        claimSwitchSuggestion(`${sid}:${activeView}`)
      ) {
        showAdeSuggestion('switch');
      }
    }
    void loadSessionAgents(sid);
    void loadSessionMcps(sid);
  };

  const loadVaultNotes = async () => {
    const res = await hubFetch<{ notes: VaultNoteRecord[] }>('/api/vault/notes');
    setVaultNotes(res.notes);
  };

  /** Asks the Notes view to show a note or start a new one. */
  const [notesTarget, setNotesTarget] = useState<NotesTarget | null>(null);
  const notesTargetSeqRef = useRef(0);
  const openNotesView = (request: Omit<NotesTarget, 'seq'> = {}) => {
    setSettingsOpen(false);
    setActiveNav('notes');
    setNotesTarget({ ...request, seq: ++notesTargetSeqRef.current });
  };

  /** The mobile layout is read-only, so requests to edit a note open its reader there. */
  const openNoteForEditing = (noteId: string) => {
    if (isMobile) openNotesView({ noteId });
    else openNoteEditor(noteId);
  };

  const openQuickBookmarkedNote = () => {
    const noteId = getPrimaryBookmarkedNote(activeDomainRef.current);
    if (!noteId) return flashPill('No bookmarked note. Right-click a note and choose Bookmark.');
    openNoteForEditing(noteId);
  };

  const openProposalSession = (proposalSessionId?: string | null) => {
    if (
      proposalSessionId &&
      proposalSessionId !== activeSessionIdRef.current &&
      sessions.some((s) => s.id === proposalSessionId)
    ) {
      selectSession(proposalSessionId);
    }
    acceptAdeSuggestion();
  };

  const insertIntoPrompt = (text: string) => {
    setPromptValue((prev) => `${prev}${prev && !/\s$/.test(prev) ? ' ' : ''}${text} `);
    setActiveNav('workspace');
    setActiveView('chat');
  };

  // "New proposal" toast. It only offers to open the note; it never moves focus.
  const [proposalToast, setProposalToast] = useState<{ id: string; title: string; domain: string } | null>(null);
  // It stays while the proposal is pending review (what the badge counts), unless opened or dismissed.
  const proposalToastSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!proposalToast) return;
    const note = vaultNotes.find((n) => n.id === proposalToast.id);
    // The list reloads shortly after the announcement, so a note not seen yet is not gone.
    if (note?.status === 'review') proposalToastSeenRef.current = note.id;
    else if (note || proposalToastSeenRef.current === proposalToast.id) setProposalToast(null);
  }, [proposalToast, vaultNotes]);
  const noteWindows = useNoteWindows();
  const noteWindowsRef = useRef(noteWindows);
  noteWindowsRef.current = noteWindows;
  /** Null until the first notes load, so existing notes are never announced. */
  const knownNoteIdsRef = useRef<Set<string> | null>(null);
  const vaultReloadTimerRef = useRef<number | undefined>(undefined);
  const scheduleVaultReload = () => {
    window.clearTimeout(vaultReloadTimerRef.current);
    vaultReloadTimerRef.current = window.setTimeout(() => void loadVaultNotes().catch(() => undefined), 500);
  };

  const announceNewProposal = async (id: string, movedInArchive: boolean) => {
    const known = knownNoteIdsRef.current;
    if (!known || known.has(id)) return;
    known.add(id);
    // Archiving or restoring is not a new proposal.
    if (movedInArchive) return;
    const note = await fetchNote(id, readSession(activeDomainRef.current, activeSessionIdRef.current || undefined)).catch(() => null);
    if (!note?.isProposal || noteWindowsRef.current.some((w) => w.id === id)) return;
    // Stay inside the domain on screen (WORK and PERSONAL never mix).
    if (note.domain !== 'UNASSIGNED' && note.domain !== activeDomainRef.current) return;
    setProposalToast({ id, title: note.title, domain: note.domain });
  };

  const loadSkills = async () => {
    const res = await hubFetch<{ skills: SkillRecord[]; sync?: SkillsSyncStatus }>('/api/skills');
    setSkills(res.skills);
    if (res.sync) setSkillsSync(res.sync);
  };

  const loadResearchTopics = useCallback(async () => {
    const res = await hubFetch<{ topics: ResearchTopicSummary[] }>('/api/research/topics');
    setResearchTopics(res.topics || []);
  }, []);

  const loadAutomations = useCallback(async () => {
    try {
      const res = await hubFetch<{ automations?: Automation[] } | Automation[]>('/api/automations');
      const raw = Array.isArray(res) ? res : res.automations || [];
      setAutomations(raw.map(normalizeAutomation));
    } catch {
      // Backend automation routes may not be enabled yet
    }
  }, []);

  const hasRunningAutomation = useMemo(
    () =>
      Object.values(runningAutomationIds).some(Boolean) ||
      automations.some((a) => a.running),
    [runningAutomationIds, automations]
  );

  const automationUnreadFailures = useMemo(
    () => automations.reduce((sum, a) => sum + (a.unreadFailures || 0), 0),
    [automations]
  );

  const triggerAutomationById = useCallback(async (automation: NormalizedAutomation) => {
    try {
      await hubFetch(`/api/automations/${encodeURIComponent(automation.id)}/run`, {
        method: 'POST',
        body: JSON.stringify({ dryRun: false }),
      });
      flashPill(`Started automation "${automation.name}"`);
      setAutomationRefreshSeq((n) => n + 1);
      void loadAutomations();
    } catch (err) {
      notifyError(`Failed to run "${automation.name}": ${errorMessage(err)}`);
    }
  }, [loadAutomations]);

  /**
   * Load everything the shell needs. Each endpoint is independent: one failing endpoint only loses its own
   * panel. Workspaces + sessions are essential; without them we show an error with Retry.
   */
  const loadBootstrap = async () => {
    setBootState('loading');
    const [ws, sess, rt, mcps, wt, notes, sk, res, prov] = await Promise.allSettled([
      hubFetch<{ machines: WorkspaceMachine[]; projects: ProjectConfig[] }>('/api/workspaces'),
      hubFetch<{ sessions: SessionRecord[] }>('/api/sessions'),
      hubFetch<{ routing: RoutingConfig }>('/api/routing'),
      hubFetch<McpRegistry>('/api/mcps'),
      hubFetch<{ worktreeByDefault: boolean }>('/api/settings/worktree'),
      hubFetch<{ notes: VaultNoteRecord[] }>('/api/vault/notes'),
      loadSkills(),
      hubFetch<{ topics: ResearchTopicSummary[] }>('/api/research/topics'),
      hubFetch<ProvidersStatePayload>('/api/providers'),
      loadAutomations(),
    ]);
    if (ws.status === 'fulfilled') {
      setMachines(ws.value.machines);
      setProjects(ws.value.projects);
    }
    if (sess.status === 'fulfilled') {
      setSessions(sess.value.sessions);
      pruneOrphanDiffComments(sess.value.sessions.map((session) => session.id));
    }
    if (rt.status === 'fulfilled') {
      setRouting(rt.value.routing);
      const rd = rt.value.routing.researchDefault;
      if (rd) {
        setEphemeralResearchDraft((prev) =>
          prev.messages.length === 0
            ? {
                ...prev,
                grounding: rd.grounding || prev.grounding,
              }
            : prev
        );
      }
    }
    if (mcps.status === 'fulfilled') {
      setMcpServers(mcps.value.connections);
      setMcpBuiltins(mcps.value.builtins);
    }
    if (wt.status === 'fulfilled') setWorktreeByDefault(wt.value.worktreeByDefault);
    if (notes.status === 'fulfilled') {
      setVaultNotes(notes.value.notes);
      knownNoteIdsRef.current = new Set(notes.value.notes.map((n) => n.id));
    }
    if (res.status === 'fulfilled') setResearchTopics(res.value.topics || []);
    if (prov.status === 'fulfilled') {
      setProviders(prov.value.providers);
      if (!prov.value.onboardingCompleted) {
        setOnboardingOpen(true);
        void handleRecheckProviders();
      }
    }

    const essentialFailure = [ws, sess].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (essentialFailure) {
      setBootError(errorMessage(essentialFailure.reason));
      setBootState('error');
      return;
    }
    const failedCount = [rt, mcps, wt, notes, sk, res, prov].filter((r) => r.status === 'rejected').length;
    if (failedCount > 0) notifyError(`Hub: ${failedCount} panel${failedCount === 1 ? '' : 's'} failed to load`);
    setBootError(null);
    setBootState('ready');

    const list = sess.status === 'fulfilled' ? sess.value.sessions : [];
    // Archived sessions have no running agents, so never open one on its own.
    const open = list.filter((x) => x.status !== 'archived');
    const current = open.find((x) => x.id === activeSessionIdRef.current) || open[0];
    if (current) selectSession(current.id);
    else if (sess.status === 'fulfilled' && activeSessionIdRef.current) {
      activeSessionIdRef.current = '';
      setActiveSessionId('');
      localStorage.removeItem('niu:activeSessionId');
    }
    void loadAttentionAgents();
  };

  const refreshMachineStatus = async (force = false) => {
    setCheckingMachines(true);
    try {
      const res = await hubFetch<{
        statuses: Record<string, { online: boolean; latencyMs?: number; error?: string }>;
      }>(`/api/workspaces/machines/status${force ? '?refresh=1' : ''}`);
      if (res.statuses) setMachineStatus(res.statuses);
    } catch {
      // Best-effort: local machines remain online even if endpoint isn't available yet
    } finally {
      setCheckingMachines(false);
    }
  };

  const [refreshingSpaces, setRefreshingSpaces] = useState(false);
  /** Reload the Spaces sidebar in place (machines, projects, sessions, link status) without a boot reload. */
  const refreshSpaces = async () => {
    setRefreshingSpaces(true);
    try {
      const [ws, sess] = await Promise.all([
        hubFetch<{ machines: WorkspaceMachine[]; projects: ProjectConfig[] }>('/api/workspaces?refresh=true'),
        hubFetch<{ sessions: SessionRecord[] }>('/api/sessions'),
        refreshMachineStatus(true),
      ]);
      setMachines(ws.machines);
      setProjects(ws.projects);
      setSessions(sess.sessions);
      void loadAttentionAgents();
    } catch (err) {
      notifyError(`Could not refresh spaces: ${errorMessage(err)}`);
    } finally {
      setRefreshingSpaces(false);
    }
  };

  useEffect(() => {
    if (machines.length === 0) return;
    void refreshMachineStatus(false);
    const id = window.setInterval(() => void refreshMachineStatus(false), 60_000);
    return () => window.clearInterval(id);
  }, [machines.length]);

  useEffect(() => {
    void loadBootstrap();
    // Drives the warning dot on Settings. A failure here stays quiet; Health Check reports its own.
    void loadHealthcheck();
  }, []);

  const [pendingPluginAttachments, setPendingPluginAttachments] = useState<{
    sessionId: string;
    seq: number;
    attachments: ChatAttachment[];
  } | null>(null);
  const pluginAttachmentSeqRef = useRef(0);

  const pluginSession = sessions.find(s => s.id === activeSessionId);
  const pluginDomain = pluginSession?.workspace_mode === 'directory' ? pluginSession.project_domain ?? 'WORK' : projects.find(p => p.id === pluginSession?.project_id)?.domain;
  const runtime = usePluginRuntime({
    session: pluginSession && pluginDomain && activeNav !== 'research'
      ? { id: pluginSession.id, domain: pluginDomain } : null,
    agents, skills, theme: { tokens: t, fontSize, viewScale },
    notify: (message, kind) => notify(message, kind === 'warning' ? 'info' : kind),
    async send(id, input) {
      if (!await handleSteerAgent(id, input.message, false, input.attachments, { skillSlug: input.skillSlug, bypassSlashCommands: true })) {
        throw new Error('Could not send. Check the agent and retry.');
      }
    },
  }, agents.find(a => a.session_id === activeSessionId && isLeadNode(a))?.herdr_id, (input) => {
    const targetSessionId = pluginSession?.id;
    if (!targetSessionId || targetSessionId !== activeSessionId) return;
    if (input.text) {
      setPromptValue((prev) => (prev ? `${prev}\n${input.text}` : input.text!));
    }
    if (input.attachments && input.attachments.length > 0) {
      const seq = ++pluginAttachmentSeqRef.current;
      setPendingPluginAttachments({ sessionId: targetSessionId, seq, attachments: [...input.attachments] });
    }
    setActiveNav('workspace');
    void switchView('chat');
    if (input.focusPrompt !== false) setFocusAdePrompt(true);
  });
  const pluginDialog = runtime.dialog;
  const pluginDispatch = useRef(runtime.dispatch);
  pluginDispatch.current = runtime.dispatch;
  const titleAlert = alert?.session === activeSessionId && runtime.panels.some(p => p.id === alert.panel)
    ? alert.title : null;
  useEffect(() => { if (!titleAlert) setTitleAlert(null); }, [titleAlert]);

  // Agent events may omit hc_state. Refresh on open and when a new agent lacks it.
  const needsTerminalState = Boolean(pluginDialog && agents.some(a => !a.hc_state));
  useEffect(() => {
    if (pluginDialog && activeSessionId) void loadSessionAgents(activeSessionId, false);
  }, [pluginDialog, activeSessionId, needsTerminalState]);

  // Global Ctrl+Space Command Palette, Quake Terminal (` / ~ / Ctrl+`), and Escape handler
  const quakeModalBlockedRef = useRef(false);
  quakeModalBlockedRef.current = Boolean(
    pluginDialog ||
      paletteOpen ||
      spawnModalOpen ||
      settingsOpen ||
      onboardingOpen ||
      newSessionModalProjectId !== null ||
      editSummaryTarget ||
      deleteSessionTarget ||
      projectPickerMachine
  );

  const adePromptFocusAllowedRef = useRef(false);
  adePromptFocusAllowedRef.current =
    activeNav === 'workspace' && activeView === 'chat' && !quakeOpen && !quakeModalBlockedRef.current;

  const [focusAdePrompt, setFocusAdePrompt] = useState(false);
  useEffect(() => {
    if (!adePromptFocusAllowedRef.current) setFocusAdePrompt(false);
  }, [activeNav, activeView, quakeOpen, paletteOpen, settingsOpen]);

  /** Switch to ADE (suggestion pill button, or `>` in the command palette). */
  const acceptAdeSuggestion = () => {
    recordAdeAccept();
    setPtyFocusRequest(null);
    setFocusAdePrompt(true);
    setAdeSuggestion(null);
    setQuakeOpen(false);
    // The palette opens over Settings, which would otherwise stay on top of ADE.
    setSettingsOpen(false);
    setSettingsOpenAddMachine(false);
    void switchView('chat');
  };

  // Drop the suggestion as soon as it no longer applies.
  const adeModalBlocked = quakeModalBlockedRef.current;
  useEffect(() => {
    if (!adeSuggestion) return;
    if (activeNav !== 'workspace' || activeView !== adeSuggestion.view || quakeOpen || adeModalBlocked) {
      setAdeSuggestion(null);
    }
  }, [adeSuggestion, activeNav, activeView, quakeOpen, adeModalBlocked]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (pluginDialog) return;
      const target = e.target instanceof Element ? e.target : null;
      if (pluginDispatch.current(e, () => shortcutBlocked({
        modal: quakeModalBlockedRef.current || Boolean(document.querySelector(
          'dialog[open], [role="dialog"]:not([data-floating-window]):not([data-note-window]), [role="alertdialog"]')),
        terminalOrNote: Boolean(target?.closest('.xterm') || inFloatingWindow(target)),
        editable: isEditableEventTarget(e.target),
        prompt: Boolean(target?.matches('[data-hc-prompt="true"]')),
      }))) return;
      const doubleEscape = doubleEscapeRef.current(e, e.timeStamp);
      if (e.isComposing) return;
      const isYenKey =
        e.code === 'IntlYen' || e.code === 'Backslash' || e.key === '¥' || e.key === '\\';

      // Press '>' in ADE view (when not already typing in a text field/terminal) to focus the chat input
      if (
        e.key === '>' &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        adePromptFocusAllowedRef.current &&
        !isEditableEventTarget(e.target)
      ) {
        const promptEl = document.querySelector<HTMLTextAreaElement>('[data-hc-prompt="true"]');
        if (promptEl) {
          e.preventDefault();
          e.stopPropagation();
          promptEl.focus();
          const len = promptEl.value.length;
          promptEl.setSelectionRange(len, len);
          return;
        }
      }

      // Ctrl+Shift+F toggles Focus mode from anywhere.
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyF') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) setLayout((l) => (l === 'focus' ? 'default' : 'focus'));
        return;
      }

      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const { open, mode } = paletteStateRef.current;
        if (open && mode === 'notes') {
          setPaletteOpen(false);
          setPaletteMode('commands');
        } else {
          setPaletteMode('notes');
          setPaletteOpen(true);
        }
        setPaletteQuery('');
        return;
      }

      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const { open, mode } = paletteStateRef.current;
        if (open && mode === 'commands') {
          setPaletteOpen(false);
        } else {
          setPaletteMode('commands');
          setPaletteOpen(true);
        }
        setPaletteQuery('');
        return;
      }
      // Single universal toggle: Ctrl+¥ (shows when closed, hides when open — works anywhere)
      if (e.ctrlKey && !e.altKey && !e.metaKey && isYenKey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        toggleQuakeTerminal();
        return;
      }
      if (doubleEscape) {
        const windowsMinimized = requestMinimizeVisibleWindows();
        if (windowsMinimized || quakeOpenRef.current) {
          // Swallowed, so it does not also reach the terminal behind the window just dismissed.
          e.preventDefault();
          e.stopPropagation();
          setQuakeOpen(false);
          return;
        }
      }
      if (e.key === 'Escape') {
        // Floating windows handle their own Escape; it must not also close the Quake terminal.
        if (e.target instanceof Element && inFloatingWindow(e.target)) return;
        if (quakeModalBlockedRef.current || mcpMenuOpen || sessionMenu || spaceMenu) {
          setPaletteOpen(false);
          setSpawnModalOpen(false);
          setSettingsOpen(false);
          setMcpMenuOpen(false);
          setSessionMenu(null);
          setSpaceMenu(null);
        } else if (!(e.target instanceof HTMLElement && e.target.closest('.xterm'))) {
          setQuakeOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mcpMenuOpen, sessionMenu, spaceMenu, pluginDialog]);

  const sessionLeads = agents.filter((agent) =>
    agent.session_id === activeSessionId && agent.role !== 'orchestrator-parked' && isLeadNode(agent)
  );
  const diffLead = sessionLeads.find((agent) => agent.role === 'orchestrator') ?? sessionLeads[0];
  const diffLeadBusy = !!diffLead && (
    !!activeRunsByKey[`${activeSessionId}:${diffLead.herdr_id}`] || diffLead.status === 'working'
  );
  const diffLeadState = deriveDiffLeadState(diffLead, diffLeadBusy, leadLoadState);

  // Live agent execution details from the Hub (/ws/events). Reconnects with backoff and resyncs on reconnect.
  const hubStatus = useHubEvents(
    (event, p) => {
      if (
        (event === 'agent:run:activity' || event === 'agent:run:done') &&
        p.sessionId === activeSessionIdRef.current
      ) {
        setFilesDirtySeq((n) => n + 1);
        if (inDiffView && event === 'agent:run:done' && p.herdrId === diffLead?.herdr_id) setDiffStaleHint(true);
      }
      if (event === 'pty:changed') {
        emitPtyChanged(p as PtyChangedPayload);
      } else if (event === 'plugins:changed') {
        void refreshInstalledPlugins();
      } else if (event === 'skills:updated') {
        void loadSkills();
      } else if (event === 'skills:sync') {
        setSkillsSync(p as unknown as SkillsSyncStatus);
      } else if (event === 'sessions:attention') {
        setSessionAttention(p.attention as SessionAttention);
        // Repairs a status whose own update was missed or overtaken by a slower agent list request.
        const statuses = p.statuses as StatusSnapshot['statuses'] | undefined;
        if (statuses) {
          statusSnapshotRef.current = { at: Date.now(), statuses };
          setAgents((prev) => applyStatuses(prev, statuses));
        }
      } else if (event === 'agent:run:start') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        const runId = String(p.runId || '');
        const startedAt = typeof p.startedAt === 'number' ? p.startedAt : Date.now();
        if (!sid || !hid) return;
        const key = `${sid}:${hid}`;
        setActiveRunsByKey((prev) => startRun(prev, sid, hid, runId, startedAt));
        if (runId) {
          const workerHerdrId = typeof p.workerHerdrId === 'string' && p.workerHerdrId ? p.workerHerdrId : undefined;
          const workerName = typeof p.workerName === 'string' ? p.workerName : workerHerdrId;
          const workerProvider = typeof p.workerProvider === 'string' ? (p.workerProvider as ProviderId) : undefined;
          const workerModel = typeof p.workerModel === 'string' ? p.workerModel : undefined;
          const initActs = Array.isArray(p.activities) ? (p.activities as RunActivityItem[]) : [];
          setTranscriptsByKey((prev) => {
            const list = prev[key] || [];
            if (list.some((b) => b.id === runId || b.runId === runId)) return prev;
            const block: TranscriptBlock = {
              id: runId,
              kind: 'run',
              runId,
              startedAt,
              status: 'running',
              ...(workerHerdrId ? { workerName, workerHerdrId, workerProvider, workerModel } : {}),
              activities: initActs,
            };
            return { ...prev, [key]: [...list, block] };
          });
        }
      } else if (event === 'agent:run:activity') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        const runId = String(p.runId || '');
        const activity = p.activity as RunActivityItem | undefined;
        if (!sid || !hid || !activity) return;
        const key = `${sid}:${hid}`;
        setTranscriptsByKey((prev) => {
          const list = prev[key] || [];
          const idx = list.findIndex((b) => b.id === runId || b.runId === runId);
          if (idx < 0) return prev;
          const target = list[idx];
          const acts = [...(target.activities || [])];
          const actIdx = acts.findIndex((a) => a.id === activity.id);
          if (actIdx >= 0) acts[actIdx] = activity;
          else acts.push(activity);
          const next = [...list];
          next[idx] = { ...target, activities: acts };
          return { ...prev, [key]: next };
        });
      } else if (event === 'agent:run:done') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        const runId = String(p.runId || '');
        const durationMs = typeof p.durationMs === 'number' ? p.durationMs : undefined;
        const activities = Array.isArray(p.activities) ? (p.activities as RunActivityItem[]) : undefined;
        const output = typeof p.output === 'string' ? p.output : undefined;
        const runStatus: 'done' | 'error' = p.status === 'error' ? 'error' : 'done';
        if (!sid || !hid) return;
        const key = `${sid}:${hid}`;
        setActiveRunsByKey((prev) => endRun(prev, sid, hid, runId));
        setRecentDoneBySession((prev) => ({ ...prev, [sid]: Date.now() }));
        if (runId) {
          const finishedAt = Date.now();
          setTranscriptsByKey((prev) => {
            const list = prev[key] || [];
            const idx = list.findIndex((b) => b.id === runId || b.runId === runId);
            if (idx < 0) return prev;
            const target = list[idx];
            if (sid === activeSessionIdRef.current && target.workerHerdrId) {
              triggerHcFlight(
                'to-lead',
                target.workerHerdrId,
                target.workerName ? `from ${target.workerHerdrId} · ${target.workerName}` : `from ${target.workerHerdrId}`
              );
            }
            const rawActs = activities && activities.length > 0 ? activities : target.activities;
            const finalizedActs = rawActs?.map((a) =>
              a.status === 'running' ? { ...a, status: runStatus } : a
            );
            const next = [...list];
            next[idx] = {
              ...target,
              status: runStatus,
              finishedAt,
              durationMs: durationMs ?? target.durationMs ?? Math.max(0, finishedAt - (target.startedAt || finishedAt)),
              activities: finalizedActs,
              text: output && output.length > 0 ? output : target.text,
            };
            return { ...prev, [key]: next };
          });
        }
      } else if (event === 'agent:transcript:sync') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        const blocks = Array.isArray(p.blocks) ? (p.blocks as TranscriptBlock[]) : null;
        if (sid && hid && blocks && blocks.length > 0) {
          const key = `${sid}:${hid}`;
          setTranscriptsByKey((prev) => {
            const merged = mergeRichLeadTranscript(prev[key] || [], blocks);
            return merged === prev[key] ? prev : { ...prev, [key]: merged };
          });
        }
      } else if (event === 'agent:prompt:blocked') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        if (sid && hid && Array.isArray(p.options)) {
          const prompt = p as unknown as ActiveBlockedPrompt;
          setBlockedPromptsByKey((prev) => ({ ...prev, [`${sid}:${hid}`]: prompt }));
        }
      } else if (event === 'agent:prompt:cleared') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        if (sid && hid) {
          const hubKind =
            p.resolutionKind === 'approved' ||
            p.resolutionKind === 'approved_once' ||
            p.resolutionKind === 'rejected' ||
            p.resolutionKind === 'resolved'
              ? p.resolutionKind
              : 'resolved';
          const hubLabel = typeof p.optionLabel === 'string' ? p.optionLabel : undefined;
          recordBlockedResolution(sid, hid, hubKind, hubLabel, 5000);
          dropBlockedPrompts([`${sid}:${hid}`]);
        }
      } else if (event === 'hc:message') {
        const sid = String(p.sessionId || '');
        const agentHerdrId = String(p.agentHerdrId || p.fromHerdrId || p.toHerdrId || '');
        const label = String(p.label || '');
        const direction = p.direction === 'to-lead' ? 'to-lead' : 'to-agent';
        if (sid && sid === activeSessionIdRef.current && agentHerdrId && label) {
          triggerHcFlight(direction, agentHerdrId, label, direction === 'to-agent' ? 80 : 0);
        }
      } else if (event === 'vault:wiki-jobs') {
        publishWikiJobsChanged();
      } else if (event === 'vault:folders') {
        publishNoteEvent({ type: 'resync' });
      } else if (event === 'vault:updated' || event === 'vault:deleted') {
        const id = String(p.id || '');
        if (id) {
          const version = typeof p.version === 'number' ? p.version : undefined;
          publishNoteEvent({ type: event === 'vault:updated' ? 'updated' : 'deleted', id, version });
          scheduleVaultReload();
          if (event === 'vault:updated') void announceNewProposal(id, Boolean(p.archived || p.restored));
        }
      } else if (event === 'agent:steered') {
        const sid = String(p.sessionId || '');
        const hid = String(p.herdrId || '');
        if (sid && sid === activeSessionIdRef.current && hid) {
          const targetAgent = agents.find((a) => a.herdr_id === hid);
          if (targetAgent && targetAgent.role !== 'orchestrator') {
            triggerHcFlight('to-agent', hid, `send → ${hid} · ${targetAgent.name}`);
          }
        }
      } else if (event === 'agent:updated') {
        const sid = String(p.sessionId || '');
        const node = p.node as AgentNode | undefined;
        if (sid && node) {
          syncBlockedAgentNode(sid, node);
          if (node.status !== 'blocked') dropBlockedPrompts([`${sid}:${node.herdr_id}`]);
        }
        if (sid && sid === activeSessionIdRef.current && node && node.role !== 'orchestrator-parked') {
          setAgents((prev) => {
            const exists = prev.some((a) => a.id === node.id);
            return exists ? prev.map(a => a.id === node.id
              ? {
                  ...node,
                  hc_state: node.hc_state ?? a.hc_state,
                  mcpBuiltins: node.mcpBuiltins ?? a.mcpBuiltins,
                  mcpGrants: node.mcpGrants ?? a.mcpGrants,
                  mcpWarnings: node.mcpWarnings ?? a.mcpWarnings,
                }
              : a) : [...prev, node];
          });
        }
      } else if (event === 'agent:spawned') {
        const sid = String(p.sessionId || '');
        const node = p.node as AgentNode | undefined;
        const edge = p.edge as AgentEdge | undefined;
        if (sid && node) {
          syncBlockedAgentNode(sid, node);
        }
        if (sid && sid === activeSessionIdRef.current) {
          if (node && node.role !== 'orchestrator-parked') {
            setAgents((prev) => (prev.some((a) => a.id === node.id) ? prev : [...prev, node]));
            if (node.role !== 'orchestrator') {
              triggerHcFlight('to-agent', node.herdr_id, `to ${node.herdr_id} · ${node.name}`, 100);
            }
          }
          if (edge) {
            setEdges((prev) => (prev.some((e) => e.id === edge.id) ? prev : [...prev, edge]));
          }
          void loadSessionMcps(sid);
        }
      } else if (event === 'session:agents:refresh') {
        const sid = String(p.sessionId || '');
        if (sid && sid === activeSessionIdRef.current) {
          void loadSessionAgents(sid, false);
          void loadSessionMcps(sid);
        }
      } else if (event === 'session:mcps') {
        const sid = String(p.sessionId || '');
        if (sid && sid === activeSessionIdRef.current) {
          void loadSessionMcps(sid);
        }
      } else if (event === 'session:created') {
        const created = p as unknown as SessionRecord;
        if (created?.id) {
          setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [created, ...prev]));
        }
      } else if (event === 'session:updated') {
        const updated = p as unknown as SessionRecord;
        if (updated?.id) {
          setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        }
      } else if (event === 'session:deleted') {
        const deletedId = String(p.id || '');
        if (deletedId) {
          dropSessionTranscripts(deletedId);
          setBlockedAgentsByKey((prev) => {
            const prefix = `${deletedId}:`;
            let changed = false;
            const next: Record<string, AgentNode> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (k.startsWith(prefix)) changed = true;
              else next[k] = v;
            }
            return changed ? next : prev;
          });
          setSessions((prev) => {
            const next = prev.filter((s) => s.id !== deletedId);
            if (deletedId === activeSessionIdRef.current) {
              activeSessionIdRef.current = '';
              setActiveSessionId('');
              setAgents([]);
              setEdges([]);
              setSelectedNodeId('');
              setActiveHerdrId('');
              setSessionMcpState({ selected: [], pending: [] });
              cancelSkillConfirmation();
              localStorage.removeItem('niu:activeSessionId');
              setDiffSnapshot(null);
            }
            return next;
          });
        }
      } else if (event === 'research:topic:updated') {
        const topicId = String(p.topicId || p.id || '');
        void loadResearchTopics();
        if (p.action === 'deleted' && topicId && topicId === selectedResearchTopicIdRef.current) {
          selectedResearchTopicIdRef.current = null;
          setSelectedResearchTopicId(null);
        } else if (p.action !== 'deleted' && topicId && topicId === selectedResearchTopicIdRef.current) {
          setResearchTopicRefreshSeq((n) => n + 1);
        }
      } else if (event === 'research:run:start') {
        const topicId = String(p.topicId || '');
        const runId = typeof p.runId === 'string' ? p.runId : '';
        if (topicId) {
          setResearchRefreshingIds((prev) => ({ ...prev, [topicId]: runId }));
        }
      } else if (event === 'research:run:done') {
        const topicId = String(p.topicId || '');
        if (topicId) {
          setResearchRefreshingIds((prev) => {
            if (!(topicId in prev)) return prev;
            if (p.runId && prev[topicId] && prev[topicId] !== p.runId) return prev;
            const next = { ...prev };
            delete next[topicId];
            return next;
          });
          void loadResearchTopics();
          if (topicId === selectedResearchTopicIdRef.current) {
            setResearchTopicRefreshSeq((n) => n + 1);
          }
        }
      } else if (event === 'automation:updated') {
        setAutomationRefreshSeq((n) => n + 1);
        void loadAutomations();
      } else if (event === 'automation:run:start') {
        const autoId = String(p.automationId || '');
        if (autoId) {
          setRunningAutomationIds((prev) => ({ ...prev, [autoId]: true }));
        }
        setAutomationRefreshSeq((n) => n + 1);
      } else if (event === 'automation:step:updated') {
        const runId = String(p.runId || '');
        const stepId = String(p.stepId || '');
        if (runId && stepId) {
          setAutomationLiveSteps((prev) => ({
            ...prev,
            [runId]: {
              ...(prev[runId] || {}),
              [stepId]: {
                status: String(p.status || 'running'),
                tokensIn: typeof p.tokensIn === 'number' ? p.tokensIn : undefined,
                tokensOut: typeof p.tokensOut === 'number' ? p.tokensOut : undefined,
                durationMs: typeof p.durationMs === 'number' ? p.durationMs : undefined,
                error: typeof p.error === 'string' ? p.error : undefined,
              },
            },
          }));
        }
        setAutomationRefreshSeq((n) => n + 1);
      } else if (event === 'automation:limit:reached') {
        const preset = typeof p.preset === 'string' ? p.preset : 'custom';
        flashPill(`Automation stopped at ${preset} token limit`);
        setAutomationRefreshSeq((n) => n + 1);
      } else if (event === 'automation:run:done') {
        const autoId = String(p.automationId || '');
        if (autoId) {
          setRunningAutomationIds((prev) => {
            if (!prev[autoId]) return prev;
            const next = { ...prev };
            delete next[autoId];
            return next;
          });
        }
        if (p.status === 'failed') {
          notifyError(`Automation run failed: ${typeof p.error === 'string' ? p.error : 'see Runs & Logs'}`);
        }
        setAutomationRefreshSeq((n) => n + 1);
        void loadAutomations();
      }
    },
    () => {
      // Events were missed while disconnected: refetch sessions and the active session's agents.
      // A run whose "done" was missed (or whose hub restarted) would stay active for good; the hub's
      // attention snapshot marks the ones still working.
      setActiveRunsByKey({});
      // "prompt cleared" is sent once and may have been missed; open dialogs are fetched again below.
      setBlockedPromptsByKey({});
      setResearchRefreshingIds({});
      setRunningAutomationIds({});
      void refreshInstalledPlugins();
      void loadResearchTopics();
      void loadAutomations();
      setFilesDirtySeq((n) => n + 1);
      emitPtyChanged();
      publishNoteEvent({ type: 'resync' });
      publishWikiJobsChanged();
      scheduleVaultReload();
      void hubFetch<{ sessions: SessionRecord[] }>('/api/sessions')
        .then((r) => setSessions(r.sessions))
        .catch(() => undefined);
      if (activeSessionIdRef.current) {
        void loadSessionAgents(activeSessionIdRef.current, false);
        void loadSessionMcps(activeSessionIdRef.current);
      }
      void loadAttentionAgents();
    }
  );

  useEffect(() => {
    if (!sessionMenu && !spaceMenu && !mcpMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (sessionMenu && !target?.closest('[data-session-tab-menu]')) {
        setSessionMenu(null);
      }
      if (spaceMenu && !target?.closest('[data-space-context-menu]')) {
        setSpaceMenu(null);
      }
      if (mcpMenuOpen && !target?.closest('[data-mcp-quick-menu]')) {
        setMcpMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [sessionMenu, spaceMenu, mcpMenuOpen]);

  const activeSessions = useMemo(() => sessions.filter((s) => s.status !== 'archived'), [sessions]);
  const archivedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'archived').sort(byNewestSession),
    [sessions]
  );
  const tabSessions = useMemo(() => {
    const active = sessions.filter((s) => s.status !== 'archived');
    const selectedArchived = sessions.find((s) => s.id === activeSessionId && s.status === 'archived');
    return (selectedArchived ? [...active, selectedArchived] : active).sort(byNewestSession);
  }, [sessions, activeSessionId]);
  const needsYouItems = useMemo(() => {
    const items: Array<{
      id: string;
      sessionId: string;
      herdrId: string;
      label: string;
      detail: string;
      provider?: string;
      model?: string;
      role?: string;
    }> = [];
    const seen = new Set<string>();
    const allBlocked = [...agents.filter((a) => a.status === 'blocked'), ...Object.values(blockedAgentsByKey)];
    for (const a of allBlocked) {
      if (a.status === 'blocked' && a.role !== 'orchestrator-parked') {
        const k = `${a.session_id}:${a.herdr_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        items.push({
          id: `blocked-${a.id}`,
          sessionId: a.session_id,
          herdrId: a.herdr_id,
          label: a.name || a.role || a.herdr_id,
          detail: a.summary || 'Waiting for your input',
          provider: a.provider,
          model: a.model,
          role: a.role,
        });
      }
    }
    for (const [key, blocks] of Object.entries(transcriptsByKey)) {
      const unresolved = blocks.find((b) => b.kind === 'approval' && !b.resolved);
      if (unresolved && !seen.has(key)) {
        const [sid, hid] = key.split(':');
        const ag = agents.find((a) => a.session_id === sid && a.herdr_id === hid) || blockedAgentsByKey[key];
        seen.add(key);
        items.push({
          id: `approval-${unresolved.id}`,
          sessionId: sid,
          herdrId: hid,
          label: ag?.name || hid || 'Agent',
          detail: unresolved.text || 'Approval required',
          provider: ag?.provider,
          model: ag?.model,
          role: ag?.role,
        });
      }
    }
    return items;
  }, [agents, blockedAgentsByKey, transcriptsByKey]);
  const selectedSession = sessions.find((s) => s.id === activeSessionId);
  const activeSession = selectedSession || activeSessions[0];
  // Going back to the main window (ADE, Chat, Diff…) returns to the active session's workspace.
  useEffect(() => {
    if (activeNav !== 'pty') setWorkspaceProjectId('');
  }, [activeNav, activeView]);
  const workspaceProject = workspaceProjectId ? projects.find((p) => p.id === workspaceProjectId) : undefined;
  const directorySession = !workspaceProject && activeSession?.workspace_mode === 'directory';
  const sessionLocation = projectForSession(activeSession, projects, machines);
  const remoteDirectory = directorySession && activeSession?.machine_target !== 'local';
  const activeProject = workspaceProject || (directorySession ? undefined : sessionLocation);
  const activeLocationLabel = activeSession?.worktree_branch ||
    (directorySession && activeSession ? directoryLabel(activeSession, machines) : activeProject?.name);
  // With a workspace selected and no session, the right sidebar browses the workspace itself.
  const panelSessionId = workspaceProject ? `project:${workspaceProject.id}` : activeSessionId;
  const activeDomain = directorySession
    ? activeSession?.project_domain ?? 'WORK'
    : activeProject?.domain ?? activeSession?.project_domain ?? 'PERSONAL';
  // Off-page, load names once when the palette opens.
  const pty = usePtySessions({
    enabled: activeNav === 'pty' || (paletteOpen && paletteMode === 'commands'),
    live: activeNav === 'pty',
    onNotify: notify,
  });
  const ptyCommandsRef = useRef<PtyCommandHandle | null>(null);
  const ptyCommandSeq = useRef(0);
  const [pendingPtyCommand, setPendingPtyCommand] = useState<{
    action: PtyCommandAction;
    seq: number;
  } | null>(null);
  useEffect(() => {
    if (activeNav !== 'pty') setPendingPtyCommand(null);
  }, [activeNav]);
  activeDomainRef.current = activeDomain;
  const skillsForActiveDomain = useMemo(() => {
    const allowed = (id: unknown) => {
      if (typeof id !== 'string') return false;
      if (directorySession && id === 'obsidian-vault-mcp') return false;
      const builtin = mcpBuiltins.find(b => b.id === id);
      if (builtin) return builtin.domains.includes(activeDomain);
      const connection = mcpServers.find(m => m.id === id) ?? mcpServers.find(m => m.name === id);
      return connection?.enabled && (activeDomain !== 'WORK' || connection.workAllowed);
    };
    return skills.filter(sk => sk.enabled && parseJsonArray<DomainName>(sk.domains_json).includes(activeDomain)
      && (activeDomain !== 'WORK' || sk.verified)
      && parseJsonArray<unknown>(sk.required_mcps_json, [null]).every(allowed));
  }, [skills, activeDomain, mcpServers, mcpBuiltins, directorySession]);
  const sessionPluginCards = usePluginCards({ sessionId: activeSessionId, domain: activeDomain });
  const sessionProject = selectedSession && selectedSession.workspace_mode !== 'directory' ? sessionLocation : undefined;
  const activityProject = sessionProject?.domain === activeDomain ? sessionProject : undefined;
  const notesSessionId = !workspaceProject && sessionProject?.domain === activeDomain ? selectedSession?.id || '' : '';
  const sessionWikiJobs = useWikiJobs(activeDomain, activityProject?.id, notesSessionId || undefined);
  const wikiUpdateActive = useWikiUpdateActive(sessionWikiJobs.jobs);
  const [wikiLog, setWikiLog] = useState<WikiLogTarget | null>(null);
  const [instructionsTarget, setInstructionsTarget] = useState<ProjectInstructionsTarget | null>(null);
  const prevDomainForInstructionsRef = useRef(activeDomain);
  useEffect(() => {
    if (prevDomainForInstructionsRef.current !== activeDomain) {
      const prev = prevDomainForInstructionsRef.current;
      prevDomainForInstructionsRef.current = activeDomain;
      setInstructionsTarget((cur) => (cur && cur.domain === prev ? null : cur));
    }
  }, [activeDomain]);
  const openProjectInstructions = (project?: ProjectConfig | null) => {
    const target = project ?? activeProject;
    if (!target) return;
    const existingForTarget = activeSessions.find((x) => x.project_id === target.id);
    if (target.domain !== activeDomain) {
      if (existingForTarget) selectSession(existingForTarget.id, { source: 'user' });
      else setWorkspaceProjectId(target.id);
    }
    const projectSessionId =
      !workspaceProject && activeSession?.project_id === target.id && target.domain === activeDomain
        ? activeSession.id
        : existingForTarget?.id;
    const domainSessionId =
      projectSessionId ??
      (target.domain === activeDomain && notesSessionId ? notesSessionId : undefined) ??
      activeSessions.find((x) => projects.find((p) => p.id === x.project_id)?.domain === target.domain)?.id;
    setInstructionsTarget({
      projectId: target.id,
      projectName: target.name,
      domain: target.domain,
      sessionId: projectSessionId,
      readSessionId: domainSessionId,
    });
  };
  const backgroundActivities: BackgroundActivity[] = [
    {
      id: 'wiki-update',
      label: 'Wiki updating',
      active: !directorySession && wikiUpdateActive,
      detail: activityProject ? `Wiki updating for ${activityProject.name}` : undefined,
      onOpen: activityProject ? () => setWikiLog({
        domain: activeDomain, projectId: activityProject.id, projectName: activityProject.name,
        sessionId: notesSessionId || undefined,
      }) : undefined,
    },
  ];
  const currentAgent = agents.find((a) => a.herdr_id === activeHerdrId) || agents[0];
  const leadAgent = agents.find(isLeadNode) || agents[0];
  const transcriptKey = `${activeSessionId}:${currentAgent?.herdr_id || 't1'}`;
  const sessionRunningCount = Object.keys(activeRunsByKey).filter((k) => k.startsWith(`${activeSessionId}:`)).length;
  const isSessionRunning = sessionRunningCount > 0 || agents.some((a) => a.status === 'working');
  const pendingProposalsCount = vaultNotes.filter((n) => isPendingReview(!!n.is_proposal, n.status)).length;

  const chatDiffStats = useMemo(() => {
    if (!diffText.trim()) return null;
    const files = parseUnifiedDiffFiles(diffText);
    if (files.length === 0) return null;
    return {
      files: files.length,
      additions: files.reduce((sum, f) => sum + f.additions, 0),
      removals: files.reduce((sum, f) => sum + f.removals, 0),
    };
  }, [diffText]);

  const refreshVcsBadges = useCallback(async () => {
    try {
      const res = await hubFetch<{
        summary: Record<
          string,
          {
            actionNeeded: boolean;
            priority: 'high' | 'normal';
            reason: string;
            stagedCount: number;
            unstagedCount: number;
            unpushedCount: number;
            pushProposalsCount: number;
          }
        >;
      }>('/api/sessions/vcs/summary');
      setVcsBadgesBySession(res.summary || {});
    } catch {
      // ignore transient VCS badge polling errors
    }
  }, []);

  useEffect(() => {
    if (sessions.length === 0) return;
    void refreshVcsBadges();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshVcsBadges();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [sessions.length, refreshVcsBadges]);

  // The drawer and full view share diffText, so only the newest request may update it.
  const [repository, setRepository] = useState<{ sessionId: string; root?: string; error?: string }>();
  const [gitRetry, setGitRetry] = useState(0);
  const gitDirectory = activeNav === 'workspace' && activeView === 'git' && directorySession ? activeSessionId : '';
  useEffect(() => {
    setRepository(undefined);
    if (!gitDirectory) return;
    let current = true;
    fileStatus(gitDirectory).then(status => {
      if (current) setRepository({ sessionId: gitDirectory, root: status.repoRoot,
        error: status.isRepo ? undefined : 'Not a Git repository.' });
    }).catch(err => {
      if (current) setRepository({ sessionId: gitDirectory, error: errorMessage(err) });
    });
    return () => { current = false; };
  }, [gitDirectory, gitRetry]);
  const gitRepository = repository?.sessionId === gitDirectory ? repository : undefined;

  const loadDiff = useCallback(async (sid: string, full: boolean) => {
    if (sid !== activeSessionIdRef.current) return;
    diffRequestRef.current?.abort();
    const request = new AbortController();
    diffRequestRef.current = request;
    const current = () => !request.signal.aborted && sid === activeSessionIdRef.current;
    setFullDiffLoading(full && !!sid);
    setChatDiffLoading(!full && !!sid);
    setFullDiffError(null);
    setDiffStaleHint(false);
    if (!sid) {
      setDiffSnapshot(null);
      return;
    }
    try {
      if (directorySession) {
        const status = await fileStatus(sid);
        if (!current()) return;
        if (!status.isRepo) throw new Error('Not a Git repository.');
      }
      const res = await hubFetch<{ diff: string }>(`/api/sessions/${encodeURIComponent(sid)}/diff`, { signal: request.signal });
      if (current()) setDiffSnapshot({ sessionId: sid, text: res.diff || '' });
    } catch (err) {
      if (current()) {
        if (directorySession) setDiffSnapshot(null);
        setFullDiffError(errorMessage(err));
      }
    } finally {
      if (current()) {
        setFullDiffLoading(false);
        setChatDiffLoading(false);
      }
    }
  }, [directorySession]);

  const hasPageNotes = ['pty', 'tmux', 'skills', 'automation', 'providers', 'routing', 'plugins'].includes(activeNav);
  const inChatDiffDrawer = activeNav === 'workspace' && activeView === 'chat' && chatDiffOpen;
  useEffect(() => {
    if (inDiffView || inChatDiffDrawer) void loadDiff(activeSessionId, inDiffView);
    return () => diffRequestRef.current?.abort();
  }, [inDiffView, inChatDiffDrawer, activeSessionId, loadDiff]);

  // Tab icon: a colored dot for the most urgent state, so it reads from another tab.
  const anyRunning = isSessionRunning || Object.keys(activeRunsByKey).length > 0;
  // Turns typed straight into a terminal emit no run:done, so also note working -> idle within a session.
  const [sawFinish, setSawFinish] = useState(false);
  const prevRunRef = useRef({ sessionId: activeSessionId, running: false });
  useEffect(() => {
    const prev = prevRunRef.current;
    if (prev.running && !anyRunning && prev.sessionId === activeSessionId) setSawFinish(true);
    prevRunRef.current = { sessionId: activeSessionId, running: anyRunning };
  }, [anyRunning, activeSessionId]);
  const tabStatus: TabStatus =
    needsYouItems.length > 0 || titleAlert
      ? 'attention'
      : bootState === 'error' || agents.some(isUnackedError)
        ? 'error'
        : anyRunning
          ? 'working'
          : sawFinish || Object.keys(recentDoneBySession).length > 0
            ? 'done'
            : 'idle';
  useEffect(() => setTabStatus(tabStatus), [tabStatus]);
  useEffect(() => {
    document.title = `${titleAlert ? `${titleAlert} — ` : ''}Niu-Heimar`;
  }, [titleAlert]);

  const appendBlock = (key: string, ...blocks: TranscriptBlock[]) => {
    setTranscriptsByKey((prev) => ({ ...prev, [key]: [...(prev[key] || []), ...blocks].slice(-MAX_TRANSCRIPT_BLOCKS) }));
  };

  const handleRecheckProviders = async () => {
    setProvidersChecking(true);
    try {
      const res = await hubFetch<{ providers: ProviderEntry[] }>('/api/providers/check', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setProviders(res.providers);
    } catch (err) {
      notifyError(`Provider check failed: ${errorMessage(err)}`);
    } finally {
      setProvidersChecking(false);
    }
  };

  const handleToggleProviderEnabled = async (id: string, enabled: boolean) => {
    const prev = providers;
    setProviders((list) => list.map((p) => (p.id === id ? { ...p, enabled } : p)));
    try {
      const res = await hubFetch<{ providers: ProviderEntry[] }>(
        `/api/providers/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify({ enabled }) }
      );
      setProviders(res.providers);
      flashPill(`${enabled ? 'Enabled' : 'Disabled'} provider ${id}`);
    } catch (err) {
      setProviders(prev);
      notifyError(`Failed to update provider ${id}: ${errorMessage(err)}`);
    }
  };

  const handleUpdateProvider = async (id: string, patch: Partial<ProviderConfig>) => {
    try {
      const res = await hubFetch<{ providers: ProviderEntry[] }>(
        `/api/providers/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(patch) }
      );
      setProviders(res.providers);
      flashPill(`Saved ${id} settings`);
    } catch (err) {
      notifyError(`Failed to save ${id}: ${errorMessage(err)}`);
    }
  };

  const handleRegisterProvider = async (input: NewProviderInput) => {
    const res = await hubFetch<{ provider: ProviderEntry; providers: ProviderEntry[] }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setProviders(res.providers);
    flashPill(`Registered provider ${res.provider.name}`);
  };

  const handleDeleteProvider = async (id: string) => {
    try {
      const res = await hubFetch<{ providers: ProviderEntry[] }>(
        `/api/providers/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      setProviders(res.providers);
      flashPill(`Deleted custom provider ${id}`);
    } catch (err) {
      notifyError(`Delete provider failed: ${errorMessage(err)}`);
    }
  };

  const handleFetchProviderModels = async (id: string) => {
    setProviderFetchingById((prev) => ({ ...prev, [id]: true }));
    setProviderFetchErrorById((prev) => ({ ...prev, [id]: null }));
    try {
      const res = await hubFetch<{
        models: Array<{ value: string; label: string }>;
        source: 'live' | 'preset';
        error?: string;
        providers: ProviderEntry[];
      }>(`/api/providers/${encodeURIComponent(id)}/models/fetch`, { method: 'POST', body: JSON.stringify({}) });
      setProviders(res.providers);
      if (res.error) {
        setProviderFetchErrorById((prev) => ({ ...prev, [id]: res.error || null }));
      } else {
        flashPill(`Fetched ${res.models.length} model${res.models.length === 1 ? '' : 's'} for ${id} (${res.source})`);
      }
    } catch (err) {
      const msg = errorMessage(err);
      setProviderFetchErrorById((prev) => ({ ...prev, [id]: msg }));
      notifyError(`Fetch models failed for ${id}: ${msg}`);
    } finally {
      setProviderFetchingById((prev) => ({ ...prev, [id]: false }));
    }
  };

  const handleFetchAllProviderModels = async () => {
    setProvidersFetchingAll(true);
    try {
      const res = await hubFetch<{
        results: Record<string, { ok: boolean; count: number; source: 'live' | 'preset'; error?: string }>;
        providers: ProviderEntry[];
      }>('/api/providers/models/fetch', { method: 'POST', body: JSON.stringify({}) });
      setProviders(res.providers);
      const nextErrs: Record<string, string | null> = {};
      for (const [pid, r] of Object.entries(res.results || {})) {
        nextErrs[pid] = r.error || null;
      }
      setProviderFetchErrorById((prev) => ({ ...prev, ...nextErrs }));
      const total = Object.values(res.results || {}).reduce((acc, r) => acc + r.count, 0);
      flashPill(`Fetched ${total} models across enabled providers`);
    } catch (err) {
      notifyError(`Fetch all models failed: ${errorMessage(err)}`);
    } finally {
      setProvidersFetchingAll(false);
    }
  };

  const handleInstallProviderDep = async (depId: string) => {
    setProviderInstallingById((prev) => ({ ...prev, [depId]: true }));
    try {
      const res = await hubFetch<{ ok: boolean; output: string }>('/api/deps/install', {
        method: 'POST',
        body: JSON.stringify({ id: depId }),
      });
      if (res.ok) {
        flashPill(`Installed ${depId}`);
      } else {
        notifyError(`Install ${depId} failed: ${res.output.slice(0, 140)}`);
      }
      await handleRecheckProviders();
    } catch (err) {
      notifyError(`Install ${depId} failed: ${errorMessage(err)}`);
    } finally {
      setProviderInstallingById((prev) => ({ ...prev, [depId]: false }));
    }
  };

  const handleCompleteOnboarding = async (payload: {
    defaultOrchestrator: RouteTarget;
    defaultOrchestratorFallback?: RouteTarget;
    worktreeByDefault: boolean;
  }) => {
    try {
      const res = await hubFetch<{
        ok: boolean;
        routing: RoutingConfig;
        worktreeByDefault: boolean;
      }>('/api/providers/onboarding/complete', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setRouting(res.routing);
      setWorktreeByDefault(res.worktreeByDefault);
      setOnboardingOpen(false);
      flashPill(`Setup complete · Main Lead: ${res.routing.defaultOrchestrator.provider}/${res.routing.defaultOrchestrator.model}`);
    } catch (err) {
      notifyError(`Failed to save onboarding setup: ${errorMessage(err)}`);
    }
  };

  const handleSkipOnboarding = async () => {
    try {
      await hubFetch('/api/providers/onboarding/complete', {
        method: 'POST',
        body: JSON.stringify({ skipped: true }),
      });
    } catch {
      // still allow closing so user is never trapped
    }
    setOnboardingOpen(false);
  };

  const providerActions = {
    checkingAll: providersChecking,
    fetchingAll: providersFetchingAll,
    fetchingById: providerFetchingById,
    fetchErrorById: providerFetchErrorById,
    installingById: providerInstallingById,
    onToggleEnabled: handleToggleProviderEnabled,
    onUpdateProvider: handleUpdateProvider,
    onRegisterProvider: handleRegisterProvider,
    onDeleteProvider: handleDeleteProvider,
    onRecheckAll: handleRecheckProviders,
    onFetchModels: handleFetchProviderModels,
    onFetchAllModels: handleFetchAllProviderModels,
    onInstallDep: handleInstallProviderDep,
  };

  const getSessionBrief = (s: SessionRecord): string => {
    // Only text typed at creation (locked); older auto-generated summaries are ignored.
    return s.description_locked ? (s.description || '').trim() : '';
  };

  const handleSaveSessionSummary = async () => {
    if (!editSummaryTarget || summaryBusy) return;
    setSummaryBusy(true);
    try {
      const res = await hubFetch<{ session: SessionRecord }>(
        `/api/sessions/${encodeURIComponent(editSummaryTarget.id)}/summary`,
        {
          method: 'PATCH',
          body: JSON.stringify({ description: editSummaryDraft.trim() }),
        }
      );
      setSessions((prev) => prev.map((x) => (x.id === res.session.id ? res.session : x)));
      setEditSummaryTarget(null);
      flashPill(editSummaryDraft.trim() ? 'Saved session summary' : 'Cleared summary');
    } catch (err) {
      notifyError(`Save summary failed: ${errorMessage(err)}`);
    } finally {
      setSummaryBusy(false);
    }
  };

  const openSessionContextMenu = (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setSpaceMenu(null);
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const vw = window.innerWidth / zoom;
    const vh = window.innerHeight / zoom;
    const menuWidth = 192;
    const menuHeight = 170;
    const left = Math.max(8, Math.min(e.clientX / zoom, vw - menuWidth - 8));
    const top = Math.max(8, Math.min(e.clientY / zoom, vh - menuHeight - 8));
    setSessionMenu({ sessionId, top, left });
  };

  const openSessionDetails = (sessionId: string) => {
    setSessionDetails({ sessionId, mcp: null, error: null });
    hubFetch<SessionMcpState>(`/api/sessions/${encodeURIComponent(sessionId)}/mcps`)
      .then((mcp) => setSessionDetails((cur) => (cur?.sessionId === sessionId ? { ...cur, mcp } : cur)))
      .catch((err: unknown) =>
        setSessionDetails((cur) => (cur?.sessionId === sessionId ? { ...cur, error: errorMessage(err) } : cur))
      );
  };

  useEffect(() => {
    if (!sessionDetails) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSessionDetails(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessionDetails]);

  const openSpaceContextMenu = (e: React.MouseEvent, projectId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setSessionMenu(null);
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const vw = window.innerWidth / zoom;
    const vh = window.innerHeight / zoom;
    const menuWidth = 192;
    const menuHeight = 96;
    const left = Math.max(8, Math.min(e.clientX / zoom, vw - menuWidth - 8));
    const top = Math.max(8, Math.min(e.clientY / zoom, vh - menuHeight - 8));
    setSpaceMenu({ projectId, top, left });
  };

  const openNewSessionModal = (projectId?: string) => {
    const targetId = projectId ?? activeProject?.id ?? '';
    setNewSessionMachineId(projectId ? projects.find(p => p.id === projectId)?.machineId : undefined);
    setNewSessionError(null);
    setNewSessionModalProjectId(targetId);
  };

  const handleCreateSession = async ({ description, lead, mcpConnections, ...location }: NewSessionPayload) => {
    if (newSessionBusy) return;
    setNewSessionBusy(true);
    setNewSessionError(null);
    let created: SessionRecord;
    try {
      created = await hubFetch<SessionRecord>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          ...location,
          description: description || undefined,
          provider: lead?.provider,
          model: lead?.model,
          ...(mcpConnections && mcpConnections.length > 0 ? { mcpConnections } : {}),
        }),
      });
    } catch (err) {
      const msg = 'directory' in location ? errorMessage(err) : formatMcpError(err, 'create');
      setNewSessionError(msg);
      notifyError(`New session failed: ${msg}`);
      setNewSessionBusy(false);
      return;
    }
    setNewSessionBusy(false);
    setNewSessionModalProjectId(null);
    setSessions((prev) =>
      prev.some((s) => s.id === created.id)
        ? prev.map((s) => (s.id === created.id ? created : s))
        : [created, ...prev]
    );
    setActiveNav('workspace');
    setActiveView('chat');
    selectSession(created.id);
    flashPill(created.workspace_mode === 'directory' ? 'No workspace · ' + directoryLabel(created, machines) : created.worktree_enabled ? `New session on ${created.worktree_branch}` : 'New session (no worktree: project dir)');
  };

  const handleArchiveSession = async (sess: SessionRecord, archived: boolean) => {
    if (sessionActionBusyId) return;
    setSessionActionBusyId(sess.id);
    try {
      const res = await hubFetch<{ session: SessionRecord }>(
        `/api/sessions/${encodeURIComponent(sess.id)}/archive`,
        {
          method: 'PATCH',
          body: JSON.stringify({ archived }),
        }
      );
      const updated = res.session;
      setSessions((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      if (archived) {
        clearSessionPluginCards(sess.id);
        clearSessionPluginWindows(sess.id);
        setActiveRunsByKey((prev) => {
          const next = { ...prev };
          for (const k of Object.keys(next)) {
            if (k.startsWith(`${sess.id}:`)) delete next[k];
          }
          return next;
        });
        if (sess.id === activeSessionIdRef.current) {
          activeSessionIdRef.current = '';
          setActiveSessionId('');
          setAgents([]);
          setEdges([]);
          setSelectedNodeId('');
          setActiveHerdrId('');
          setSessionMcpState({ selected: [], pending: [] });
          cancelSkillConfirmation();
          localStorage.removeItem('niu:activeSessionId');
        }
        flashPill(`Archived "${sess.title}"`);
      } else {
        // Viewing the archived session leaves it selected, and selectSession would skip the reload.
        if (updated.id === activeSessionIdRef.current) void loadSessionAgents(updated.id);
        else selectSession(updated.id, { source: 'user' });
        flashPill(`Restored "${sess.title}"`);
      }
    } catch (err) {
      notifyError(`${archived ? 'Archive' : 'Restore'} failed: ${errorMessage(err)}`);
    } finally {
      setSessionActionBusyId(null);
    }
  };

  const openDeleteSessionModal = (sess: SessionRecord) => {
    setDeleteRemoveWorktree(false);
    setDeleteSkipSummary(false);
    setDeleteSummaryError('');
    setDeleteSessionTarget(sess);
  };

  const handleConfirmDeleteSession = async () => {
    if (!deleteSessionTarget || deleteBusy) return;
    const target = deleteSessionTarget;
    setDeleteBusy(true);
    setDeleteSummaryError('');
    try {
      const res = await hubFetch<{ ok: boolean; id: string; worktreeRemoved?: boolean; worktreeError?: string }>(
        `/api/sessions/${encodeURIComponent(target.id)}`,
        {
          method: 'DELETE',
          body: JSON.stringify(target.workspace_mode === 'directory' ? {} : {
            removeWorktree: deleteRemoveWorktree, skipWikiSummary: deleteSkipSummary,
          }),
        }
      );
      const remaining = sessions.filter((x) => x.id !== target.id);
      clearSessionPluginCards(target.id);
      clearSessionPluginWindows(target.id);
      setSessions(remaining);
      dropSessionTranscripts(target.id);
      setActiveRunsByKey((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(next)) {
          if (k.startsWith(`${target.id}:`)) delete next[k];
        }
        return next;
      });
      if (target.id === activeSessionIdRef.current) {
        activeSessionIdRef.current = '';
        setActiveSessionId('');
        setAgents([]);
        setEdges([]);
        setSelectedNodeId('');
        setActiveHerdrId('');
        localStorage.removeItem('niu:activeSessionId');
        setDiffSnapshot(null);
      }
      setDeleteSessionTarget(null);
      if (deleteRemoveWorktree && res.worktreeError) {
        notifyError(`Session deleted, but worktree cleanup failed: ${res.worktreeError}`);
      } else if (res.worktreeRemoved) {
        flashPill(`Deleted "${target.title}" and removed worktree`);
      } else {
        flashPill(`Deleted "${target.title}"`);
      }
    } catch (err) {
      if (err instanceof HubHttpError && err.code === 'WIKI_SNAPSHOT_FAILED') setDeleteSummaryError(err.message);
      else notifyError(`Delete session failed: ${errorMessage(err)}`);
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSpawnSubagent = async (role: string, task: string) => {
    if (!activeSessionId || spawnBusy) return;
    setSpawnBusy(true);
    setSpawnError(null);
    let res: { node: AgentNode; simulated: boolean };
    try {
      res = await hubFetch<{ node: AgentNode; simulated: boolean }>(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/spawn`,
        { method: 'POST', body: JSON.stringify({ role, task: task || `Execute ${role} task` }) }
      );
    } catch (err) {
      // Keep the modal open with the task text so the user can retry.
      setSpawnError(errorMessage(err));
      return;
    } finally {
      setSpawnBusy(false);
    }
    await loadSessionAgents(activeSessionId, false);
    appendBlock(transcriptKey, {
      id: `sp-${Date.now()}`,
      kind: 'hc-report',
      from: `${res.node.herdr_id} ${res.node.role} (${res.node.provider}/${res.node.model})`,
      workerName: res.node.name || res.node.role,
      workerProvider: res.node.provider,
      workerHerdrId: res.node.herdr_id,
      createdAt: Date.now(),
      text: res.node.summary,
    });
    setRightOpen(true);
    setSpawnModalOpen(false);
    setSpawnTask('');
    flashPill(`Spawned ${res.node.herdr_id} (${res.node.provider}/${res.node.model})`);
  };

  const handleSwitchOrchestrator = async (provider: ProviderId, model: string) => {
    if (!activeSessionId) return;
    if (remoteDirectory && provider === 'codex') {
      notifyError('Codex is unavailable for SSH directory sessions.');
      return;
    }
    let res: { node: AgentNode; reused?: boolean; handoffSent?: boolean };
    try {
      res = await hubFetch<{ node: AgentNode; reused?: boolean; handoffSent?: boolean }>(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/orchestrator`,
        {
          method: 'PATCH',
          body: JSON.stringify({ provider, model, bypassPermissions: autoApprove, permissionMode }),
        }
      );
    } catch (err) {
      notifyError(`Switch lead failed: ${errorMessage(err)}`);
      return;
    }
    await loadSessionAgents(activeSessionId, false);
    if (res.node?.herdr_id) {
      setActiveHerdrId(res.node.herdr_id);
      setSelectedNodeId(res.node.herdr_id);
    }
    if (res.reused) {
      flashPill(`Re-attached live Lead -> ${provider}/${model}`);
    } else if (res.handoffSent) {
      flashPill(`Main Lead -> ${provider}/${model} (with context handoff)`);
    } else {
      flashPill(`Main Lead -> ${provider}/${model}`);
    }
  };

  const handlePermissionModeChange = async (next: 'ask' | 'accept-edits' | 'plan' | 'auto') => {
    if (next === permissionMode) return;
    setPermissionMode(next);
    try {
      localStorage.setItem('niu:permissionMode', next);
    } catch {
      // ignore storage errors
    }

    const modeLabels: Record<'ask' | 'accept-edits' | 'plan' | 'auto', string> = {
      ask: 'Ask',
      'accept-edits': 'Accept Edits',
      plan: 'Plan',
      auto: 'Auto',
    };

    if (activeSessionId && leadAgent) {
      flashPill(`Switching Lead mode -> ${modeLabels[next]}...`);
      try {
        const res = await hubFetch<{ node: AgentNode; handoffSent?: boolean }>(
          `/api/sessions/${encodeURIComponent(activeSessionId)}/orchestrator`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              provider: leadAgent.provider,
              model: leadAgent.model,
              bypassPermissions: next === 'auto',
              permissionMode: next,
              forceRestart: true,
            }),
          }
        );
        await loadSessionAgents(activeSessionId, false);
        if (res.node?.herdr_id) {
          setActiveHerdrId(res.node.herdr_id);
          setSelectedNodeId(res.node.herdr_id);
        }
        flashPill(`Lead mode -> ${modeLabels[next]}`);
        return;
      } catch (err) {
        notifyError(`Mode switch failed: ${errorMessage(err)}`);
      }
    }
    flashPill(`Mode -> ${modeLabels[next]}`);
  };

  const handleSendToTerminal = async (code: string) => {
    const cleaned = code.trim();
    if (!cleaned || !activeSessionId) return;
    try {
      setQuakeOpen(true);
      setQuakeFocusSeq((s) => s + 1);
      await hubFetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/terminal/write`, {
        method: 'POST',
        body: JSON.stringify({ text: cleaned, execute: false }),
      });
      flashPill('Pasted to Terminal — press Enter to run');
    } catch (err) {
      notifyError(`Paste to Terminal failed: ${errorMessage(err)}`);
    }
  };

  const handleRestartAgent = async (herdrId: string) => {
    if (!activeSessionId) return;
    let res: { node: AgentNode };
    try {
      res = await hubFetch<{ node: AgentNode }>(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}/restart`,
        { method: 'POST', body: JSON.stringify({ bypassPermissions: autoApprove, permissionMode }) }
      );
    } catch (err) {
      notifyError(`Restart ${herdrId} failed: ${errorMessage(err)}`);
      return;
    }
    await loadSessionAgents(activeSessionId, false);
    if (res.node?.herdr_id) {
      const nextId = res.node.herdr_id;
      setActiveHerdrId(nextId);
      setSelectedNodeId(nextId);
      setTuiStateBySession((prev) => {
        const cur = prev[activeSessionId];
        if (!cur) return prev;
        return {
          ...prev,
          [activeSessionId]: {
            openHerdrIds: cur.openHerdrIds.map((id) => (id === herdrId ? nextId : id)),
            pinnedHerdrIds: cur.pinnedHerdrIds.map((id) => (id === herdrId ? nextId : id)),
            maximizedHerdrId: cur.maximizedHerdrId === herdrId ? nextId : cur.maximizedHerdrId,
          },
        };
      });
    }
    flashPill(`Restarted ${herdrId} -> ${res.node?.herdr_id || herdrId}`);
  };

  const handleCloseAgent = async (herdrId: string) => {
    if (!activeSessionId) return;
    const agent = agents.find((a) => a.herdr_id === herdrId);
    const label = agent ? `${agent.name || agent.role} (${herdrId})` : herdrId;
    const ok = await askConfirm({
      title: `Close ${label}?`,
      detail: 'This kills its terminal and any work in progress.',
      confirmLabel: 'Close',
      danger: true,
    });
    if (!ok) return;
    try {
      await hubFetch(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}`,
        { method: 'DELETE' }
      );
    } catch (err) {
      notifyError(`Close ${herdrId} failed: ${errorMessage(err)}`);
      return;
    }
    await loadSessionAgents(activeSessionId, false);
    flashPill(`Closed ${herdrId}`);
  };

  const resolveApprovalBlock = (key: string, blockId: string, decision: 'approved' | 'denied') => {
    setTranscriptsByKey((prev) => ({
      ...prev,
      [key]: (prev[key] || []).map((b) => (b.id === blockId ? { ...b, resolved: decision } : b)),
    }));
  };

  const handleSelectBlockedOption = async (
    herdrId: string,
    keys: string[],
    optionLabel: string,
    optionKind?: 'approve' | 'deny' | 'neutral',
    text?: string
  ) => {
    if (!activeSessionId) return;
    try {
      const base = `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}`;
      const res = await hubFetch<{ stillBlocked?: boolean } | undefined>(text === undefined ? `${base}/keys` : `${base}/answer`, {
        method: 'POST',
        body: JSON.stringify(text === undefined ? { keys, optionLabel, optionKind } : { keys, text, optionLabel, optionKind }),
      });
      const resolvedKind = classifyBlockedOptionResolution(optionLabel, optionKind);
      recordBlockedResolution(activeSessionId, herdrId, resolvedKind, optionLabel);
      const answeredKey = `${activeSessionId}:${herdrId}`;
      blockedPromptAnswerSeqRef.current[answeredKey] = (blockedPromptAnswerSeqRef.current[answeredKey] ?? 0) + 1;
      setBlockedPromptsByKey((prev) => {
        if (!(answeredKey in prev)) return prev;
        const next = { ...prev };
        delete next[answeredKey];
        return next;
      });
      if (text !== undefined && res?.stillBlocked) {
        notify('Text sent, but the agent still shows its dialog. Open the PTY to check.', 'warning');
      } else {
        if (text !== undefined) {
          // The hub confirmed the agent left blocked; drop the stale marker until the SSE update lands.
          setAgents((prev) => prev.map((a) => (a.herdr_id === herdrId && a.status === 'blocked' ? { ...a, status: 'working' } : a)));
        }
        flashPill(`${herdrId}: ${optionLabel}`);
      }
    } catch (err: unknown) {
      notifyError(`Send choice to ${herdrId} failed: ${errorMessage(err)}`);
      // Typed answers keep the card (and the text field) open so the user can retry or open the PTY.
      if (text !== undefined) throw err;
    }
  };

  // Poll compact git status summary for the active session's worktree
  useEffect(() => {
    if (activeNav !== 'workspace' || !activeSessionId) return;
    let cancelled = false;
    let loading = false;
    setGitStatus(null);
    const loadGitStatus = () => {
      if (loading || document.hidden) return;
      loading = true;
      void hubFetch<{
        status: {
          staged: number;
          modified: number;
          untracked: number;
          additions: number;
          deletions: number;
          clean: boolean;
        };
      }>(`/api/sessions/${encodeURIComponent(activeSessionId)}/git-status`, { signal: AbortSignal.timeout(30_000) })
        .then((res) => {
          const next = res.status;
          if (cancelled || !next) return;
          setGitStatus((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        })
        .catch(() => {})
        .finally(() => { loading = false; });
    };
    loadGitStatus();
    const id = window.setInterval(loadGitStatus, 12_000);
    document.addEventListener('visibilitychange', loadGitStatus);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', loadGitStatus);
    };
  }, [activeNav, activeSessionId]);

  // Hydrate rich JSONL transcript (thinking, tool calls, full responses) for Code view
  useEffect(() => {
    if (!activeSessionId || !leadAgent?.herdr_id) return;
    const key = `${activeSessionId}:${leadAgent.herdr_id}`;
    void hubFetch<{ blocks: TranscriptBlock[] }>(
      `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(leadAgent.herdr_id)}/transcript`
    )
      .then((res) => {
        if (Array.isArray(res.blocks) && res.blocks.length > 0) {
          setTranscriptsByKey((prev) => {
            const merged = mergeRichLeadTranscript(prev[key] || [], res.blocks);
            return merged === prev[key] ? prev : { ...prev, [key]: merged };
          });
        }
      })
      .catch(() => {});
  }, [activeSessionId, leadAgent?.herdr_id]);

  // Drop the card of an agent that is known to have left its dialog. Keyed on statuses alone, so that a
  // card arriving just ahead of its agent's status update is not dropped on arrival.
  const agentStatusSignature = agents.map((a) => `${a.session_id}:${a.herdr_id}:${a.status}`).join('|');
  useEffect(() => {
    dropBlockedPrompts(agents.filter((a) => a.status !== 'blocked').map((a) => `${a.session_id}:${a.herdr_id}`));
  }, [agentStatusSignature, dropBlockedPrompts]);

  // Fetch the prompt for any blocked agent in the active session that has no card. The hub pushes each
  // prompt only once, so a card lost to an answer's own cleanup (multi-question dialogs) or to a missed
  // event is restored by checking again while the agent stays blocked.
  const blockedPromptsRef = useRef(blockedPromptsByKey);
  blockedPromptsRef.current = blockedPromptsByKey;
  const blockedPromptAnswerSeqRef = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!activeSessionId) return;
    const blockedHere = agents.filter((a) => a.status === 'blocked');
    if (!blockedHere.length) return;
    let cancelled = false;
    const load = () => {
      for (const ag of blockedHere) {
        const k = `${activeSessionId}:${ag.herdr_id}`;
        if (blockedPromptsRef.current[k]) continue;
        const answerSeq = blockedPromptAnswerSeqRef.current[k] ?? 0;
        void hubFetch<{ blocked: boolean; prompt: ActiveBlockedPrompt | null }>(
          `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(ag.herdr_id)}/prompt`
        )
          .then((res) => {
            if (!cancelled && (blockedPromptAnswerSeqRef.current[k] ?? 0) === answerSeq && res.blocked && res.prompt) {
              setBlockedPromptsByKey((prev) => ({ ...prev, [k]: res.prompt! }));
            }
          })
          .catch(() => {});
      }
    };
    load();
    const id = window.setInterval(load, 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [activeSessionId, agents]);

  const handleApproveBlock = (herdrId: string, block: NiuTranscriptBlock, decision: 'approved' | 'denied') => {
    const key = `${activeSessionId}:${herdrId}`;
    resolveApprovalBlock(key, block.id, decision);
    recordBlockedResolution(
      activeSessionId,
      herdrId,
      decision === 'approved' ? 'approved_once' : 'rejected',
      decision === 'approved' ? 'Approved once' : 'Rejected'
    );
    const pending = (transcriptsByKey[key] || []).find((b) => b.id === block.id);
    if (decision === 'approved' && pending?.pendingMessage) {
      void handleSteerAgent(herdrId, pending.pendingMessage, true, pending.pendingAttachments || []);
    }
  };

  const handleInterruptAgent = async (herdrId: string) => {
    if (!activeSessionId) return;
    const key = `${activeSessionId}:${herdrId}`;
    try {
      await hubFetch(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}/interrupt`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setActiveRunsByKey((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setTranscriptsByKey((prev) => {
        const list = prev[key];
        if (!list) return prev;
        return {
          ...prev,
          [key]: list.map((b) =>
            b.kind === 'run' && b.status === 'running'
              ? { ...b, status: 'done', finishedAt: Date.now() }
              : b
          ),
        };
      });
      flashPill(`Stopped ${herdrId}`);
    } catch (err) {
      notifyError(`Stop ${herdrId} failed: ${errorMessage(err)}`);
    }
  };

  const runWikiUpdate = async () => {
    const session = sessions.find((entry) => entry.id === activeSessionId);
    const project = projects.find((entry) => entry.id === session?.project_id);
    if (!session || session.workspace_mode === 'directory' || !project) {
      notifyError('Wiki update requires an active session with a project');
      return;
    }
    try {
      await queueWikiUpdate(project.domain, project.id, session.id);
      notify('Wiki update queued', 'success');
    } catch (err) {
      notifyError(`Wiki update failed: ${errorMessage(err)}`);
    }
  };

  const runWikiBootstrap = async () => {
    const session = sessions.find((entry) => entry.id === activeSessionId);
    const project = projects.find((entry) => entry.id === session?.project_id);
    if (!session || session.workspace_mode === 'directory' || !project) {
      notifyError('Wiki bootstrap requires an active session with a project');
      return;
    }
    const { domain, id: projectId } = project;
    try {
      await hubFetch<{ ok: true }>(`/api/vault/wiki/projects/${encodeURIComponent(projectId)}/bootstrap`, {
        method: 'POST', body: JSON.stringify({ domain }),
      });
      publishWikiJobsChanged();
      notify('Wiki bootstrap queued', 'success');
    } catch (err) {
      notifyError(`Wiki bootstrap failed: ${errorMessage(err)}`);
    }
  };

  const handleClearEphemeralResearch = useCallback(() => {
    setEphemeralResearchDraft((prev) => ({
      ...prev,
      draftTitle: '',
      messages: [],
    }));
  }, []);

  const handleNewEphemeralResearch = useCallback(() => {
    setSelectedResearchTopicId(null);
    setActiveNav('research');
    setEphemeralResearchDraft((prev) => ({
      ...prev,
      draftTitle: '',
      messages: [],
    }));
  }, []);

  const handleSaveEphemeralResearch = useCallback(
    async (customTitle?: string): Promise<ResearchTopicRecord | null> => {
      const firstUserMsg = ephemeralResearchDraft.messages.find((m) => m.role === 'user')?.content || '';
      const resolvedTitle = (customTitle || ephemeralResearchDraft.draftTitle || firstUserMsg || 'Research Topic')
        .trim()
        .slice(0, 80);
      try {
        const res = await hubFetch<{ topic: ResearchTopicRecord }>('/api/research/topics', {
          method: 'POST',
          body: JSON.stringify({
            title: resolvedTitle,
            queryPrompt: firstUserMsg.slice(0, 400),
            modelSlot: ephemeralResearchDraft.modelSlot,
            groundingEnabled: ephemeralResearchDraft.grounding !== 'off',
            messages: ephemeralResearchDraft.messages.map((m) => ({
              role: m.role,
              content: m.content,
              attachments: m.attachments,
              citations: m.citations,
              searchQueries: m.searchQueries,
              provider: m.provider,
              model: m.model,
            })),
          }),
        });
        setEphemeralResearchDraft((prev) => ({ ...prev, draftTitle: '', messages: [] }));
        await loadResearchTopics();
        setSelectedResearchTopicId(res.topic.id);
        setActiveNav('research');
        flashPill(`Saved Research Topic ${res.topic.id}`);
        return res.topic;
      } catch (err) {
        notifyError(`Failed to save topic: ${errorMessage(err)}`);
        return null;
      }
    },
    [ephemeralResearchDraft, loadResearchTopics]
  );

  const handleTogglePinResearchTopic = useCallback(
    async (topic: ResearchTopicSummary) => {
      try {
        await hubFetch(`/api/research/topics/${encodeURIComponent(topic.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ pinned: !topic.pinned }),
        });
        await loadResearchTopics();
      } catch (err) {
        notifyError(`Failed to update pin: ${errorMessage(err)}`);
      }
    },
    [loadResearchTopics]
  );

  const handleRenameResearchTopic = useCallback(
    async (topicId: string, nextTitle: string) => {
      try {
        await hubFetch(`/api/research/topics/${encodeURIComponent(topicId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ title: nextTitle }),
        });
        await loadResearchTopics();
        if (topicId === selectedResearchTopicIdRef.current) {
          setResearchTopicRefreshSeq((n) => n + 1);
        }
      } catch (err) {
        notifyError(`Failed to rename topic: ${errorMessage(err)}`);
      }
    },
    [loadResearchTopics]
  );

  const handleToggleArchiveResearchTopic = useCallback(
    async (topic: ResearchTopicSummary) => {
      try {
        await hubFetch(`/api/research/topics/${encodeURIComponent(topic.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ archived: !topic.archived }),
        });
        await loadResearchTopics();
        if (topic.id === selectedResearchTopicIdRef.current) {
          setResearchTopicRefreshSeq((n) => n + 1);
        }
        flashPill(topic.archived ? `Restored ${topic.id}` : `Archived ${topic.id}`);
      } catch (err) {
        notifyError(`Failed to update archive: ${errorMessage(err)}`);
      }
    },
    [loadResearchTopics]
  );

  const handleDeleteResearchTopic = useCallback(
    async (topic: ResearchTopicSummary) => {
      const ok = await askConfirm({
        title: `Delete research topic "${topic.title}"?`,
        facts: [{ label: 'Topic ID', value: topic.id }],
        detail: 'This permanently deletes the topic, its messages, and its refresh history.',
        confirmLabel: 'Delete Topic',
        danger: true,
      });
      if (!ok) return;
      try {
        await hubFetch(`/api/research/topics/${encodeURIComponent(topic.id)}`, { method: 'DELETE' });
        if (selectedResearchTopicIdRef.current === topic.id) {
          selectedResearchTopicIdRef.current = null;
          setSelectedResearchTopicId(null);
        }
        await loadResearchTopics();
        flashPill(`Deleted ${topic.id}`);
      } catch (err) {
        notifyError(`Failed to delete topic: ${errorMessage(err)}`);
      }
    },
    [askConfirm, loadResearchTopics]
  );

  const handleRefreshResearchTopic = useCallback(
    async (topicId: string) => {
      setResearchRefreshingIds((prev) => ({ ...prev, [topicId]: prev[topicId] ?? '' }));
      try {
        await hubFetch(`/api/research/topics/${encodeURIComponent(topicId)}/refresh`, {
          method: 'POST',
          body: JSON.stringify({ trigger: 'manual' }),
        });
        await loadResearchTopics();
        if (topicId === selectedResearchTopicIdRef.current) {
          setResearchTopicRefreshSeq((n) => n + 1);
        }
        flashPill(`Refreshed ${topicId}`);
      } catch (err) {
        notifyError(`Refresh failed: ${errorMessage(err)}`);
      } finally {
        setResearchRefreshingIds((prev) => {
          // Only clear the optimistic placeholder. Run events own the spinner after start.
          if (prev[topicId] !== '') return prev;
          const next = { ...prev };
          delete next[topicId];
          return next;
        });
      }
    },
    [loadResearchTopics]
  );

  const handleCancelResearchRefresh = useCallback(
    async (topicId: string, runId: string) => {
      try {
        await hubFetch(
          `/api/research/topics/${encodeURIComponent(topicId)}/runs/${encodeURIComponent(runId)}/cancel`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        flashPill(`Cancelled refresh for ${topicId}`);
      } catch (err) {
        notifyError(`Cancel refresh failed: ${errorMessage(err)}`);
      }
    },
    []
  );

  const dispatchResearchCommand = useCallback(
    (rawArg: string, _opts?: { fromResearchView?: boolean }) => {
      const arg = rawArg.trim();
      setSettingsOpen(false);
      setMcpMenuOpen(false);
      if (!arg) {
        setSelectedResearchTopicId(null);
        setActiveNav('research');
        return;
      }
      const lower = arg.toLowerCase();
      if (lower === 'ls' || lower === 'list') {
        setPaletteOpen(true);
        setPaletteMode('research');
        setPaletteQuery('');
        return;
      }
      const exactMatch = researchTopics.find((tp) => tp.id.toLowerCase() === lower);
      if (exactMatch) {
        setSelectedResearchTopicId(exactMatch.id);
        setActiveNav('research');
        return;
      }
      if (/^res-[a-z0-9-]+$/i.test(arg)) {
        const prefixMatches = researchTopics.filter((tp) => tp.id.toLowerCase().startsWith(lower));
        if (prefixMatches.length === 1) {
          setSelectedResearchTopicId(prefixMatches[0].id);
          setActiveNav('research');
          return;
        }
        if (prefixMatches.length > 1) {
          notifyError(`Ambiguous research topic ID "${arg}" (${prefixMatches.length} matches). Run /research ls to pick one.`);
          return;
        }
        notifyError(`No saved research topic "${arg}". Run /research ls to list topics.`);
        return;
      }
      // Fresh ephemeral scratchpad with immediate prompt submission
      setEphemeralResearchDraft((prev) => ({
        ...prev,
        draftTitle: arg.slice(0, 60),
        messages: [],
      }));
      setSelectedResearchTopicId(null);
      setActiveNav('research');
      pendingResearchSeqRef.current += 1;
      setPendingResearchPrompt({ text: arg, seq: pendingResearchSeqRef.current });
    },
    [researchTopics]
  );

  const handleSteerAgent = async (
    herdrId: string,
    message: string,
    isRetryApproval = false,
    attached: ChatAttachment[] = [],
    steerOpts?: { skillSlug?: string; btw?: boolean; bypassSlashCommands?: boolean }
  ): Promise<boolean> => {
    const parseCommands = !isRetryApproval && !steerOpts?.bypassSlashCommands && !steerOpts?.btw && !steerOpts?.skillSlug;
    const briefMatch = parseCommands ? /^\/brief(?:\s+([\s\S]*))?$/i.exec(message.trim()) : null;
    if (briefMatch) {
      const arg = (briefMatch[1] || '').trim();
      if (arg) {
        try {
          const response = await fetch('/api/notifications/brief', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: activeSession?.title || activeProject?.name || 'Workspace Brief', summary: arg, source: 'workspace', domain: activeDomain }) });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
          flashPill('Sent brief to Discord');
        } catch (error) { flashPill(error instanceof Error ? error.message : String(error)); }
        return true;
      }
      message = 'Summarize the current session progress, then POST the summary to http://127.0.0.1:8766/api/notifications/brief with JSON {"title": "' + (activeSession?.title || activeProject?.name || 'Workspace Brief') + '", "summary": "<your summary>"}. Report whether it was sent.';
    }
    if (parseCommands && message.trim().toLowerCase() === WIKI_UPDATE_COMMAND) {
      void runWikiUpdate();
      return true;
    }
    if (parseCommands && message.trim().toLowerCase() === WIKI_BOOTSTRAP_COMMAND) {
      void runWikiBootstrap();
      return true;
    }
    const researchCmdMatch =
      parseCommands ? /^\/research(?:\s+([\s\S]+))?$/i.exec(message.trim()) : null;
    if (researchCmdMatch) {
      dispatchResearchCommand(researchCmdMatch[1] || '');
      return true;
    }
    if (!activeSessionId) return false;
    const allowPermissions = isRetryApproval || autoApprove;
    const key = `${activeSessionId}:${herdrId}`;
    const startedAt = Date.now();

    // Handle /btw <message>: send additional context without interrupting the active run
    const btwMatch = parseCommands ? /^\/btw(?:\s+([\s\S]+))?$/i.exec(message.trim()) : null;
    if (steerOpts?.btw || btwMatch) {
      const btwNote = btwMatch ? (btwMatch[1] || '').trim() : message;
      if (!btwNote && attached.length === 0) {
        flashPill('Usage: /btw <additional note for Lead>');
        return false;
      }
      const isAlreadyWorking =
        Boolean(activeRunsByKey[key]) ||
        agents.some((a) => a.herdr_id === herdrId && a.status === 'working');
      if (isAlreadyWorking) {
        appendBlock(key, {
          id: `p-${startedAt}`,
          kind: 'prompt',
          text: `/btw ${btwNote}`,
          attachments: attached.length > 0 ? attached : undefined,
          createdAt: startedAt,
        });
        try {
          await hubFetch(
            `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}/send`,
            {
              method: 'POST',
              body: JSON.stringify({
                message: btwNote,
                approveOnce: allowPermissions,
                attachments: attached.length > 0 ? attached : undefined,
                btw: true,
              }),
            }
          );
          if (!steerOpts?.btw) flashPill(`Added /btw context to ${herdrId}`);
          return true;
        } catch (err) {
          notifyError(`/btw failed: ${errorMessage(err)}`);
          return false;
        }
      }
      // If Lead is currently idle, fall through and run the note normally
      message = btwNote;
    }

    const runId = `run-${startedAt}-${Math.random().toString(36).slice(2, 7)}`;

    // The hub validates, expands and records one skill per send.
    let matchedSkill: SkillRecord | undefined;
    if (parseCommands) {
      const slugRegex = /(?:^|[\s(])(\/[a-z0-9-]+)(?=$|[\s),.;:!?])/gi;
      let match: RegExpExecArray | null;
      while ((match = slugRegex.exec(message)) !== null) {
        const token = match[1].toLowerCase();
        matchedSkill = skillsForActiveDomain.find((sk) => sk.slug.toLowerCase() === token);
        if (matchedSkill) break;
      }
    }

    const promptBlockId = `p-${startedAt}`;
    const resolvedSkillSlug = steerOpts?.skillSlug ?? matchedSkill?.slug;
    const initialBlocks: TranscriptBlock[] = [];
    if (!isRetryApproval) {
      initialBlocks.push({
        id: promptBlockId,
        kind: 'prompt',
        text: message,
        attachments: attached.length > 0 ? attached : undefined,
        createdAt: startedAt,
      });
    }
    initialBlocks.push({
      id: runId,
      runId,
      kind: 'run',
      status: 'running',
      startedAt,
      activities: [],
      text: '',
    });
    appendBlock(key, ...initialBlocks);
    setActiveRunsByKey((prev) => ({ ...prev, [key]: { runId, startedAt } }));

    try {
      const res = await hubFetch<{
        output: string;
        pending?: boolean;
        deliveredVia?: 'hc-pty' | 'headless' | 'simulated';
        needsApproval?: boolean;
        durationMs?: number;
        activities?: RunActivityItem[];
      }>(
        `/api/sessions/${encodeURIComponent(activeSessionId)}/agents/${encodeURIComponent(herdrId)}/send`,
        {
          method: 'POST',
          body: JSON.stringify({
            message,
            skillSlug: resolvedSkillSlug,
            approveOnce: allowPermissions,
            attachments: attached.length > 0 ? attached : undefined,
            runId,
          }),
        }
      );
      if (res.pending || res.deliveredVia === 'hc-pty') {
        setPromptSendStatus({
          sessionId: activeSessionId,
          text: isRetryApproval ? `Approved once (${herdrId})` : `Sent to ${herdrId} · running…`,
        });
        return true;
      }
      const finishedAt = Date.now();
      setActiveRunsByKey((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setTranscriptsByKey((prev) => {
        const next = (prev[key] || []).map((b) =>
          b.id === runId
            ? {
                ...b,
                status: 'done' as const,
                finishedAt,
                durationMs: res.durationMs ?? finishedAt - startedAt,
                activities: res.activities && res.activities.length > 0 ? res.activities : b.activities || [],
                text: res.output,
              }
            : b
        );
        if (res.needsApproval && !allowPermissions) {
          next.push({
            id: `ap-${Date.now() + 2}`,
            kind: 'approval',
            text: 'Command permission required by agent.',
            herdrId,
            pendingMessage: message,
            pendingAttachments: attached.length > 0 ? attached : undefined,
          });
        }
        return { ...prev, [key]: next };
      });
      setPromptSendStatus({
        sessionId: activeSessionId,
        text: isRetryApproval ? `Approved once (${herdrId})` : `Sent to ${herdrId}`,
      });
      return true;
    } catch (err: unknown) {
      const skillConfirm = resolvedSkillSlug ? parseSkillMcpConfirmError(err) : null;
      if (skillConfirm && resolvedSkillSlug) {
        setActiveRunsByKey((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        // Remove the optimistic prompt/run blocks so confirming and retrying does not duplicate them.
        setTranscriptsByKey((prev) => ({
          ...prev,
          [key]: (prev[key] || []).filter((b) => b.id !== runId && b.id !== promptBlockId),
        }));
        setSkillMcpError(null);
        if (skillSubmit.current || activeSessionIdRef.current !== activeSessionId) return false;
        const submission = new Promise<boolean>(resolve => { skillSubmit.current = resolve; });
        setSkillMcpPrompt({
          sessionId: activeSessionId,
          herdrId,
          message,
          isRetryApproval,
          attached,
          steerOpts: { ...steerOpts, skillSlug: resolvedSkillSlug },
          skillSlug: resolvedSkillSlug,
          missingIds: skillConfirm.missing,
          requestIds: skillConfirm.requestIds,
        });
        void loadSessionMcps(activeSessionId);
        return submission;
      }
      const msg = resolvedSkillSlug
        ? formatMcpError(err, 'skill')
        : err instanceof Error
          ? err.message
          : String(err);
      const finishedAt = Date.now();
      setActiveRunsByKey((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setTranscriptsByKey((prev) => ({
        ...prev,
        [key]: (prev[key] || []).map((b) =>
          b.id === runId
            ? {
                ...b,
                status: 'error' as const,
                finishedAt,
                durationMs: finishedAt - startedAt,
                text: `Request failed: ${msg}`,
              }
            : b
        ),
      }));
      notifyError(`${herdrId}: ${msg}`);
      return false;
    }
  };

  const handleDecideSkillMcp = async (decision: 'confirm' | 'decline') => {
    if (!skillMcpPrompt || decidingSkill.current) return;
    const prompt = skillMcpPrompt;
    const finish = skillSubmit.current;
    if (!finish) return;
    const current = () => skillSubmit.current === finish && activeSessionIdRef.current === prompt.sessionId;
    const path = `/api/sessions/${encodeURIComponent(prompt.sessionId)}/mcps`;
    decidingSkill.current = true;
    setSkillMcpBusy(true);
    setSkillMcpError(null);
    try {
      // A previous POST may have succeeded even if its response was lost.
      let latest = await hubFetch<SessionMcpState>(path);
      if (!current()) return;
      setSessionMcpState(latest);
      const pending = latest.pending.filter(r => prompt.requestIds.length
        ? prompt.requestIds.includes(r.id)
        : prompt.missingIds.length ? prompt.missingIds.includes(r.connection_id)
          : r.source === 'skill' && r.requested_by === prompt.skillSlug);
      for (const request of pending) {
        latest = await hubFetch<SessionMcpState>(`${path}/requests/${encodeURIComponent(request.id)}`, {
          method: 'POST',
          body: JSON.stringify({ decision }),
        });
        if (!current()) return;
        setSessionMcpState(latest);
      }
      if (decision === 'confirm' && prompt.missingIds.every(id => latest.selected.includes(id))) {
        skillSubmit.current = null;
        setSkillMcpPrompt(null);
        flashPill(`Confirmed MCP connection; retrying ${prompt.skillSlug}`);
        void handleSteerAgent(prompt.herdrId, prompt.message, prompt.isRetryApproval,
          prompt.attached, prompt.steerOpts).then(finish, () => finish(false));
      } else {
        cancelSkillConfirmation();
        flashPill(`MCP access incomplete. ${prompt.skillSlug} was not applied`);
      }
    } catch (err) {
      if (!current()) return;
      setSkillMcpError({
        message: formatMcpError(err, 'skill'),
        pairing: isPairedBrowserError(err),
      });
    } finally {
      decidingSkill.current = false;
      setSkillMcpBusy(false);
    }
  };

  const jumpToDiffLead = () => {
    if (activeSessionIdRef.current !== activeSessionId) return;
    void switchView('chat');
    const herdrId = diffLead?.herdr_id;
    if (!herdrId) return;
    setActiveHerdrId(herdrId);
    setSelectedNodeId(herdrId);
    setPtyFocusRequest((prev) => ({ herdrId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const sendDiffFeedback = async (message: string, sid: string) => {
    if (!sid || sid !== activeSessionId || sid !== activeSessionIdRef.current) {
      notifyError('Session changed. Feedback was not sent.');
      return false;
    }
    if (!diffLead?.herdr_id || (diffLeadState !== 'ready' && diffLeadState !== 'working')) {
      notifyError('Lead is unavailable. Check Chat and retry.');
      return false;
    }
    if (diffSendsRef.current.has(sid)) return false;
    diffSendsRef.current.add(sid);
    setDiffSends(new Set(diffSendsRef.current));
    try {
      const sent = await handleSteerAgent(diffLead.herdr_id, message, false, [], {
        btw: diffLeadState === 'working',
        bypassSlashCommands: true,
      });
      if (!sent) return false;
    } finally {
      diffSendsRef.current.delete(sid);
      setDiffSends(new Set(diffSendsRef.current));
    }
    notify(`Sent diff feedback to Lead (${diffLead.herdr_id})`, 'success',
      sid === activeSessionIdRef.current ? { label: 'Follow in Chat', run: jumpToDiffLead } : undefined,
    );
    return true;
  };

  const sendPanePrompt = (herdrId: string, message: string, attachments: ChatAttachment[]) => {
    // The bar has cleared the draft by now, and `message` is what it held.
    const hasDiffFeedback = promptStore.hasDiffDraft(activeSessionId)
      && message.includes('[Diff Review Feedback]');
    return handleSteerAgent(herdrId, message, false, attachments,
      hasDiffFeedback ? { bypassSlashCommands: true, btw: herdrId === diffLead?.herdr_id && diffLeadBusy } : undefined,
    );
  };

  /** Git view shortcut: send /git-stage to the Main Lead and follow it in ADE. */
  const runGitStage = async () => {
    const herdrId = leadAgent?.herdr_id;
    if (!activeSessionId || !herdrId) {
      notifyError('No Main Lead agent in this session to run /git-stage');
      return;
    }
    if (!skills.some((sk) => sk.slug === '/git-stage' && sk.enabled !== 0)) {
      notifyError('The /git-stage skill is disabled — enable it in Skills');
      return;
    }
    setActiveNav('workspace');
    setActiveView('chat');
    setActiveHerdrId(herdrId);
    setSelectedNodeId(herdrId);
    if (activeRunsByKey[`${activeSessionId}:${herdrId}`] || leadAgent.status === 'working') {
      flashPill('Lead is busy — run /git-stage once it finishes');
      return;
    }
    await handleSteerAgent(herdrId, '/git-stage');
  };

  const handleToggleMcp = async (mcpId: string, enabled: boolean) => {
    setMcpToggleBusyId(mcpId);
    try {
      const res = await hubFetch<McpRegistry>(`/api/mcps/${encodeURIComponent(mcpId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      setMcpServers(res.connections);
      setMcpFailedIds((prev) => {
        if (!prev[mcpId]) return prev;
        const next = { ...prev };
        delete next[mcpId];
        return next;
      });
      const target = res.connections.find((m) => m.id === mcpId);
      flashPill(`${target?.name || mcpId}: ${enabled ? 'enabled' : 'disabled'}`);
    } catch (err: unknown) {
      const msg = errorMessage(err);
      setMcpFailedIds((prev) => ({ ...prev, [mcpId]: msg }));
      notifyError(`MCP toggle failed: ${msg}`);
    } finally {
      setMcpToggleBusyId(null);
    }
  };

  // Saves run one at a time so a slow request can't overwrite a newer choice.
  const routingSaveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const routingSaveSeq = useRef(0);
  const saveRouting = (next: RoutingConfig): Promise<void> => {
    setRouting(next);
    const seq = ++routingSaveSeq.current;
    const saved = routingSaveQueue.current.then(async () => {
      const res = await hubFetch<{ routing: RoutingConfig }>('/api/routing', {
        method: 'PUT',
        body: JSON.stringify(next),
      });
      if (seq === routingSaveSeq.current) setRouting(res.routing);
    });
    routingSaveQueue.current = saved.catch(() => {});
    return saved;
  };

  const handleDefaultOrchestratorChange = async (provider: ProviderId, model: string) => {
    if (!routing) return;
    const nextRouting: RoutingConfig = {
      ...routing,
      defaultOrchestrator: { provider, model },
    };
    try {
      await saveRouting(nextRouting);
      const preset = getLeadProviderPreset(provider);
      flashPill(`Default Lead: ${preset?.label || provider}${model && model !== 'default' ? ` · ${model}` : ''}`);
    } catch (err: unknown) {
      notifyError(`Failed to save default Lead: ${errorMessage(err)}`);
    }
  };

  // Focus mode closes both sidebars on entry and restores them on exit. Either can still be
  // opened by hand meanwhile. Declared before the Diff effect, which may reopen the right one.
  const sidebarsRef = useRef({ left: leftOpen, right: rightOpen });
  sidebarsRef.current = { left: leftOpen, right: rightOpen };
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useEffect(() => {
    localStorage.setItem('niu:layout', layout);
    if (layout !== 'focus') return;
    const before = sidebarsRef.current;
    setLeftOpen(false);
    setRightOpen(false);
    return () => {
      setLeftOpen(before.left);
      setRightOpen(before.right);
    };
  }, [layout]);

  // The Diff view borrows the sidepanel for Files, and hands it back as it was on leaving.
  const panelRef = useRef({ mode: panelMode, open: rightOpen });
  panelRef.current = { mode: panelMode, open: rightOpen };
  useEffect(() => {
    if (!inDiffView) return;
    const before = panelRef.current;
    setPanelMode('files');
    setRightOpen(true);
    return () => {
      setPanelMode(before.mode);
      setRightOpen(before.open && layoutRef.current !== 'focus');
    };
  }, [inDiffView]);

  const switchView = async (next: ViewId) => {
    setWorkspaceProjectId('');
    setActiveNav('workspace');
    setActiveView(next);
    if (next === 'diff' && inDiffView) await loadDiff(activeSessionId, true);
  };

  const defaultTuiStateForAgents = (sessionAgents: AgentNode[], layoutId: TuiLayoutId): TuiSessionPaneState => {
    const cap = LAYOUT_CAPACITY[layoutId];
    const lead = sessionAgents.find((a) => a.role === 'orchestrator' || !a.parent_agent_id) || sessionAgents[0];
    const workers = lead ? sessionAgents.filter((a) => a.id !== lead.id) : [];
    const rankedWorkers = [...workers].sort((a, b) => {
      const rank = (s: string) => (s === 'working' ? 3 : s === 'blocked' ? 2 : 1);
      return rank(b.status) - rank(a.status);
    });
    const openHerdrIds: string[] = [];
    if (lead) openHerdrIds.push(lead.herdr_id);
    for (const w of rankedWorkers) {
      if (openHerdrIds.length >= cap) break;
      openHerdrIds.push(w.herdr_id);
    }
    return { openHerdrIds, pinnedHerdrIds: [], maximizedHerdrId: null };
  };

  const activeTuiPaneState: TuiSessionPaneState = useMemo(() => {
    const existing = activeSessionId ? tuiStateBySession[activeSessionId] : undefined;
    if (existing) return existing;
    return defaultTuiStateForAgents(agents, tuiLayout);
  }, [activeSessionId, tuiStateBySession, agents, tuiLayout]);

  const updateActiveTuiState = (updater: (prev: TuiSessionPaneState) => TuiSessionPaneState) => {
    if (!activeSessionId) return;
    setTuiStateBySession((prev) => {
      const base = prev[activeSessionId] || defaultTuiStateForAgents(agents, tuiLayout);
      return { ...prev, [activeSessionId]: updater(base) };
    });
  };

  const openAgentInTui = (herdrId: string) => {
    setActiveNav('workspace');
    setActiveView('tui');
    setActiveHerdrId(herdrId);
    setSelectedNodeId(herdrId);
    updateActiveTuiState((prev) => {
      const cap = LAYOUT_CAPACITY[tuiLayout];
      const existingIdx = prev.openHerdrIds.indexOf(herdrId);
      let nextOpen = [...prev.openHerdrIds];
      if (existingIdx === -1) {
        if (nextOpen.length < cap) {
          nextOpen.push(herdrId);
        } else {
          // Replace last unpinned visible slot, or last visible slot
          let replaceIdx = cap - 1;
          for (let i = cap - 1; i >= 0; i--) {
            if (!prev.pinnedHerdrIds.includes(nextOpen[i])) {
              replaceIdx = i;
              break;
            }
          }
          nextOpen[replaceIdx] = herdrId;
        }
      } else if (existingIdx >= cap) {
        const dest = cap - 1;
        [nextOpen[dest], nextOpen[existingIdx]] = [nextOpen[existingIdx], nextOpen[dest]];
      }
      return {
        ...prev,
        openHerdrIds: nextOpen,
        maximizedHerdrId:
          prev.maximizedHerdrId && prev.maximizedHerdrId !== herdrId ? herdrId : prev.maximizedHerdrId,
      };
    });
    setPtyFocusRequest((prev) => ({ herdrId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const openPtyPage = () => {
    setSettingsOpen(false);
    setQuakeOpen(false);
    setActiveNav('pty');
  };

  const ptyCommand = (name: string, desc: string, action: PtyCommandAction): PaletteCommand => ({
    id: action.type === 'open-session' ? `pty-open-${action.sessionId}` : `pty-${name}`,
    label: `/pty ${name}`,
    desc,
    run: () => {
      openPtyPage();
      if (activeNav === 'pty' && ptyCommandsRef.current) {
        ptyCommandsRef.current.run(action);
      } else {
        setPendingPtyCommand({ action, seq: ++ptyCommandSeq.current });
      }
    },
  });

  const allPaletteCommands: PaletteCommand[] = [
    { id: 'sys-brief', label: '/brief', desc: 'Report a summary to the Discord Briefs webhook (DISCORD_WEBHOOK_BRIEFS)', run: () => { setActiveNav('workspace'); setActiveView('chat'); setPromptValue('/brief '); } },
    ...(directorySession ? [] : [
      { id: 'wiki-update', label: WIKI_UPDATE_COMMAND, desc: 'Queue a wiki update for this session’s project', run: runWikiUpdate },
      { id: 'wiki-bootstrap', label: WIKI_BOOTSTRAP_COMMAND, desc: 'Bootstrap modules/ and gotchas/ memory from the repository and recent git history', run: runWikiBootstrap },
    ]),
    {
      id: 'v-ade',
      label: '/view ade',
      desc: 'ADE (Agentic Development Environment) — Main Lead conversation & workspace (Ctrl+Space, >)',
      run: acceptAdeSuggestion,
    },
    {
      id: 'v-tui',
      label: '/view tui',
      desc: 'Multi-pane live agent TUIs',
      run: () => switchView('tui'),
    },
    {
      id: 'tui-single',
      label: '/tui layout single',
      desc: 'TUI: Single (1×1) layout',
      run: () => {
        setTuiLayout('single');
        void switchView('tui');
      },
    },
    {
      id: 'tui-split-h',
      label: '/tui layout split-h',
      desc: 'TUI: Split Horizontal (2-col)',
      run: () => {
        setTuiLayout('split-h');
        void switchView('tui');
      },
    },
    {
      id: 'tui-split-v',
      label: '/tui layout split-v',
      desc: 'TUI: Split Vertical (2-row)',
      run: () => {
        setTuiLayout('split-v');
        void switchView('tui');
      },
    },
    {
      id: 'tui-lead-stack',
      label: '/tui layout lead-stack',
      desc: 'TUI: Lead + 2 Stack (3 panes)',
      run: () => {
        setTuiLayout('lead-stack');
        void switchView('tui');
      },
    },
    {
      id: 'tui-grid-2x2',
      label: '/tui layout 2x2',
      desc: 'TUI: 2×2 Grid (4 panes)',
      run: () => {
        setTuiLayout('grid-2x2');
        void switchView('tui');
      },
    },
    {
      id: 'v-term',
      label: '/terminal',
      desc: 'Toggle Quake drop-down terminal (Ctrl+¥)',
      run: () => toggleQuakeTerminal(),
    },
    { id: 'v-diff', label: '/view diff', desc: 'Live git diff of active worktree', run: () => switchView('diff') },
    { id: 'v-git', label: '/view git', desc: 'GitHub / GitLab Commit, Push & Merge', run: () => switchView('git') },
    { id: 'v-pty', label: '/view pty', desc: 'PTY sessions (replaces the global tmux terminal)', run: openPtyPage },
    ptyCommand('new', 'Create a PTY session', { type: 'new-session' }),
    ...pty.sessions.map((session) =>
      ptyCommand(`open ${session.name}`, 'Open PTY session', { type: 'open-session', sessionId: session.id })
    ),
    ptyCommand('tab', 'New PTY tab', { type: 'new-tab' }),
    ptyCommand('split-right', 'Split terminal to the right', { type: 'split-right' }),
    ptyCommand('split-down', 'Split terminal below', { type: 'split-down' }),
    ...(['single', 'split-h', 'split-v', 'lead-stack', '2x2'] as const).map((preset) =>
      ptyCommand(`layout ${preset}`, 'Apply layout to the current PTY tab', { type: 'layout', preset })
    ),
    ptyCommand('zoom', 'Toggle terminal zoom', { type: 'zoom' }),
    ptyCommand('next', 'Focus next terminal', { type: 'next-pane' }),
    ptyCommand('prev', 'Focus previous terminal', { type: 'prev-pane' }),
    ptyCommand('rename', 'Rename PTY tab', { type: 'rename-tab' }),
    ptyCommand('rename-session', 'Rename PTY session', { type: 'rename-session' }),
    ptyCommand('copy-attach', 'Copy hc attach command', { type: 'copy-attach' }),
    ptyCommand('copy-tmux', 'Copy tmux command for this tab', { type: 'copy-tmux' }),
    ptyCommand('adopt', 'Add an existing hc shell', { type: 'adopt' }),
    ptyCommand('kill', 'Confirm ending this terminal', { type: 'kill-terminal' }),
    ptyCommand('kill-tab', 'Confirm ending this tab', { type: 'kill-tab' }),
    ptyCommand('kill-session', 'Confirm ending this session', { type: 'kill-session' }),
    ptyCommand('keys', 'Show PTY key bindings', { type: 'keys' }),
    { id: 'v-notes', label: '/view notes', desc: 'Notes & proposals vault', run: () => openNotesView() },
    {
      id: 'n-search',
      label: '/notes search',
      desc: 'Fuzzy search notes & content (Ctrl+Shift+Space, #)',
      keepOpen: true,
      run: () => {
        setPaletteMode('notes');
        setPaletteQuery('');
      },
    },
    {
      id: 'n-bookmark-quick',
      label: '/note quick',
      desc: 'Open Quick Edit bookmark in floating editor (Ctrl+Space, ?)',
      run: openQuickBookmarkedNote,
    },
    {
      id: 'n-bookmark',
      label: '/note bookmarks',
      desc: 'Show bookmarked notes (Ctrl+Space, *)',
      keepOpen: true,
      run: () => {
        setPaletteMode('bookmarks');
        setPaletteQuery('');
      },
    },
    { id: 'n-new', label: '/note new', desc: 'New note', run: () => openNotesView({ draft: { isProposal: false } }) },
    { id: 'v-plugins', label: '/plugins', desc: 'Plugins', run: () => setActiveNav('plugins') },
    { id: 'v-skills', label: '/skills', desc: 'Skills, Wizard & Stats', run: () => setActiveNav('skills') },
    { id: 'v-automation', label: '/automation', desc: 'Open Automation workflows & schedules', run: () => setActiveNav('automation') },
    {
      id: 'v-automation-run',
      label: '/run',
      desc: 'Manually trigger an automation (/run <automation-name>)',
      insert: '/run ',
      run: () => setActiveNav('automation'),
    },
    {
      id: 'v-research',
      label: '/research',
      desc: 'Open Research scratchpad (/research <topic|id|ls>)',
      insert: '/research ',
      run: () => dispatchResearchCommand(''),
    },
    {
      id: 'v-research-ls',
      label: '/research ls',
      desc: 'Browse saved Research Topics',
      keepOpen: true,
      run: () => {
        setPaletteOpen(true);
        setPaletteMode('research');
        setPaletteQuery('');
      },
    },
    {
      id: 's-btw',
      label: '/btw',
      desc: 'Add additional context to Lead without interrupting current work',
      run: () => setPromptValue('/btw '),
    },
    { id: 's-new', label: '/session new', desc: 'Create a project session or start without a workspace', run: () => openNewSessionModal() },
    ...(directorySession ? [] : [
      { id: 's-instructions', label: '/instructions', desc: 'Edit and approve per-project agent instructions', run: () => openProjectInstructions(activeProject) },
    ]),
    { id: 's-spawn', label: '/spawn', desc: 'Spawn a routed sub-agent', run: () => setSpawnModalOpen(true) },
    {
      id: 'sys-providers',
      label: '/providers',
      desc: 'Enable/register AI providers & fetch available models/agents',
      run: () => {
        setSettingsOpen(false);
        setActiveNav('providers');
      },
    },
    {
      id: 'sys-healthcheck',
      label: '/healthcheck',
      desc: 'Open System Doctor (niu-healthcheck) & run diagnostics',
      run: () => {
        if (!healthBusy) void loadHealthcheck();
        setSettingsTab('health');
        setSettingsOpen(true);
      },
    },
    {
      id: 'sys-notifications',
      label: '/notifications',
      desc: 'Open Alerts & Discord Webhook Notifications in Settings',
      run: () => {
        setSettingsTab('alerts');
        setSettingsOpen(true);
      },
    },
  ];
  const paletteCommands = useMemo(() => {
    const plugins = pluginPaletteRows(runtime.commands, paletteQuery);
    const base = filterPaletteCommands([...plugins.rows, ...allPaletteCommands], paletteQuery);
    const trimmed = paletteQuery.trim();
    const runMatch = /^\/?run(?:\s+([\s\S]*))?$/i.exec(trimmed);
    if (runMatch) {
      const arg = (runMatch[1] || '').trim().toLowerCase();
      const matched = automations
        .filter((a) => !arg || a.name.toLowerCase().includes(arg) || a.id.toLowerCase().includes(arg))
        .slice(0, 8);
      if (matched.length > 0) {
        return matched.map((a) => ({
          id: `dyn-auto-run-${a.id}`,
          label: `/run ${a.name}`,
          desc: `Trigger automation (${a.steps.length} step${a.steps.length === 1 ? '' : 's'})`,
          run: () => void triggerAutomationById(a),
        }));
      }
    }
    const resMatch = /^\/?research(?:\s+([\s\S]*))?$/i.exec(trimmed);
    if (!resMatch) return plugins.typed ? [plugins.typed, ...base] : base;

    const arg = (resMatch[1] || '').trim();
    const argLower = arg.toLowerCase();
    const dynamic: PaletteCommand[] = [];

    if (!arg) {
      dynamic.push(
        {
          id: 'dyn-research-open',
          label: '/research',
          desc: 'Open Research scratchpad (/research <topic|id|ls>)',
          run: () => dispatchResearchCommand(''),
        },
        {
          id: 'dyn-research-ls',
          label: '/research ls',
          desc: `Browse saved Research Topics (${researchTopics.length})`,
          keepOpen: true,
          run: () => {
            setPaletteMode('research');
            setPaletteQuery('');
          },
        }
      );
      const recent = [...researchTopics]
        .filter((tp) => !tp.archived)
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .slice(0, 5);
      for (const tp of recent) {
        dynamic.push({
          id: `dyn-res-topic-${tp.id}`,
          label: `/research ${tp.id}`,
          desc: `${tp.title}${tp.tracking_enabled ? ' · Tracked' : ''}`,
          run: () => dispatchResearchCommand(tp.id),
        });
      }
      return dynamic;
    }

    if (argLower === 'ls' || argLower === 'list') {
      return [
        {
          id: 'dyn-research-ls',
          label: '/research ls',
          desc: `Browse all ${researchTopics.length} saved Research Topics`,
          keepOpen: true,
          run: () => {
            setPaletteMode('research');
            setPaletteQuery('');
          },
        },
      ];
    }

    const exactTopic = researchTopics.find((tp) => tp.id.toLowerCase() === argLower);
    const prefixMatches = /^res-[a-z0-9-]+$/i.test(arg)
      ? researchTopics.filter((tp) => tp.id.toLowerCase().startsWith(argLower))
      : [];
    const primaryTopic = exactTopic || (prefixMatches.length === 1 ? prefixMatches[0] : undefined);

    if (primaryTopic) {
      dynamic.push({
        id: `dyn-res-open-${primaryTopic.id}`,
        label: `Open topic ${primaryTopic.id}`,
        desc: primaryTopic.title,
        run: () => dispatchResearchCommand(primaryTopic.id),
      });
    }

    if (!exactTopic) {
      dynamic.push({
        id: 'dyn-res-query',
        label: `Research: "${arg}"`,
        desc: 'Start ephemeral research query',
        run: () => dispatchResearchCommand(arg),
      });
    }

    const fuzzyTokens = argLower.split(/\s+/).filter(Boolean);
    const matchingTopics = researchTopics
      .filter((tp) => {
        if (primaryTopic && tp.id === primaryTopic.id) return false;
        const hay = [tp.id, tp.title, ...(tp.tags || [])].join(' ').toLowerCase();
        return fuzzyTokens.every((tok) => hay.includes(tok));
      })
      .slice(0, 6);
    for (const tp of matchingTopics) {
      dynamic.push({
        id: `dyn-res-match-${tp.id}`,
        label: `/research ${tp.id}`,
        desc: `${tp.title}${tp.archived ? ' · Archived' : ''}`,
        run: () => dispatchResearchCommand(tp.id),
      });
    }
    return dynamic;
  }, [runtime.commands, allPaletteCommands, paletteQuery, researchTopics, dispatchResearchCommand, automations, triggerAutomationById]);

  const keyboardOpen = useVirtualKeyboardOpen();
  const mobileVh = useMobileViewportHeight();
  const sessionDomain = selectedSession?.workspace_mode === 'directory' ? selectedSession.project_domain : sessionProject?.domain;
  const previousSessionDomain = useRef(sessionDomain);

  useLayoutEffect(() => {
    if (!sessionDomain) return;
    if (isMobile && previousSessionDomain.current && previousSessionDomain.current !== sessionDomain) {
      promptStore.update((prev) => ({ ...prev, text: '' }));
    }
    previousSessionDomain.current = sessionDomain;
  }, [isMobile, sessionDomain]);

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileDomain, setMobileDomain] = useState<DomainName>(activeDomain);

  useEffect(() => {
    setMobileDomain(activeDomain);
  }, [activeDomain]);

  useEffect(() => {
    if (!isMobile) setMobileDrawerOpen(false);
  }, [isMobile]);

  useEffect(() => {
    setMobileDrawerOpen(false);
  }, [activeNav]);

  const mobileNav: MobileNavId =
    activeNav === 'workspace' || activeNav === 'notes' || activeNav === 'research' || activeNav === 'usage'
      ? activeNav
      : 'workspace';

  const mobileDomains = useMemo<DomainName[]>(() => {
    const seen = new Set<DomainName>();
    for (const p of projects) {
      if (p.domain) seen.add(p.domain);
    }
    for (const session of sessions) {
      if (session.workspace_mode === 'directory' && session.project_domain) seen.add(session.project_domain);
    }
    seen.add(activeDomain);
    seen.add('EXTRAS');
    return Array.from(seen);
  }, [projects, sessions, activeDomain]);

  const mobileSessionAttention = useMemo<Record<string, MobileSessionAttention>>(() => {
    const out: Record<string, MobileSessionAttention> = {};
    for (const [sid, att] of Object.entries(sessionAttention)) {
      out[sid] = {
        error: Boolean(att?.error),
        waiting: Boolean(att?.blocked),
        terminated: Boolean(att?.terminated),
        working: Boolean(att?.working || att?.waiting),
      };
    }
    return out;
  }, [sessionAttention]);

  const workspaceAttentionDot = useMemo<string | null>(() => {
    let hasBlocked = false;
    let hasWorking = false;
    for (const att of Object.values(sessionAttention)) {
      if (att?.error) return t.red;
      if (att?.blocked || att?.terminated) hasBlocked = true;
      if (att?.working || att?.waiting) hasWorking = true;
    }
    if (hasBlocked) return t.yellow;
    if (hasWorking) return t.blue;
    return null;
  }, [sessionAttention, t.red, t.yellow, t.blue]);

  const activeSessionDot = useMemo<{ color: string | null; pulse: boolean }>(() => {
    const att = activeSessionId ? sessionAttention[activeSessionId] : undefined;
    if (att?.error) return { color: t.red, pulse: false };
    if (att?.blocked) return { color: t.yellow, pulse: true };
    if (att?.terminated) return { color: t.yellow, pulse: false };
    if (att?.working || att?.waiting) return { color: t.blue, pulse: true };
    return { color: null, pulse: false };
  }, [activeSessionId, sessionAttention, t.red, t.yellow, t.blue]);

  const selectedResearchTopic = useMemo(
    () => (selectedResearchTopicId ? researchTopics.find((tp) => tp.id === selectedResearchTopicId) || null : null),
    [researchTopics, selectedResearchTopicId]
  );

  const agentNotice = activeNav === 'workspace' && !workspaceProject && activeSession && (
    <>
      <TerminatedLeadNotice agents={agents.filter(a => a.session_id === activeSession.id)} onRestart={handleRestartAgent} />
      {sessionLocation?.type === 'ssh' && (
        <SshAgentNotice agents={agents.filter(a => a.session_id === activeSession.id)} onRestart={handleRestartAgent} />
      )}
    </>
  );

  return (
    <PluginProvider runtime={runtime}>
    <WikiJobsContext.Provider value={sessionWikiJobs}>
    {isMobile ? (
      <div
        className="h-full w-full overflow-hidden flex flex-col text-sm relative"
        style={{ backgroundColor: t.bgMain, color: t.textPrimary, height: mobileVh ? `${mobileVh}px` : undefined }}
      >
        {mobileNav === 'workspace' && (
          <MobileHeader
            title={activeSession?.title || activeProject?.name || 'Workspace'}
            subtitle={activeLocationLabel || null}
            statusDotColor={activeSessionDot.color}
            statusPulse={activeSessionDot.pulse}
            onMenuClick={() => setMobileDrawerOpen(true)}
            menuAriaLabel="Open sessions"
            menuAttentionDot={workspaceAttentionDot}
            onTitleClick={() => setMobileDrawerOpen(true)}
            rightActions={
              <>
                <button
                  type="button"
                  onClick={() => openNewSessionModal()}
                  aria-label="New session"
                  className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                  style={{ color: t.textPrimary }}
                >
                  <Plus size={19} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={lockNow}
                  aria-label="Lock screen"
                  className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                  style={{ color: t.textSecondary }}
                >
                  <Lock size={17} strokeWidth={1.8} />
                </button>
              </>
            }
            t={t}
          />
        )}

        {mobileNav === 'research' && (
          <MobileHeader
            title={selectedResearchTopic?.title || 'Ephemeral Research'}
            subtitle={selectedResearchTopic ? 'Saved topic' : 'Scratchpad'}
            onMenuClick={() => setMobileDrawerOpen(true)}
            menuAriaLabel="Open research topics"
            onTitleClick={() => setMobileDrawerOpen(true)}
            rightActions={
              <>
                <button
                  type="button"
                  onClick={handleNewEphemeralResearch}
                  aria-label="New ephemeral research"
                  className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                  style={{ color: t.textPrimary }}
                >
                  <Plus size={19} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={lockNow}
                  aria-label="Lock screen"
                  className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                  style={{ color: t.textSecondary }}
                >
                  <Lock size={17} strokeWidth={1.8} />
                </button>
              </>
            }
            t={t}
          />
        )}

        {mobileNav === 'usage' && (
          <MobileHeader
            title="Usage Monitor"
            subtitle="All providers"
            rightActions={
              <button
                type="button"
                onClick={lockNow}
                aria-label="Lock screen"
                className="w-10 h-10 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                style={{ color: t.textSecondary }}
              >
                <Lock size={17} strokeWidth={1.8} />
              </button>
            }
            t={t}
          />
        )}

        <main className="flex-1 min-h-0 flex flex-col overflow-hidden relative" style={{ backgroundColor: t.bgMain }}>
          {agentNotice}
          {mobileNav === 'workspace' && bootState === 'error' && (
            <div className="flex-1 flex items-center justify-center p-4" style={{ backgroundColor: t.bgMain }}>
              <div
                role="alert"
                className="max-w-md w-full rounded-xl p-5 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.red}55` }}
              >
                <div className="flex items-center gap-2 font-semibold" style={{ color: t.red }}>
                  <AlertTriangle className="w-4 h-4" /> Could not reach the Niu-Heimar Hub
                </div>
                <p className="text-xs font-mono break-words" style={{ color: t.textSecondary }}>{bootError}</p>
                <p className="text-xs" style={{ color: t.textMuted }}>
                  Check that the hub is running (npm run dev:hub) and that HUB_HOST/HUB_PORT match the web proxy.
                </p>
                <button
                  type="button"
                  onClick={() => void loadBootstrap()}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                  style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Retry
                </button>
              </div>
            </div>
          )}

          {mobileNav === 'workspace' && bootState !== 'error' && workspaceProject && (
            <div
              role="status"
              className="flex-1 flex items-center justify-center p-6 text-center"
              style={{ backgroundColor: t.bgMain }}
            >
              <div className="max-w-sm space-y-3">
                <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                  No session yet for {workspaceProject.name}
                </div>
                <p className="text-xs" style={{ color: t.textMuted }}>
                  Start a session to work in this workspace.
                </p>
                <button
                  type="button"
                  onClick={() => openNewSessionModal(workspaceProject.id)}
                  className="px-3 py-2 rounded-lg text-xs font-semibold"
                  style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                >
                  + New session
                </button>
              </div>
            </div>
          )}

          {mobileNav === 'workspace' && bootState !== 'error' && !workspaceProject && (
            <TerminalSendContext.Provider value={(code) => void handleSendToTerminal(code)}>
              <div className="flex-1 min-h-0 flex flex-col" style={{ backgroundColor: t.bgChrome }}>
                {activeSessionId && (
                  <SessionMcpBar
                    pendingOnly
                    sessionId={activeSessionId}
                    domain={activeDomain}
                    state={sessionMcpState}
                    mcpServers={mcpServers}
                    onStateChange={setSessionMcpState}
                    onRefresh={() => loadSessionMcps(activeSessionId)}
                    notify={notify}
                    t={t}
                  />
                )}
                <HerdrPtyGrid
                  sendStatusText={promptSendStatus?.sessionId === activeSessionId ? promptSendStatus.text : null}
                  isMobile={true}
                  hidePanelToggles
                  onApproveBlock={handleApproveBlock}
                  agents={agents}
                  sessionId={activeSessionId}
                  sessionTitle={activeSession?.title || ''}
                  workspacePath={activeSession?.worktree_path || activeProject?.path}
                  transcriptsByKey={transcriptsByKey}
                  leadPromptDraft={leadPromptDraft}
                  onLeadPromptChange={setPromptValue}
                  onSendToAgent={sendPanePrompt}
                  onInterruptAgent={handleInterruptAgent}
                  skills={skillsForActiveDomain}
                  routing={routing}
                  slashCommands={allPaletteCommands}
                  fontSize={fontSize}
                  fontFamily={activeFontStack}
                  paneGaps={paneGaps}
                  leadMode="stream"
                  onPromptReady={focusAdePrompt ? () => setFocusAdePrompt(false) : undefined}
                  blockedPrompts={Object.values(blockedPromptsByKey).filter(
                    (p) => p.sessionId === activeSessionId
                  )}
                  blockedResolutionsByHerdrId={Object.entries(blockedResolutionsByKey).reduce<
                    Record<string, BlockedResolutionRecord[]>
                  >((acc, [k, v]) => {
                    const prefix = `${activeSessionId}:`;
                    if (k.startsWith(prefix)) acc[k.slice(prefix.length)] = v;
                    return acc;
                  }, {})}
                  onSelectBlockedOption={handleSelectBlockedOption}
                  pluginCards={sessionPluginCards}
                  onPinPluginCard={(card, placement) =>
                    setPluginCardPlacement({ pluginId: card.pluginId, sessionId: card.sessionId }, card.card.id, placement)
                  }
                  onDismissPluginCard={(card) =>
                    removePluginCard({ pluginId: card.pluginId, sessionId: card.sessionId }, card.card.id)
                  }
                  queuedAttachments={
                    pendingPluginAttachments?.sessionId === activeSessionId ? pendingPluginAttachments : null
                  }
                  onQueuedAttachmentsConsumed={(seq) =>
                    setPendingPluginAttachments((prev) => (prev?.seq === seq ? null : prev))
                  }
                  leadFooter={
                    <div
                      className="relative px-3 py-0.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 select-none text-[11px] font-mono"
                      style={{ color: t.textSecondary }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {(() => {
                          const branchLabel =
                            activeLocationLabel || 'workspace';
                          return (
                            <>
                              <span
                                className="inline-flex items-center gap-1.5 truncate max-w-[160px]"
                                title={activeSession?.worktree_path || branchLabel}
                              >
                                <GitBranch className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
                                <span className="truncate">{branchLabel}</span>
                              </span>
                              {remoteDirectory && <span className="shrink-0" title="Agents run on the hub and access this directory over SSH. Codex is unavailable.">Hub → SSH</span>}
                              {leadAgent && (() => {
                                const leadKey = `${activeSessionId}:${leadAgent.herdr_id}`;
                                const blocks = transcriptsByKey[leadKey] || [];
                                const transcriptChars = blocks.reduce((acc, b) => {
                                  let n = (b.text || '').length;
                                  if (b.activities) {
                                    for (const a of b.activities) {
                                      if (a.kind === 'text') continue;
                                      n += (a.label?.length || 0) + (a.target?.length || 0) + (a.detail?.length || 0);
                                    }
                                  }
                                  return acc + n;
                                }, 0);
                                const dbTokens = (leadAgent.tokens_in || 0) + (leadAgent.tokens_out || 0);
                                const usedTokens = Math.max(dbTokens, Math.ceil(transcriptChars / 4));
                                const maxTokens = getModelContextWindow(leadAgent.provider, leadAgent.model);
                                const rawPct = maxTokens > 0 ? (usedTokens / maxTokens) * 100 : 0;
                                const pct = Math.min(100, Math.round(rawPct));
                                const ctxLabel = usedTokens > 0 && pct === 0 ? '<1%' : `${pct}%`;
                                const ctxColor =
                                  pct >= 85 ? t.red : pct >= 60 ? t.yellow : t.textMuted;
                                return (
                                  <>
                                    <span className="h-3 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
                                    <span
                                      className="inline-flex items-center gap-1 text-[10.5px] font-mono shrink-0 tabular-nums"
                                      style={{ color: ctxColor }}
                                      title={`Estimated context: ~${formatCompactTokens(usedTokens)} / ${formatCompactTokens(maxTokens)} tokens (${rawPct.toFixed(1)}%)`}
                                    >
                                      <span>{ctxLabel} ctx</span>
                                    </span>
                                  </>
                                );
                              })()}
                            </>
                          );
                        })()}
                      </div>

                      {leadAgent && (() => {
                        const { primaryLead, secondaryLead } = resolveLeadTargets(routing);
                        const modeColor =
                          permissionMode === 'auto'
                            ? t.green
                            : permissionMode === 'accept-edits'
                              ? t.cyan
                              : permissionMode === 'plan'
                                ? t.purple
                                : t.textMuted;
                        return (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <select
                              value={permissionMode}
                              onChange={(e) =>
                                void handlePermissionModeChange(
                                  e.target.value as 'ask' | 'accept-edits' | 'plan' | 'auto'
                                )
                              }
                              title="Orchestrator permission mode (Ask · Accept Edits · Plan · Auto)"
                              aria-label="Orchestrator permission mode"
                              className="h-6 rounded-md px-2 text-[11px] font-medium font-mono leading-none cursor-pointer transition-colors hover:opacity-90"
                              style={{
                                backgroundColor: permissionMode === 'ask' ? t.bgElevated : `${modeColor}22`,
                                color: modeColor,
                                border: 'none',
                              }}
                            >
                              <option value="ask" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Ask
                              </option>
                              <option value="accept-edits" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Edits
                              </option>
                              <option value="plan" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Plan
                              </option>
                              <option value="auto" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Auto
                              </option>
                            </select>
                            <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
                            <LeadModelSelector
                              isMobile
                              domain={activeDomain}
                              currentProvider={leadAgent.provider}
                              currentModel={leadAgent.model}
                              herdrId={leadAgent.herdr_id}
                              primaryLead={primaryLead}
                              secondaryLead={secondaryLead}
                              remoteDirectory={remoteDirectory}
                              providers={providers}
                              onSelect={(prov, mod) => void handleSwitchOrchestrator(prov, mod)}
                              t={t}
                            />
                          </div>
                        );
                      })()}
                    </div>
                  }
                  activeHerdrId={currentAgent?.herdr_id || activeHerdrId}
                  onFocusAgent={(hid) => {
                    setActiveHerdrId(hid);
                    setSelectedNodeId(hid);
                  }}
                  onSpawnClick={() => setSpawnModalOpen(true)}
                  onRestartAgent={(hid) => void handleRestartAgent(hid)}
                  onCloseAgent={(hid) => void handleCloseAgent(hid)}
                  diffOpen={false}
                  diffStats={chatDiffStats}
                  onToggleDiff={() => {}}
                  leadLoadState={activeSessionId ? leadLoadState : 'idle'}
                  t={t}
                />
              </div>
            </TerminalSendContext.Provider>
          )}

          {mobileNav === 'notes' && (
            <Suspense fallback={<ViewLoading t={t} />}>
              <MobileNotesView
                activeDomain={activeDomain}
                sessionId={notesSessionId}
                sessions={vaultSessions}
                target={notesTarget}
                onTargetHandled={() => setNotesTarget(null)}
                onLock={lockNow}
                notify={notify}
                fontSize={fontSize}
                t={t}
              />
            </Suspense>
          )}

          {mobileNav === 'research' && (
            <Suspense fallback={<ViewLoading t={t} />}>
              <ResearchView
                isMobile={true}
                topics={researchTopics}
                selectedTopicId={selectedResearchTopicId}
                ephemeralDraft={ephemeralResearchDraft}
                onEphemeralDraftChange={setEphemeralResearchDraft}
                onClearEphemeral={handleClearEphemeralResearch}
                onSaveEphemeral={handleSaveEphemeralResearch}
                onSelectTopic={(id) => setSelectedResearchTopicId(id)}
                onSelectEphemeral={() => setSelectedResearchTopicId(null)}
                onReloadTopics={loadResearchTopics}
                onDeleteTopic={(tp) => void handleDeleteResearchTopic(tp)}
                onToggleArchiveTopic={handleToggleArchiveResearchTopic}
                onRefreshTopic={handleRefreshResearchTopic}
                onCancelRefresh={handleCancelResearchRefresh}
                refreshingTopicIds={researchRefreshingIds}
                topicRefreshSeq={researchTopicRefreshSeq}
                pendingPrompt={pendingResearchPrompt}
                onPendingPromptHandled={(seq) =>
                  setPendingResearchPrompt((cur) => (cur && cur.seq === seq ? null : cur))
                }
                onDispatchResearchCommand={dispatchResearchCommand}
                providers={providers}
                routing={routing}
                leftOpen={mobileDrawerOpen}
                onOpenLeft={() => setMobileDrawerOpen(true)}
                onOpenProviders={() => notify('Configure providers on desktop')}
                onOpenRouting={() => notify('Configure agent routing on desktop')}
                domain={activeDomain}
                automations={automations}
                onOpenAutomation={(id) => {
                  setSelectedAutomationId(id);
                  setActiveNav('automation');
                }}
                onNotify={flashPill}
                fontSize={fontSize}
                t={t}
              />
            </Suspense>
          )}

          {mobileNav === 'usage' && (
            <Suspense fallback={<ViewLoading t={t} />}>
              <UsageView
                isMobile={true}
                sessions={sessions}
                agents={agents}
                skills={skills}
                notes={vaultNotes}
                t={t}
              />
            </Suspense>
          )}
        </main>

        <MobileNavBar
          activeNav={mobileNav}
          onSelect={(nav) => {
            setMobileDrawerOpen(false);
            setSettingsOpen(false);
            setMcpMenuOpen(false);
            setActiveNav(nav);
            if (nav === 'workspace') setActiveView('chat');
          }}
          workspaceAttentionDot={workspaceAttentionDot}
          hidden={keyboardOpen}
          t={t}
        />

        {mobileNav === 'workspace' && (
          <MobileDrawer
            open={mobileDrawerOpen}
            title="Sessions"
            onClose={() => setMobileDrawerOpen(false)}
            t={t}
          >
            <Suspense fallback={<ViewLoading t={t} />}>
              <MobileSessionsList
                machines={machines}
                domains={mobileDomains}
                activeDomain={mobileDomain}
                onSelectDomain={setMobileDomain}
                projects={projects}
                sessions={sessions}
                activeSessionId={activeSessionId || null}
                sessionAttention={mobileSessionAttention}
                onSelectSession={(sessionId) => {
                  void selectSession(sessionId);
                  setActiveView('chat');
                  setMobileDrawerOpen(false);
                }}
                onNewSession={(projectId) => {
                  setMobileDrawerOpen(false);
                  openNewSessionModal(
                    projectId ?? projects.find((p) => p.domain === mobileDomain)?.id ?? ''
                  );
                }}
                t={t}
              />
            </Suspense>
          </MobileDrawer>
        )}

        {mobileNav === 'research' && (
          <MobileDrawer
            open={mobileDrawerOpen}
            title="Research Topics"
            onClose={() => setMobileDrawerOpen(false)}
            t={t}
          >
            <div className="p-2">
              <ResearchTopicsSidebar
                topics={researchTopics}
                selectedTopicId={selectedResearchTopicId}
                ephemeralMessageCount={ephemeralResearchDraft.messages.length}
                ephemeralTitle={ephemeralResearchDraft.draftTitle}
                ephemeralProvider={ephemeralResearchTarget?.provider ?? ''}
                ephemeralModel={ephemeralResearchTarget?.model ?? ''}
                refreshingTopicIds={researchRefreshingIds}
                onSelectEphemeral={() => {
                  setSelectedResearchTopicId(null);
                  setMobileDrawerOpen(false);
                }}
                onNewEphemeral={() => {
                  handleNewEphemeralResearch();
                  setMobileDrawerOpen(false);
                }}
                onSaveEphemeral={() => void handleSaveEphemeralResearch()}
                onClearEphemeral={handleClearEphemeralResearch}
                onSelectTopic={(id) => {
                  setSelectedResearchTopicId(id);
                  setMobileDrawerOpen(false);
                }}
                onRefreshTopic={(id) => void handleRefreshResearchTopic(id)}
                onTogglePin={(tp) => void handleTogglePinResearchTopic(tp)}
                onRenameTopic={handleRenameResearchTopic}
                onToggleArchive={(tp) => void handleToggleArchiveResearchTopic(tp)}
                onDeleteTopic={(tp) => void handleDeleteResearchTopic(tp)}
                onNotify={flashPill}
                t={t}
              />
            </div>
          </MobileDrawer>
        )}

        <ToastStack
          toasts={visibleToasts}
          onDismiss={dismissToast}
          positionClassName="fixed bottom-16 right-3 left-3"
          t={t}
        />

        {confirmDialog}

        {onboardingOpen && (
          <Suspense fallback={null}>
            <OnboardingModal
              providers={providers}
              routing={routing}
              worktreeByDefault={worktreeByDefault}
              onComplete={handleCompleteOnboarding}
              onSkip={handleSkipOnboarding}
              providerActions={providerActions}
              t={t}
            />
          </Suspense>
        )}

        {newSessionModalProjectId !== null && (
          <NewSessionModal
            projects={projects}
            machines={machines} sessions={sessions} machineStatus={machineStatus}
            initialMachineId={newSessionMachineId}
            initialProjectId={newSessionModalProjectId}
            worktreeByDefault={worktreeByDefault}
            routing={routing}
            providers={providers}
            mcpServers={mcpServers}
            busy={newSessionBusy}
            error={newSessionError}
            onCancel={() => {
              setNewSessionModalProjectId(null);
              setNewSessionError(null);
            }}
            onCreate={(payload) => void handleCreateSession(payload)}
            t={t}
          />
        )}

        {skillMcpPrompt && (
          <SkillMcpConfirmModal
            skillSlug={skillMcpPrompt.skillSlug}
            requests={sessionMcpState.pending.filter((r) =>
              skillMcpPrompt.requestIds.length > 0
                ? skillMcpPrompt.requestIds.includes(r.id)
                : skillMcpPrompt.missingIds.length > 0
                  ? skillMcpPrompt.missingIds.includes(r.connection_id)
                  : r.source === 'skill' && r.requested_by === skillMcpPrompt.skillSlug
            )}
            missingIds={skillMcpPrompt.missingIds}
            requestIds={skillMcpPrompt.requestIds}
            mcpServers={mcpServers}
            busy={skillMcpBusy}
            error={skillMcpError}
            onConfirm={() => void handleDecideSkillMcp('confirm')}
            onDecline={() => void handleDecideSkillMcp('decline')}
            onDismiss={() => {
              cancelSkillConfirmation();
              setSkillMcpError(null);
            }}
            t={t}
          />
        )}
      </div>
    ) : (
    <div
      className="h-full w-full overflow-hidden flex flex-col text-sm relative"
      style={{ backgroundColor: t.bgMain, color: t.textPrimary }}
    >
      <div className="flex-1 min-h-0 w-full flex overflow-hidden relative">
      {/* Far-Left Activity Bar */}
      <aside
        ref={floatInsetRef.left}
        className="w-12 shrink-0 flex flex-col items-center justify-between py-2.5 z-50 overflow-y-auto [scrollbar-width:none]"
        style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.border}` }}
      >
        <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
          {[
            { id: 'workspace' as const, icon: Code2, label: 'Workspace' },
            { id: 'notes' as const, icon: BookOpen, label: 'Notes & Proposals Vault', badge: pendingProposalsCount },
            { id: 'pty' as const, icon: LayoutGrid, label: 'PTY' },
            { id: 'research' as const, icon: FlaskConical, label: 'Research' },
            { id: 'skills' as const, icon: Sparkles, label: 'Skills' },
            {
              id: 'automation' as const,
              icon: Workflow,
              label: 'Automation',
              badge: automationUnreadFailures,
              badgeColor: t.red,
              pulsingDot: hasRunningAutomation,
            },
            { id: 'providers' as const, icon: Cpu, label: 'Providers' },
            { id: 'routing' as const, icon: Route, label: 'Agent Routing' },
          ].map((item) => {
            const Icon = item.icon;
            const active = !settingsOpen && !mcpMenuOpen && activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onMouseEnter={item.id === 'notes' ? preloadNotes : undefined}
                onFocus={item.id === 'notes' ? preloadNotes : undefined}
                onClick={() => {
                  setSettingsOpen(false);
                  setMcpMenuOpen(false);
                  // Coming back to Workspace in a non-ADE view: offer ADE (every time, unless muted).
                  if (
                    item.id === 'workspace' &&
                    activeNav !== 'workspace' &&
                    activeView !== 'chat' &&
                    bootState === 'ready' &&
                    !adeMuted
                  ) {
                    showAdeSuggestion('nav');
                  }
                  setActiveNav(item.id);
                }}
                title={item.label}
                aria-label={item.label}
                className="w-9 h-9 rounded-lg flex items-center justify-center relative transition-colors"
                style={{
                  backgroundColor: active ? t.bgElevated : 'transparent',
                  color: active ? t.blue : t.textSecondary,
                }}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r" style={{ backgroundColor: t.blue }} />
                )}
                <Icon className="w-4 h-4" />
                {item.pulsingDot && (
                  <span
                    className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full animate-pulse"
                    style={{ backgroundColor: t.blue }}
                  />
                )}
                {item.badge && item.badge > 0 ? (
                  <span
                    className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full text-[9px] font-bold flex items-center justify-center"
                    style={{ backgroundColor: item.badgeColor || t.purple, color: getAccentTextColor(t) }}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}

          {/* MCP Quick Toggle Shortcut (right after Agent Routing) */}
          {(() => {
            const failedChecks = (healthReport?.checks || []).filter(
              (c) => c.status === 'fail' && /\bmcp\b/i.test(`${c.category} ${c.name}`)
            );
            const hasMcpFailure = failedChecks.length > 0 || Object.keys(mcpFailedIds).length > 0;
            return (
              <button
                type="button"
                data-mcp-quick-menu
                onClick={() => {
                  setSettingsOpen(false);
                  setMcpMenuOpen((o) => !o);
                }}
                aria-pressed={mcpMenuOpen}
                title={
                  hasMcpFailure
                    ? 'MCP Connections — connection failure detected'
                    : `MCP Connections (${mcpServers.filter((m) => m.enabled).length}/${mcpServers.length} enabled)`
                }
                className="w-9 h-9 rounded-lg flex items-center justify-center relative transition-colors"
                style={{
                  backgroundColor: mcpMenuOpen ? t.bgElevated : 'transparent',
                  color: mcpMenuOpen ? t.cyan : t.textSecondary,
                }}
              >
                {mcpMenuOpen && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r" style={{ backgroundColor: t.cyan }} />
                )}
                <Network className="w-4 h-4" />
                {hasMcpFailure && (
                  <span
                    className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
                    style={{ backgroundColor: t.red }}
                  />
                )}
              </button>
            );
          })()}

          {/* Plugins page */}
          {(() => {
            const pluginsOpen = !settingsOpen && !mcpMenuOpen && activeNav === 'plugins';
            return (
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setMcpMenuOpen(false);
                  setActiveNav('plugins');
                }}
                aria-pressed={pluginsOpen}
                title="Plugins"
                aria-label="Plugins"
                className="w-9 h-9 rounded-lg flex items-center justify-center relative transition-colors"
                style={{
                  backgroundColor: pluginsOpen ? t.bgElevated : 'transparent',
                  color: pluginsOpen ? t.cyan : t.textSecondary,
                }}
              >
                {pluginsOpen && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r" style={{ backgroundColor: t.cyan }} />
                )}
                <Plug className="w-4 h-4" />
              </button>
            );
          })()}

          {[
            { id: 'usage' as const, icon: BarChart3, label: 'Usage Monitor' },
          ].map((item) => {
            const Icon = item.icon;
            const active = !settingsOpen && !mcpMenuOpen && activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setMcpMenuOpen(false);
                  setActiveNav(item.id);
                }}
                title={item.label}
                className="w-9 h-9 rounded-lg flex items-center justify-center relative transition-colors"
                style={{
                  backgroundColor: active ? t.bgElevated : 'transparent',
                  color: active ? t.blue : t.textSecondary,
                }}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r" style={{ backgroundColor: t.blue }} />
                )}
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
        </div>

        <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={lockNow}
          title="Lock now (Ctrl/Cmd+Shift+L)"
          aria-label="Lock now"
          className="w-9 h-9 rounded-lg flex items-center justify-center niu-hover-surface transition-colors"
          style={{ color: t.textSecondary }}
        >
          <Lock className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            setMcpMenuOpen(false);
            setSettingsTab('look');
            setSettingsOpen((open) => !open);
          }}
          aria-pressed={settingsOpen}
          title={
            settingsOpen
              ? 'Close Settings'
              : healthReport?.summary
                ? `Settings (${healthReport.status}: ${healthReport.summary.ok} ok, ${healthReport.summary.warn} warn, ${healthReport.summary.fail} fail)`
                : 'Settings'
          }
          className="w-9 h-9 rounded-lg flex items-center justify-center relative transition-colors"
          style={{
            backgroundColor: settingsOpen ? t.bgElevated : 'transparent',
            color: settingsOpen ? t.blue : t.textSecondary,
          }}
        >
          {settingsOpen && (
            <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r" style={{ backgroundColor: t.blue }} />
          )}
          <Settings className="w-4 h-4" />
          {healthReport && healthReport.status !== 'healthy' && (
            <span
              className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
              style={{ backgroundColor: healthReport.status === 'unhealthy' ? t.red : t.yellow }}
            />
          )}
        </button>
        </div>
      </aside>

      {/* Quick MCP Enable/Disable Popover (anchored beside MCP icon in Activity Bar) */}
      {mcpMenuOpen && (
        <div
          data-mcp-quick-menu
          role="dialog"
          aria-label="MCP Connections"
          className="fixed left-14 top-48 z-50 w-72 rounded-2xl shadow-2xl overflow-hidden"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div
            className="px-3.5 py-2.5 flex items-center justify-between gap-2"
            style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
          >
            <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: t.textPrimary }}>
              <Network className="w-3.5 h-3.5" style={{ color: t.cyan }} />
              <span>MCP Connections</span>
            </div>
            <span className="text-[10.5px]" style={{ color: t.textMuted }}>
              {mcpServers.filter((m) => m.enabled).length}/{mcpServers.length} on
            </span>
          </div>

          <div className="max-h-72 overflow-y-auto p-2 space-y-1">
            {mcpServers.length === 0 && (
              <div className="px-2 py-4 text-center text-[11px]" style={{ color: t.textMuted }}>
                No MCP connections configured
              </div>
            )}
            {mcpServers.map((mcp) => {
              const busy = mcpToggleBusyId === mcp.id;
              return (
                <div
                  key={mcp.id}
                  className="px-2.5 py-2 rounded-xl flex items-center justify-between gap-2.5 transition-colors niu-hover-surface"
                  style={{ backgroundColor: t.bgMain }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px]">
                      <span
                        className="font-semibold truncate"
                        style={{ color: mcp.enabled ? t.textPrimary : t.textMuted }}
                      >
                        {mcp.name}
                      </span>
                      <span
                        className="text-[9.5px] shrink-0"
                        style={{ color: mcp.workAllowed ? t.green : t.yellow }}
                      >
                        {mcp.workAllowed ? 'WORK' : 'no-WORK'}
                      </span>
                    </div>
                    {mcpFailedIds[mcp.id] && (
                      <div role="alert" className="text-[11px] break-words" style={{ color: t.red }}>
                        {mcpFailedIds[mcp.id]}
                      </div>
                    )}
                    {mcp.description && (
                      <div className="text-[10px] truncate" style={{ color: t.textMuted }}>
                        {mcp.description}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mcp.enabled}
                    aria-label={`Toggle ${mcp.name}`}
                    disabled={busy}
                    onClick={() => void handleToggleMcp(mcp.id, !mcp.enabled)}
                    className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center disabled:opacity-40"
                    style={{
                      backgroundColor: mcp.enabled ? t.green : t.bgElevated,
                      justifyContent: mcp.enabled ? 'flex-end' : 'flex-start',
                    }}
                  >
                    <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
                  </button>
                </div>
              );
            })}
          </div>

          <McpAddForm onAdded={setMcpServers} t={t} />
        </div>
      )}

      {/* Secondary Activity Bar Views */}
      {(notesVisited || activeNav === 'notes') && (
        <div className={activeNav === 'notes' ? 'flex-1 min-h-0 flex' : 'hidden'}>
          <Suspense fallback={<ViewLoading t={t} />}>
            <NotesVaultView
              active={activeNav === 'notes'}
              sessions={vaultSessions}
              activeDomain={activeDomain}
              sessionId={notesSessionId}
              projectId={activeProject?.id}
              target={notesTarget}
              onTargetHandled={() => setNotesTarget(null)}
              onInsertReference={insertIntoPrompt}
              onOpenProposalSession={openProposalSession}
              onOpenInstructions={activeProject ? () => openProjectInstructions(activeProject) : undefined}
              notify={notify}
              sidebarToasts={
                <ToastStack
                  toasts={visibleToasts}
                  onDismiss={dismissToast}
                  positionClassName="absolute bottom-4 right-4"
                  animate
                  t={t}
                />
              }
              t={t}
            />
          </Suspense>
        </div>
      )}

      <Suspense fallback={<ViewLoading t={t} />}>
      {activeNav === 'plugins' && (
        <Suspense fallback={<ViewLoading t={t} />}>
          <PluginsView t={t} />
        </Suspense>
      )}

      {activeNav === 'skills' && (
        <SkillsView
          skills={skills}
          mcpServers={[...mcpServers, ...mcpBuiltins.map(b => ({
            id: b.id, name: b.id, workAllowed: b.domains.includes('WORK'),
          }))]}
          roleKeys={routing ? Object.keys(routing.roles) : ['planner', 'ui-design', 'implementer-complex', 'implementer-medium', 'implementer-low', 'reviewer', 'tester', 'doc-writer']}
          syncStatus={skillsSync}
          onSyncStatusChange={setSkillsSync}
          onReloadSkills={loadSkills}
          onRunSkillInChat={(sk) => {
            setActiveNav('workspace');
            setActiveView('chat');
            setPromptValue(`${sk.slug} `);
          }}
          onOpenGitSettings={() => {
            setSettingsTab('worktrees');
            setSettingsOpen(true);
          }}
          onNotify={flashPill}
          t={t}
        />
      )}

      {activeNav === 'automation' && (
        <AutomationView
          selectedAutomationId={selectedAutomationId}
          onSelectAutomationId={setSelectedAutomationId}
          projects={projects}
          sessions={sessions}
          skills={skills}
          researchTopics={researchTopics}
          roleKeys={routing ? Object.keys(routing.roles) : ['planner', 'ui-design', 'implementer-complex', 'implementer-medium', 'implementer-low', 'reviewer', 'tester', 'doc-writer']}
          providers={providers}
          refreshSeq={automationRefreshSeq}
          liveStepUpdates={automationLiveSteps}
          onAutomationsChanged={() => void loadAutomations()}
          onOpenNoteInVault={(noteId) => openNotesView({ noteId })}
          onOpenResearchTopic={(topicId) => {
            setSelectedResearchTopicId(topicId);
            setActiveNav('research');
          }}
          onOpenSession={(sessionId) => {
            selectSession(sessionId);
            setActiveNav('workspace');
          }}
          onNotify={(msg, kind) => notify(msg, kind === 'error' ? 'error' : 'info')}
          t={t}
        />
      )}

      {activeNav === 'routing' && routing && (
        <RoutingView
          routing={routing}
          providers={providers}
          onProvidersChange={setProviders}
          onChange={saveRouting}
          t={t}
        />
      )}

      {activeNav === 'usage' && (
        <UsageView sessions={sessions} agents={agents} skills={skills} notes={vaultNotes} t={t} />
      )}

      {activeNav === 'providers' && (
        <ProvidersView
          providers={providers}
          defaultLead={routing?.defaultOrchestrator}
          onOpenOnboarding={() => {
            setOnboardingOpen(true);
            void handleRecheckProviders();
          }}
          {...providerActions}
          t={t}
        />
      )}
      </Suspense>

      {activeNav === 'pty' && (
        <div className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          {leftOpen && (
            <PtySidebar
              pty={pty}
              onCollapse={() => setLeftOpen(false)}
              onRequestNewSession={() => ptyCommandsRef.current?.newSession()}
              onNotify={notify}
              t={t}
            />
          )}
          <Suspense fallback={<ViewLoading t={t} />}>
            <PtyView
              pty={pty}
              fontSize={fontSize}
              fontFamily={activeFontStack}
              paneGaps={paneGaps}
              leftOpen={leftOpen}
              onOpenSidebar={() => setLeftOpen(true)}
              onLeavePage={() => setActiveNav('workspace')}
              onNotify={notify}
              commandRef={ptyCommandsRef}
              pendingCommand={pendingPtyCommand}
              onPendingCommandHandled={() => setPendingPtyCommand(null)}
              paletteOpen={paletteOpen}
              quakeOpen={quakeOpen}
              t={t}
            />
          </Suspense>
        </div>
      )}

      {activeNav === 'tmux' && (
        <div className="flex-1 min-w-0 min-h-0 overflow-hidden px-3 py-2" style={{ backgroundColor: t.bgPty }}>
          <XtermPane
            wsPath="/ws/tmux"
            fontSize={fontSize}
            fontFamily={activeFontStack}
            theme={getXtermTheme(t, { cursor: t.blue })}
            autoFocus
          />
        </div>
      )}

      {/* Primary Workspace & Research Views (Shared Left Sidebar) */}
      {(activeNav === 'workspace' || activeNav === 'research') && (
        <div className="flex-1 flex min-w-0 overflow-hidden">
          {leftOpen && (
            <aside
              className="w-64 shrink-0 flex flex-col overflow-hidden select-none"
              style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.borderSubtle}` }}
            >
              {/* Top Search / Command Palette pill + Sidebar collapse toggle (matches reference) */}
              <div className="h-11 px-2.5 flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setPaletteOpen(true);
                    setPaletteMode('commands');
                    setPaletteQuery('');
                  }}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg flex items-center gap-2 text-xs transition-colors niu-hover-surface"
                  style={{
                    backgroundColor: t.bgElevated,
                    border: `1px solid ${t.borderSubtle}`,
                    color: t.textSecondary,
                  }}
                  title="Command palette (Ctrl+Space)"
                  aria-label="Command palette (Ctrl+Space)"
                >
                  <Command className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  <span className="text-[11px] shrink-0" style={{ color: t.textMuted }}>
                    Ctrl+Space
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setLeftOpen(false)}
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 niu-hover-surface transition-colors"
                  style={{ color: t.textSecondary }}
                  title="Hide sidebar"
                  aria-label="Hide sidebar"
                >
                  <PanelLeft className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5">
                {activeNav === 'research' ? (
                  <>
                    {(needsYouItems.length > 0 || titleAlert) && (
                      <div>
                        <div className="px-1.5 mb-2 flex items-center justify-between">
                          <span
                            className="text-[10.5px] font-semibold uppercase tracking-wider flex items-center gap-1.5"
                            style={{ color: t.textMuted }}
                          >
                            ATTENTION NEEDED
                            <span
                              className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold"
                              style={{ backgroundColor: `${t.yellow}26`, color: t.yellow }}
                            >
                              {needsYouItems.length + (titleAlert ? 1 : 0)}
                            </span>
                          </span>
                        </div>
                        <div className="space-y-1">
                          {titleAlert && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveNav('workspace');
                                setActiveView('chat');
                                if (leadAgent?.herdr_id) {
                                  setActiveHerdrId(leadAgent.herdr_id);
                                  setSelectedNodeId(leadAgent.herdr_id);
                                  setPtyFocusRequest((prev) => ({
                                    herdrId: leadAgent.herdr_id,
                                    seq: (prev?.seq ?? 0) + 1,
                                  }));
                                }
                                setTitleAlert(null);
                              }}
                              className="w-full p-2 rounded-lg text-left space-y-0.5 transition-colors hover:opacity-90"
                              style={{
                                backgroundColor: `${t.yellow}18`,
                                border: `1px solid ${t.yellow}44`,
                              }}
                            >
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: t.yellow }}>
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span className="truncate">{titleAlert}</span>
                              </div>
                            </button>
                          )}
                          {needsYouItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                setActiveNav('workspace');
                                if (item.sessionId && item.sessionId !== activeSessionId) {
                                  selectSession(item.sessionId);
                                }
                                if (item.herdrId) {
                                  setActiveHerdrId(item.herdrId);
                                  setSelectedNodeId(item.herdrId);
                                  setPtyFocusRequest((prev) => ({
                                    herdrId: item.herdrId,
                                    seq: (prev?.seq ?? 0) + 1,
                                  }));
                                }
                                setActiveView('chat');
                              }}
                              className="w-full p-2 rounded-lg text-left space-y-1 transition-colors niu-hover-surface"
                              style={{
                                backgroundColor: `${t.yellow}14`,
                                border: `1px solid ${t.yellow}44`,
                              }}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <AlertTriangle className="w-3 h-3 shrink-0" style={{ color: t.yellow }} />
                                <span className="text-[11.5px] font-medium truncate" style={{ color: t.textPrimary }}>
                                  {item.label}
                                </span>
                                <span className="text-[10px] ml-auto shrink-0" style={{ color: t.textMuted }}>
                                  {item.herdrId}
                                </span>
                              </div>
                              <div className="text-[10.5px] truncate" style={{ color: t.yellow }}>
                                {item.detail}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <ResearchTopicsSidebar
                      topics={researchTopics}
                      selectedTopicId={selectedResearchTopicId}
                      ephemeralMessageCount={ephemeralResearchDraft.messages.length}
                      ephemeralTitle={ephemeralResearchDraft.draftTitle}
                      ephemeralProvider={ephemeralResearchTarget?.provider ?? ''}
                      ephemeralModel={ephemeralResearchTarget?.model ?? ''}
                      refreshingTopicIds={researchRefreshingIds}
                      onSelectEphemeral={() => setSelectedResearchTopicId(null)}
                      onNewEphemeral={handleNewEphemeralResearch}
                      onSaveEphemeral={() => void handleSaveEphemeralResearch()}
                      onClearEphemeral={handleClearEphemeralResearch}
                      onSelectTopic={(id) => setSelectedResearchTopicId(id)}
                      onRefreshTopic={(id) => void handleRefreshResearchTopic(id)}
                      onTogglePin={(tp) => void handleTogglePinResearchTopic(tp)}
                      onRenameTopic={handleRenameResearchTopic}
                      onToggleArchive={(tp) => void handleToggleArchiveResearchTopic(tp)}
                      onDeleteTopic={(tp) => void handleDeleteResearchTopic(tp)}
                      onNotify={flashPill}
                      t={t}
                    />
                  </>
                ) : (
                  <>
                {/* Spaces section */}
                <div>
                  <div className="px-1.5 mb-2 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setSpacesCollapsed((c) => !c)}
                      className="flex items-center gap-1 text-[11px] font-medium hover:opacity-80"
                      style={{ color: t.textMuted }}
                      aria-expanded={!spacesCollapsed}
                    >
                      {spacesCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      <span>Spaces</span>
                    </button>
                    <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => void refreshSpaces()}
                      disabled={refreshingSpaces}
                      className="p-1 rounded niu-hover-surface transition-colors disabled:opacity-60"
                      style={{ color: t.textMuted }}
                      title="Refresh spaces"
                      aria-label="Refresh spaces"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingSpaces ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsTab('machines');
                        setSettingsOpenAddMachine(true);
                        setSettingsOpen(true);
                      }}
                      className="p-1 rounded niu-hover-surface transition-colors"
                      style={{ color: t.textMuted }}
                      title="Add remote SSH machine"
                      aria-label="Add remote SSH machine"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    </div>
                  </div>
                  {!spacesCollapsed && (
                  <div className="space-y-1.5">
                    {machines.map((m) => {
                      const isCollapsed = Boolean(collapsedMachines[m.id]);
                      return (
                        <div key={m.id} className="space-y-0.5">
                          <div className="px-1.5 py-1 rounded-md flex items-center justify-between gap-1 text-[11.5px] niu-hover-surface">
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedMachines((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                              }
                              className="flex-1 min-w-0 flex items-center gap-2 text-left"
                              style={{ color: t.textSecondary }}
                            >
                              {m.type === 'ssh' ? (
                                <Server className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                              ) : (
                                <Monitor className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                              )}
                              <span className="truncate font-medium">{m.name}</span>
                            </button>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setProjectPickerMachine(m)}
                                className="p-0.5 rounded hover:opacity-80"
                                style={{ color: t.textMuted }}
                                title={`Select projects on ${m.name}`}
                                aria-label={`Select projects on ${m.name}`}
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                              {(() => {
                                const st = machineStatus[m.id];
                                const isLocal = m.type === 'local';
                                const isOnline = isLocal ? true : st ? st.online : null;
                                const glyph =
                                  isOnline === true
                                    ? '\u{F0318}' // nf-md-lan_connect
                                    : isOnline === false
                                      ? '\u{F0319}' // nf-md-lan_disconnect
                                      : '\u{F031A}'; // nf-md-lan_pending
                                const color =
                                  isOnline === true
                                    ? t.green
                                    : isOnline === false
                                      ? t.red
                                      : t.yellow;
                                const statusText =
                                  isOnline === true
                                    ? `Online (${isLocal ? 'Local' : `SSH${st?.latencyMs != null ? ` · ${st.latencyMs}ms` : ''}`})`
                                    : isOnline === false
                                      ? `Offline (${st?.error || 'SSH unreachable'})`
                                      : 'Checking connection…';
                                return (
                                  <button
                                    type="button"
                                    disabled={checkingMachines}
                                    onClick={() => void refreshMachineStatus(true)}
                                    className="px-0.5 text-[13px] leading-none font-mono shrink-0 hover:opacity-80 disabled:opacity-60"
                                    style={{ color }}
                                    title={`${statusText} · Click to re-check`}
                                    aria-label={`${m.name}: ${statusText}`}
                                  >
                                    {glyph}
                                  </button>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={() =>
                                  setCollapsedMachines((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                                }
                                className="p-0.5 rounded hover:opacity-80"
                                style={{ color: t.textMuted }}
                                aria-label={isCollapsed ? `Expand ${m.name}` : `Collapse ${m.name}`}
                              >
                                {isCollapsed ? (
                                  <ChevronRight className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          </div>

                          {!isCollapsed && (
                            <div className="pl-2.5 space-y-0.5">
                              {m.domains.map((dom) => {
                                const domainColor =
                                  dom.name === 'WORK' ? t.yellow : dom.name === 'EXTRAS' ? t.purple : t.cyan;
                                return dom.projects.map((p) => {
                                  const isSpaceMenuTarget = spaceMenu?.projectId === p.id;
                                  return (
                                  <div
                                    key={p.id}
                                    onContextMenu={(e) => openSpaceContextMenu(e, p.id)}
                                    className="group flex items-center justify-between gap-1 rounded-md"
                                    style={{
                                      outline: isSpaceMenuTarget ? `1.5px dotted ${t.blue}` : undefined,
                                      outlineOffset: isSpaceMenuTarget ? -1 : undefined,
                                    }}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const s = activeSessions.find((x) => x.project_id === p.id);
                                        if (s) {
                                          selectSession(s.id, { source: 'user' });
                                        } else {
                                          setWorkspaceProjectId(p.id);
                                          setRightOpen(true);
                                        }
                                      }}
                                      className="flex-1 min-w-0 px-2 py-1 rounded-md text-left text-[11.5px] truncate flex items-center gap-2 niu-hover-surface transition-colors"
                                      style={{
                                        backgroundColor: p.id === activeProject?.id ? t.bgElevated : 'transparent',
                                        color: p.id === activeProject?.id ? t.textPrimary : t.textSecondary,
                                      }}
                                      title={`${dom.name} · ${p.name}`}
                                    >
                                      <ProjectBadge name={p.name} color={domainColor} />
                                      <span className="truncate">{p.name}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openNewSessionModal(p.id)}
                                      className="p-1 rounded opacity-0 group-hover:opacity-100 hover:opacity-80 transition-opacity"
                                      style={{ color: t.textMuted }}
                                      title={`New worktree session on ${p.name}`}
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  </div>
                                  );
                                });
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  )}
                </div>

                {/* ATTENTION NEEDED section */}
                <div>
                  <div className="px-1.5 mb-2 flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: t.textMuted }}>
                      ATTENTION NEEDED
                      {(needsYouItems.length > 0 || titleAlert) && (
                        <span
                          className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold"
                          style={{ backgroundColor: `${t.yellow}26`, color: t.yellow }}
                        >
                          {needsYouItems.length + (titleAlert ? 1 : 0)}
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="space-y-1">
                    {titleAlert && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveView('chat');
                          if (leadAgent?.herdr_id) {
                            setActiveHerdrId(leadAgent.herdr_id);
                            setSelectedNodeId(leadAgent.herdr_id);
                            setPtyFocusRequest((prev) => ({
                              herdrId: leadAgent.herdr_id,
                              seq: (prev?.seq ?? 0) + 1,
                            }));
                          }
                          setTitleAlert(null);
                        }}
                        className="w-full p-2 rounded-lg text-left space-y-0.5 transition-colors hover:opacity-90"
                        style={{
                          backgroundColor: `${t.yellow}18`,
                          border: `1px solid ${t.yellow}44`,
                        }}
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: t.yellow }}>
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span className="truncate">{titleAlert}</span>
                        </div>
                      </button>
                    )}

                    {needsYouItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (item.sessionId && item.sessionId !== activeSessionId) {
                            selectSession(item.sessionId);
                          }
                          if (item.herdrId) {
                            setActiveHerdrId(item.herdrId);
                            setSelectedNodeId(item.herdrId);
                            setPtyFocusRequest((prev) => ({
                              herdrId: item.herdrId,
                              seq: (prev?.seq ?? 0) + 1,
                            }));
                          }
                          setActiveView('chat');
                        }}
                        className="w-full p-2 rounded-lg text-left space-y-1 transition-colors niu-hover-surface"
                        style={{
                          backgroundColor: `${t.yellow}14`,
                          border: `1px solid ${t.yellow}44`,
                        }}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <AlertTriangle className="w-3 h-3 shrink-0" style={{ color: t.yellow }} />
                          <span className="text-[11.5px] font-medium truncate" style={{ color: t.textPrimary }}>
                            {item.label}
                          </span>
                          <span className="text-[10px] ml-auto shrink-0" style={{ color: t.textMuted }}>
                            {item.herdrId}
                          </span>
                        </div>
                        <div className="text-[10.5px] truncate" style={{ color: t.yellow }}>
                          {item.detail}
                        </div>
                      </button>
                    ))}

                    {needsYouItems.length === 0 && !titleAlert && (
                      <div className="px-2 py-2 text-[11px]" style={{ color: t.textMuted }}>
                        No agents waiting for input
                      </div>
                    )}
                  </div>

                  {/* Active Sessions section in Left Sidebar */}
                  <div className="mt-4">
                    <div className="px-1.5 mb-1.5 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setSessionsCollapsed((c) => !c)}
                        className="flex items-center gap-1 text-[11px] font-medium hover:opacity-80"
                        style={{ color: t.textMuted }}
                        aria-expanded={!sessionsCollapsed}
                      >
                        {sessionsCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        <span>Sessions ({tabSessions.filter((s) => s.status !== 'archived').length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openNewSessionModal()}
                        className="p-1 rounded niu-hover-surface transition-colors"
                        style={{ color: t.textMuted }}
                        title={
                          activeProject
                            ? `New session in ${activeProject.name} (${activeProject.domain})`
                            : 'New session'
                        }
                        aria-label={
                          activeProject ? `New session in ${activeProject.name}` : 'New session'
                        }
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {!sessionsCollapsed && (
                    <div className="space-y-0.5">
                      {tabSessions
                        .filter((s) => s.status !== 'archived')
                        .map((s) => {
                          const isAct = s.id === activeSessionId;
                          const recentDoneTs = recentDoneBySession[s.id] || 0;
                          const dot = sessionDot(sessionAttention[s.id], {
                            error: isAct && agents.some(isUnackedError),
                            blocked: Object.values(blockedAgentsByKey).some((a) => a.session_id === s.id),
                            running: Object.keys(activeRunsByKey).some((k) => k.startsWith(`${s.id}:`)) ||
                              (isAct && leadAgent?.status === 'working'),
                            recentDone: recentDoneTs > 0 && Date.now() - recentDoneTs < RECENT_DONE_MS,
                          });
                          const proj = projectForSession(s, projects, machines);
                          const iconProvider: ProviderId =
                            (isAct && leadAgent?.provider) ||
                            s.lead_provider ||
                            routing?.defaultOrchestrator?.provider ||
                            'claude';
                          const iconModel =
                            (isAct && leadAgent?.model) ||
                            s.lead_model ||
                            routing?.defaultOrchestrator?.model ||
                            'default';
                          const dotColor = dot.color && t[dot.color];
                          const statusLabel = dot.label;
                          const vcsBadge = vcsBadgesBySession[s.id];
                          const activeAt = s.last_active_at || s.updated_at;
                          const relTime = formatRelativeShort(activeAt);
                          const isMenuTarget = sessionMenu?.sessionId === s.id;
                          return (
                            <div
                              key={s.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => selectSession(s.id, { source: 'user' })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  selectSession(s.id, { source: 'user' });
                                }
                              }}
                              onContextMenu={(e) => openSessionContextMenu(e, s.id)}
                              title={
                                s.workspace_mode === 'directory' ? s.worktree_path || s.title : getSessionBrief(s) ||
                                `${s.title}${proj ? ` (${proj.domain} · ${proj.name})` : ''} · ${statusLabel}`
                              }
                              className="group rounded-lg flex items-center gap-2 px-2 py-1.5 transition-colors niu-hover-surface cursor-pointer text-left"
                              style={{
                                backgroundColor: isAct ? t.bgElevated : 'transparent',
                                color: isAct ? t.textPrimary : t.textSecondary,
                                outline: isMenuTarget ? `1.5px dotted ${t.blue}` : undefined,
                                outlineOffset: isMenuTarget ? -1 : undefined,
                              }}
                            >
                              <ProviderIcon
                                provider={iconProvider}
                                model={iconModel}
                                role="orchestrator"
                                size={13}
                                t={t}
                              />
                              <div className="min-w-0 flex-1 leading-tight">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="text-[11.5px] font-mono font-medium truncate">
                                    {s.id}
                                  </span>
                                  <SessionCheckoutIcon session={s} projectPath={proj?.path} />
                                  {vcsBadge?.actionNeeded && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        selectSession(s.id);
                                        setActiveNav('workspace');
                                        setActiveView('git');
                                      }}
                                      title={`Git action needed: ${vcsBadge.reason} (Click to open Git view)`}
                                      aria-label={`Git action needed: ${vcsBadge.reason}`}
                                      className="p-0.5 rounded shrink-0 transition-colors niu-hover-surface"
                                      style={{ color: vcsBadge.priority === 'high' ? t.yellow : t.cyan }}
                                    >
                                      <GitBranch className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                                <div className="text-[10px] truncate" style={{ color: t.textMuted }}>
                                  {s.workspace_mode === 'directory' ? directoryLabel(s, machines) : proj?.name || s.title.replace(/^Session\s*·?\s*/i, '')}
                                </div>
                                {getSessionBrief(s) && (
                                  <div className="text-[10px] truncate italic" style={{ color: t.textMuted }}>
                                    {getSessionBrief(s)}
                                  </div>
                                )}
                              </div>
                              <div className="shrink-0 flex items-center gap-1.5">
                                {relTime && (
                                  <span
                                    className="text-[9.5px] font-mono tabular-nums text-right"
                                    style={{ color: t.textMuted }}
                                  >
                                    <LiveText read={() => formatRelativeShort(activeAt)} />
                                  </span>
                                )}
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    dot.pulse ? 'animate-pulse' : ''
                                  }`}
                                  style={{ backgroundColor: dotColor || 'transparent' }}
                                  title={dotColor ? statusLabel : undefined}
                                />
                              </div>
                            </div>
                          );
                        })}
                    </div>
                    )}
                  </div>

                  {archivedSessions.length > 0 && (
                    <div className="mt-4">
                      <button
                        type="button"
                        onClick={() => setArchivedOpen((o) => !o)}
                        className="w-full px-1.5 py-1 flex items-center justify-between text-[10.5px] font-medium rounded niu-hover-surface"
                        style={{ color: t.textMuted }}
                        aria-expanded={archivedOpen}
                      >
                        <span className="flex items-center gap-1">
                          {archivedOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                          Archived ({archivedSessions.length})
                        </span>
                      </button>
                      {archivedOpen && (
                        <div className="mt-1 space-y-1">
                          {archivedSessions.map((s) => {
                            const proj = projectForSession(s, projects, machines);
                            const isAct = s.id === activeSessionId;
                            const isMenuTarget = sessionMenu?.sessionId === s.id;
                            const busy = sessionActionBusyId === s.id;
                            return (
                              <div
                                key={s.id}
                                onContextMenu={(e) => openSessionContextMenu(e, s.id)}
                                className="group rounded-lg flex items-center gap-1 px-2 py-1 opacity-75 hover:opacity-100 transition-opacity"
                                style={{
                                  backgroundColor: isAct ? t.bgElevated : 'transparent',
                                  outline: isMenuTarget ? `1.5px dotted ${t.blue}` : undefined,
                                  outlineOffset: isMenuTarget ? -1 : undefined,
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => selectSession(s.id, { source: 'user' })}
                                  className="flex-1 min-w-0 text-left flex items-center gap-1.5"
                                  title={s.workspace_mode === 'directory' ? s.worktree_path || s.title : getSessionBrief(s) || s.title}
                                >
                                  <SessionCheckoutIcon session={s} projectPath={proj?.path} />
                                  <Archive className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
                                  <span className="min-w-0 flex-1 leading-tight">
                                    <span className="block text-[11px] truncate" style={{ color: t.textSecondary }}>
                                      {s.workspace_mode === 'directory' ? directoryLabel(s, machines) : s.title}
                                    </span>
                                    {getSessionBrief(s) && (
                                      <span className="block text-[10px] truncate italic" style={{ color: t.textMuted }}>
                                        {getSessionBrief(s)}
                                      </span>
                                    )}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleArchiveSession(s, false)}
                                  className="p-1 rounded niu-hover-surface disabled:opacity-40"
                                  style={{ color: t.green }}
                                  title="Restore session"
                                >
                                  <ArchiveRestore className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => openDeleteSessionModal(s)}
                                  className="p-1 rounded niu-hover-surface disabled:opacity-40"
                                  style={{ color: t.red }}
                                  title="Delete session"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                  </>
                )}
              </div>
            </aside>
          )}

          {spaceMenu && (() => {
            const target = projects.find((x) => x.id === spaceMenu.projectId);
            if (!target) return null;
            const existingSession = activeSessions.find((x) => x.project_id === target.id);
            return (
              <div
                data-space-context-menu
                role="menu"
                className="fixed w-48 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                style={{
                  top: spaceMenu.top,
                  left: spaceMenu.left,
                  backgroundColor: t.bgElevated,
                  border: `1px solid ${t.border}`,
                }}
              >
                <div
                  className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider truncate"
                  style={{ color: t.textMuted }}
                >
                  {target.name}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSpaceMenu(null);
                    openNewSessionModal(target.id);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textPrimary }}
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                  <span>New Session</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSpaceMenu(null);
                    if (existingSession) {
                      selectSession(existingSession.id, { source: 'user' });
                    } else {
                      setWorkspaceProjectId(target.id);
                      setActiveNav('workspace');
                      setRightOpen(true);
                    }
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textSecondary }}
                >
                  <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
                  <span>{existingSession ? 'Open latest session' : 'Browse files & notes'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSpaceMenu(null);
                    openProjectInstructions(target);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                  style={{ color: t.textSecondary }}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
                  <span>Project instructions</span>
                </button>
              </div>
            );
          })()}

          {activeNav === 'research' && (
            <Suspense fallback={<ViewLoading t={t} />}>
              <ResearchView
                topics={researchTopics}
                selectedTopicId={selectedResearchTopicId}
                ephemeralDraft={ephemeralResearchDraft}
                onEphemeralDraftChange={setEphemeralResearchDraft}
                onClearEphemeral={handleClearEphemeralResearch}
                onSaveEphemeral={handleSaveEphemeralResearch}
                onSelectTopic={(id) => setSelectedResearchTopicId(id)}
                onSelectEphemeral={() => setSelectedResearchTopicId(null)}
                onReloadTopics={loadResearchTopics}
                onDeleteTopic={(tp) => void handleDeleteResearchTopic(tp)}
                onToggleArchiveTopic={handleToggleArchiveResearchTopic}
                onRefreshTopic={handleRefreshResearchTopic}
                onCancelRefresh={handleCancelResearchRefresh}
                refreshingTopicIds={researchRefreshingIds}
                topicRefreshSeq={researchTopicRefreshSeq}
                pendingPrompt={pendingResearchPrompt}
                onPendingPromptHandled={(seq) =>
                  setPendingResearchPrompt((cur) => (cur && cur.seq === seq ? null : cur))
                }
                onDispatchResearchCommand={dispatchResearchCommand}
                providers={providers}
                routing={routing}
                leftOpen={leftOpen}
                onOpenLeft={() => setLeftOpen(true)}
                onOpenProviders={() => setActiveNav('providers')}
                onOpenRouting={() => setActiveNav('routing')}
                domain={activeDomain}
                automations={automations}
                onOpenAutomation={(id) => {
                  setSelectedAutomationId(id);
                  setActiveNav('automation');
                }}
                onOpenVaultNote={(noteId) => openNotesView({ noteId })}
                onNotify={flashPill}
                fontSize={fontSize}
                t={t}
              />
            </Suspense>
          )}

          {/* Center Pane */}
          {activeNav === 'workspace' && (
          <>
          <main data-app-main className="relative flex-1 flex flex-col min-w-0 overflow-hidden" style={{ backgroundColor: t.bgMain }}>
            {agentNotice}
            {activeSessionId && !workspaceProject && bootState !== 'error' && (
              <SessionMcpBar
                pendingOnly
                sessionId={activeSessionId}
                domain={activeDomain}
                state={sessionMcpState}
                mcpServers={mcpServers}
                onStateChange={setSessionMcpState}
                onRefresh={() => loadSessionMcps(activeSessionId)}
                notify={notify}
                t={t}
              />
            )}
            {workspaceProject && (
              <div
                role="status"
                className="absolute inset-0 z-30 flex items-center justify-center p-6 text-center"
                style={{ backgroundColor: t.bgMain }}
              >
                <div className="max-w-sm space-y-3">
                  <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                    No session yet for {workspaceProject.name}
                  </div>
                  <p className="text-xs" style={{ color: t.textMuted }}>
                    Browse its Files and Notes in the right sidebar, or start a session to work in this workspace.
                  </p>
                  <button
                    type="button"
                    onClick={() => openNewSessionModal(workspaceProject.id)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                    style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                  >
                    + New session
                  </button>
                </div>
              </div>
            )}
            {sessionMenu && (() => {
              const target = sessions.find((x) => x.id === sessionMenu.sessionId);
              if (!target) return null;
              const isArchived = target.status === 'archived';
              const busy = sessionActionBusyId === target.id;
              return (
                <div
                  data-session-tab-menu
                  role="menu"
                  className="fixed w-48 rounded-lg shadow-2xl py-1 z-50 text-[11.5px]"
                  style={{
                    top: sessionMenu.top,
                    left: sessionMenu.left,
                    backgroundColor: t.bgElevated,
                    border: `1px solid ${t.border}`,
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSessionMenu(null);
                      openSessionDetails(target.id);
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                    style={{ color: t.textPrimary }}
                  >
                    <Info className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                    <span>Session details</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || summaryBusy}
                    onClick={() => {
                      setSessionMenu(null);
                      setEditSummaryTarget(target);
                      setEditSummaryDraft(target.description || '');
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface disabled:opacity-40"
                    style={{ color: t.textPrimary }}
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
                    <span>Edit summary</span>
                  </button>
                  <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setSessionMenu(null);
                      void handleArchiveSession(target, !isArchived);
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface disabled:opacity-40"
                    style={{ color: t.textPrimary }}
                  >
                    {isArchived ? (
                      <>
                        <ArchiveRestore className="w-3.5 h-3.5 shrink-0" style={{ color: t.green }} />
                        <span>Restore this session</span>
                      </>
                    ) : (
                      <>
                        <Archive className="w-3.5 h-3.5 shrink-0" style={{ color: t.textSecondary }} />
                        <span>Archive this session</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setSessionMenu(null);
                      openDeleteSessionModal(target);
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface disabled:opacity-40"
                    style={{ color: t.red }}
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Delete this session</span>
                  </button>
                </div>
              );
            })()}

            {sessionDetails && (() => {
              const target = sessions.find((x) => x.id === sessionDetails.sessionId);
              if (!target) return null;
              const proj = projects.find((p) => p.id === target.project_id);
              const mcpById = new Map(mcpServers.map((m) => [m.id, m]));
              const rows: Array<[string, string]> = [
                ['ID', target.id],
                ...(target.workspace_mode === 'directory' ? [
                  ['Workspace', 'No workspace'],
                  ['Machine', sessionMachine(target, machines)?.name || (target.machine_target || target.machine_id) + ' (unavailable)'],
                  ['Directory', target.worktree_path || 'Unavailable'],
                  ['Domain', target.project_domain || 'Unknown'],
                  ['Automatic wiki and memory', 'Off'],
                  ...(target.machine_target !== 'local' ? [['Agents', 'Run on the hub and access files over SSH. Codex is unavailable.']] : []),
                ] : [['Project', proj ? `${proj.name} (${proj.domain})` : target.project_id]]) as Array<[string, string]>,
                ['Status', target.status],
                ['Lead', [target.lead_provider, target.lead_model].filter(Boolean).join(' / ') || 'default'],
                ...(target.worktree_branch ? [['Branch', target.worktree_branch] as [string, string]] : []),
                ...(target.workspace_mode !== 'directory' && target.worktree_path ? [['Worktree', target.worktree_path] as [string, string]] : []),
                ['Created', target.created_at],
                ['Last active', target.last_active_at || target.updated_at],
              ];
              return (
                <Modal onClose={() => setSessionDetails(null)} ariaLabel="Session details">
                  <div
                    className="w-full max-w-md max-h-[80vh] overflow-y-auto rounded-xl shadow-2xl p-4 space-y-3 text-[12px]"
                    style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  >
                    <div className="font-semibold text-[13px] break-words">{target.title}</div>
                    {target.description && (
                      <div className="text-[11.5px] break-words" style={{ color: t.textSecondary }}>{target.description}</div>
                    )}
                    <dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1 font-mono text-[11px]">
                      {rows.map(([k, v]) => (
                        <Fragment key={k}>
                          <dt style={{ color: t.textMuted }}>{k}</dt>
                          <dd className="break-all">{v}</dd>
                        </Fragment>
                      ))}
                    </dl>
                    <div>
                      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: t.textMuted }}>
                        <Plug className="w-3 h-3" /> MCP connections
                      </div>
                      {sessionDetails.error ? (
                        <div className="text-[11px]" style={{ color: t.red }}>{sessionDetails.error}</div>
                      ) : !sessionDetails.mcp ? (
                        <div className="text-[11px]" style={{ color: t.textMuted }}>Loading…</div>
                      ) : sessionDetails.mcp.selected.length === 0 ? (
                        <div className="text-[11px]" style={{ color: t.textMuted }}>None</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {sessionDetails.mcp.selected.map((id) => (
                            <span
                              key={id}
                              className="rounded-md px-2 py-0.5 text-[10.5px] font-mono"
                              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
                              title={mcpById.get(id)?.description || id}
                            >
                              {mcpById.get(id)?.name ?? id}
                            </span>
                          ))}
                        </div>
                      )}
                      {(sessionDetails.mcp?.pending.length ?? 0) > 0 && (
                        <div className="mt-1 text-[10.5px]" style={{ color: t.yellow }}>
                          {sessionDetails.mcp!.pending.length} pending request(s):{' '}
                          {sessionDetails.mcp!.pending.map((r) => mcpById.get(r.connection_id)?.name ?? r.connection_id).join(', ')}
                        </div>
                      )}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setSessionDetails(null)}
                        className="px-3 py-1 rounded-lg text-[11.5px] niu-hover-surface"
                        style={{ border: `1px solid ${t.border}`, color: t.textSecondary }}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </Modal>
              );
            })()}

            {activeView === 'chat' && bootState === 'error' && (
              <div className="flex-1 flex items-center justify-center p-6" style={{ backgroundColor: t.bgMain }}>
                <div
                  role="alert"
                  className="max-w-md w-full rounded-xl p-5 space-y-3"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.red}55` }}
                >
                  <div className="flex items-center gap-2 font-semibold" style={{ color: t.red }}>
                    <AlertTriangle className="w-4 h-4" /> Could not reach the Niu-Heimar Hub
                  </div>
                  <p className="text-xs font-mono break-words" style={{ color: t.textSecondary }}>{bootError}</p>
                  <p className="text-xs" style={{ color: t.textMuted }}>
                    Check that the hub is running (npm run dev:hub) and that HUB_HOST/HUB_PORT match the web proxy.
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadBootstrap()}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                    style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry
                  </button>
                </div>
              </div>
            )}

            {activeView === 'chat' && bootState !== 'error' && (
              <TerminalSendContext.Provider value={(code) => void handleSendToTerminal(code)}>
              <div className="flex-1 min-h-0 flex flex-col" style={{ backgroundColor: t.bgChrome }}>
                <HerdrPtyGrid
                  sendStatusText={promptSendStatus?.sessionId === activeSessionId ? promptSendStatus.text : null}
                  hidePanelToggles
                  onApproveBlock={handleApproveBlock}
                  agents={agents}
                  sessionId={activeSessionId}
                  sessionTitle={activeSession?.title || ''}
                  workspacePath={activeSession?.worktree_path || activeProject?.path}
                  transcriptsByKey={transcriptsByKey}
                  leadPromptDraft={leadPromptDraft}
                  onLeadPromptChange={setPromptValue}
                  onSendToAgent={sendPanePrompt}
                  onInterruptAgent={handleInterruptAgent}
                  onOpenPalette={() => {
                    setPaletteOpen(true);
                    setPaletteMode('commands');
                    setPaletteQuery('');
                  }}
                  skills={skillsForActiveDomain}
                  routing={routing}
                  slashCommands={allPaletteCommands}
                  leftOpen={leftOpen}
                  onToggleLeft={() => setLeftOpen((o) => !o)}
                  rightOpen={rightOpen}
                  onToggleRight={() => setRightOpen((o) => !o)}
                  fontSize={fontSize}
                  fontFamily={activeFontStack}
                  paneGaps={paneGaps}
                  ptyFocusRequest={ptyFocusRequest}
                  leadMode="stream"
                  onPromptReady={focusAdePrompt ? () => setFocusAdePrompt(false) : undefined}
                  ptySlots={ptySlots}
                  onUnpinSlot={(slotIdx) =>
                    setPtySlots((prev) => (slotIdx === 0 ? [null, prev[1]] : [prev[0], null]))
                  }
                  onJumpToSubagentPty={(hid) => openAgentInTui(hid)}
                  blockedPrompts={Object.values(blockedPromptsByKey).filter(
                    (p) => p.sessionId === activeSessionId
                  )}
                  blockedResolutionsByHerdrId={Object.entries(blockedResolutionsByKey).reduce<
                    Record<string, BlockedResolutionRecord[]>
                  >((acc, [k, v]) => {
                    const prefix = `${activeSessionId}:`;
                    if (k.startsWith(prefix)) acc[k.slice(prefix.length)] = v;
                    return acc;
                  }, {})}
                  onSelectBlockedOption={handleSelectBlockedOption}
                  pluginCards={sessionPluginCards}
                  onPinPluginCard={(card, placement) =>
                    setPluginCardPlacement({ pluginId: card.pluginId, sessionId: card.sessionId }, card.card.id, placement)
                  }
                  onDismissPluginCard={(card) =>
                    removePluginCard({ pluginId: card.pluginId, sessionId: card.sessionId }, card.card.id)
                  }
                  queuedAttachments={
                    pendingPluginAttachments?.sessionId === activeSessionId ? pendingPluginAttachments : null
                  }
                  onQueuedAttachmentsConsumed={(seq) =>
                    setPendingPluginAttachments((prev) => (prev?.seq === seq ? null : prev))
                  }
                  leadFooter={
                    <div
                      className="px-4 py-0.5 flex items-center justify-between gap-2 select-none text-[11px] font-mono"
                      style={{ color: t.textSecondary }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {(() => {
                          const branchLabel =
                            activeLocationLabel || 'workspace';
                          const editedCount = (gitStatus?.modified || 0) + (gitStatus?.untracked || 0);
                          return (
                            <>
                              <span
                                className="inline-flex items-center gap-1.5 truncate max-w-[220px]"
                                title={activeSession?.worktree_path || branchLabel}
                              >
                                <GitBranch className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
                                <span className="truncate">{branchLabel}</span>
                              </span>
                              {gitStatus && !gitStatus.clean && (
                                <button
                                  type="button"
                                  onClick={() => void switchView('diff')}
                                  className="inline-flex items-center gap-1.5 text-[10.5px] font-mono shrink-0 hover:opacity-80"
                                  title={`${gitStatus.staged} staged · ${editedCount} modified/untracked · +${gitStatus.additions} / -${gitStatus.deletions} lines (click for Diff)`}
                                >
                                  {gitStatus.staged > 0 && (
                                    <span style={{ color: t.green }}>●{gitStatus.staged}</span>
                                  )}
                                  {editedCount > 0 && (
                                    <span style={{ color: t.yellow }}>✎{editedCount}</span>
                                  )}
                                  {gitStatus.additions > 0 && (
                                    <span style={{ color: t.green }}>+{gitStatus.additions}</span>
                                  )}
                                  {gitStatus.deletions > 0 && (
                                    <span style={{ color: t.red }}>-{gitStatus.deletions}</span>
                                  )}
                                </button>
                              )}
                              {remoteDirectory && <span className="shrink-0" title="Agents run on the hub and access this directory over SSH. Codex is unavailable.">Hub → SSH</span>}
                              {leadAgent && (() => {
                                const leadKey = `${activeSessionId}:${leadAgent.herdr_id}`;
                                const blocks = transcriptsByKey[leadKey] || [];
                                const transcriptChars = blocks.reduce((acc, b) => {
                                  let n = (b.text || '').length;
                                  if (b.activities) {
                                    for (const a of b.activities) {
                                      // Commentary is already counted through b.text.
                                      if (a.kind === 'text') continue;
                                      n += (a.label?.length || 0) + (a.target?.length || 0) + (a.detail?.length || 0);
                                    }
                                  }
                                  return acc + n;
                                }, 0);
                                const dbTokens = (leadAgent.tokens_in || 0) + (leadAgent.tokens_out || 0);
                                const usedTokens = Math.max(dbTokens, Math.ceil(transcriptChars / 4));
                                const maxTokens = getModelContextWindow(leadAgent.provider, leadAgent.model);
                                const rawPct = maxTokens > 0 ? (usedTokens / maxTokens) * 100 : 0;
                                const pct = Math.min(100, Math.round(rawPct));
                                const ctxLabel = usedTokens > 0 && pct === 0 ? '<1%' : `${pct}%`;
                                const ctxColor =
                                  pct >= 85 ? t.red : pct >= 60 ? t.yellow : t.textMuted;
                                return (
                                  <>
                                    <span className="h-3 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
                                    <span
                                      className="inline-flex items-center gap-1.5 text-[10.5px] font-mono shrink-0 tabular-nums"
                                      style={{ color: ctxColor }}
                                      title={`Estimated context: ~${formatCompactTokens(usedTokens)} / ${formatCompactTokens(maxTokens)} tokens (${rawPct.toFixed(1)}%)`}
                                    >
                                      <span
                                        className="w-8 h-1.5 rounded-full overflow-hidden shrink-0"
                                        style={{ backgroundColor: `${t.textMuted}28` }}
                                      >
                                        <span
                                          className="block h-full rounded-full transition-all"
                                          style={{
                                            width: `${Math.max(pct, usedTokens > 0 ? 4 : 0)}%`,
                                            backgroundColor: pct >= 85 ? t.red : pct >= 60 ? t.yellow : t.cyan,
                                          }}
                                        />
                                      </span>
                                      <span>{ctxLabel} ctx</span>
                                    </span>
                                  </>
                                );
                              })()}
                            </>
                          );
                        })()}
                      </div>

                      {leadAgent && (() => {
                        const { primaryLead, secondaryLead } = resolveLeadTargets(routing);
                        const modeColor =
                          permissionMode === 'auto'
                            ? t.green
                            : permissionMode === 'accept-edits'
                              ? t.cyan
                              : permissionMode === 'plan'
                                ? t.purple
                                : t.textMuted;
                        return (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <select
                              value={permissionMode}
                              onChange={(e) =>
                                void handlePermissionModeChange(
                                  e.target.value as 'ask' | 'accept-edits' | 'plan' | 'auto'
                                )
                              }
                              title="Orchestrator permission mode (Ask · Accept Edits · Plan · Auto)"
                              aria-label="Orchestrator permission mode"
                              className="h-6 rounded-md px-2 text-[11px] font-medium font-mono leading-none cursor-pointer transition-colors hover:opacity-90"
                              style={{
                                backgroundColor: permissionMode === 'ask' ? t.bgElevated : `${modeColor}22`,
                                color: modeColor,
                                border: 'none',
                              }}
                            >
                              <option value="ask" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Ask
                              </option>
                              <option value="accept-edits" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Edits
                              </option>
                              <option value="plan" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Plan
                              </option>
                              <option value="auto" style={{ backgroundColor: t.bgChrome, color: t.textPrimary }}>
                                Auto
                              </option>
                            </select>
                            <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
                            <LeadModelSelector
                              domain={activeDomain}
                              currentProvider={leadAgent.provider}
                              currentModel={leadAgent.model}
                              herdrId={leadAgent.herdr_id}
                              primaryLead={primaryLead}
                              secondaryLead={secondaryLead}
                              remoteDirectory={remoteDirectory}
                              providers={providers}
                              onSelect={(prov, mod) => void handleSwitchOrchestrator(prov, mod)}
                              t={t}
                            />
                          </div>
                        );
                      })()}
                    </div>
                  }
                  activeHerdrId={currentAgent?.herdr_id || activeHerdrId}
                  onFocusAgent={(hid) => {
                    setActiveHerdrId(hid);
                    setSelectedNodeId(hid);
                  }}
                  onSpawnClick={() => setSpawnModalOpen(true)}
                  onRestartAgent={(hid) => void handleRestartAgent(hid)}
                  onCloseAgent={(hid) => void handleCloseAgent(hid)}
                  diffOpen={chatDiffOpen}
                  diffStats={chatDiffStats}
                  onToggleDiff={() => setChatDiffOpen((v) => !v)}
                  leadLoadState={activeSessionId ? leadLoadState : 'idle'}
                  diffDrawer={
                    <LiveSessionDiffDrawer
                      diffText={diffText}
                      loading={chatDiffLoading}
                      error={fullDiffError}
                      onRefresh={() => void loadDiff(activeSessionId, false)}
                      onOpenFullDiff={() => {
                        setChatDiffOpen(false);
                        void switchView('diff');
                      }}
                      onClose={() => setChatDiffOpen(false)}
                      t={t}
                    />
                  }
                  t={t}
                />
              </div>
              </TerminalSendContext.Provider>
            )}

            {activeView === 'tui' && bootState !== 'error' && (
              <TuiView
                agents={agents}
                hasSession={Boolean(activeSessionId)}
                leadLoadState={activeSessionId ? leadLoadState : 'idle'}
                layout={tuiLayout}
                onLayoutChange={setTuiLayout}
                paneState={activeTuiPaneState}
                onPaneStateChange={updateActiveTuiState}
                activeHerdrId={currentAgent?.herdr_id || ''}
                onFocusAgent={(hid) => {
                  setActiveHerdrId(hid);
                  setSelectedNodeId(hid);
                  setPtyFocusRequest((prev) => ({ herdrId: hid, seq: (prev?.seq ?? 0) + 1 }));
                }}
                focusRequest={ptyFocusRequest}
                onRestartAgent={(hid) => void handleRestartAgent(hid)}
                onKillAgent={(hid) => void handleCloseAgent(hid)}
                onSpawnClick={() => setSpawnModalOpen(true)}
                fontSize={fontSize}
                fontFamily={activeFontStack}
                paneGaps={paneGaps}
                t={t}
              />
            )}

            <Suspense fallback={<ViewLoading t={t} />}>
            {activeView === 'diff' && (
              <DiffView
                key={activeSessionId}
                diffText={diffText}
                sessionId={activeSessionId}
                worktreeBranch={activeSession?.worktree_branch}
                leadAgent={diffLead}
                leadBusy={diffLeadBusy}
                leadLoadState={leadLoadState}
                diffStaleHint={diffStaleHint}
                isMobile={isMobile}
                feedbackPending={diffSends.has(activeSessionId)}
                onSendFeedback={sendDiffFeedback}
                onAttachToPrompt={activeSessionId ? (text) => {
                  if (activeSessionId !== activeSessionIdRef.current) return;
                  promptStore.update((prev) => {
                    const existing = prev.diffDrafts.get(activeSessionId) ?? prev.text;
                    const diffDrafts = new Map(prev.diffDrafts);
                    diffDrafts.set(activeSessionId, existing ? `${existing}\n\n${text}` : text);
                    return { text: prev.diffDrafts.has(activeSessionId) ? prev.text : '', diffDrafts };
                  });
                  setPtyFocusRequest(null);
                  void switchView('chat');
                  setFocusAdePrompt(true);
                } : undefined}
                onJumpToLead={jumpToDiffLead}
                onRefresh={() => loadDiff(activeSessionId, true)}
                loading={fullDiffLoading}
                error={fullDiffError}
                hasWorktree={Boolean(
                  !directorySession && activeSession?.worktree_path && activeSession.worktree_path !== activeProject?.path
                )}
                revealPath={diffReveal?.sessionId === activeSessionId ? diffReveal.path : null}
                onRevealed={clearDiffReveal}
                t={t}
              />
            )}

            {activeView === 'git' && activeSessionId && (
              directorySession && (!gitRepository || gitRepository.error) ? (
                <div className="p-5 text-sm" style={{ color: t.textSecondary }}>
                  {gitRepository?.error || 'Checking repository…'}
                  {gitRepository?.error && <button className="ml-3 underline" onClick={() => setGitRetry(n => n + 1)}>Retry</button>}
                </div>
              ) : <GitVcsPluginPane
                directory={activeSession?.workspace_mode === 'directory'}
                repoRoot={gitRepository?.root}
                sessionId={activeSessionId}
                project={sessionLocation}
                branch={activeSession?.worktree_branch || 'main'}
                onNotify={flashPill}
                onVcsChanged={() => void refreshVcsBadges()}
                onGitStage={() => void runGitStage()}
                t={t}
              />
            )}
            </Suspense>
            <ToastStack
              toasts={visibleToasts}
              onDismiss={dismissToast}
              positionClassName={
                activeView === 'chat'
                  ? 'absolute bottom-40 right-8'
                  : activeView === 'diff'
                    ? 'absolute bottom-28 right-8'
                    : 'absolute bottom-14 right-8'
              }
              t={t}
            />
            {adeSuggestion && (
              <AdeSuggestionPill
                key={adeSuggestion.seq}
                viewLabel={VIEW_TABS.find((v) => v.id === adeSuggestion.view)?.label ?? adeSuggestion.view}
                showMuteAction={canOfferAdeMute()}
                onAccept={acceptAdeSuggestion}
                onDismiss={() => closeAdeSuggestion(true)}
                onExpire={() => closeAdeSuggestion(false)}
                onMute={() => changeAdeMuted(true)}
                t={t}
              />
            )}
          </main>

          {rightOpen && (() => {
            const subWorkers = agents.filter((a) => a.role !== 'orchestrator');
            const resolvedSlots = resolvePtySlotWorkers(subWorkers, ptySlots);
            const resolvedSlotIds: [string | null, string | null] = [
              resolvedSlots.find((s) => s.slotIndex === 0)?.worker.herdr_id || null,
              resolvedSlots.find((s) => s.slotIndex === 1)?.worker.herdr_id || null,
            ];
            return (
              <aside ref={floatInsetRef.right} className="shrink-0 overflow-hidden" style={{ width: RIGHT_SIDEBAR_WIDTH }}>
                <SubAgentsContextPanel
                  sessions={vaultSessions}
                  leadWaiting={sessionAttention[activeSessionId]?.waiting}
                  ptySlots={ptySlots}
                  resolvedSlotIds={resolvedSlotIds}
                  onAssignSlot={(slotIdx, hid) => {
                    setPtySlots((prev) => {
                      if (!hid) return slotIdx === 0 ? [null, prev[1]] : [prev[0], null];
                      if (slotIdx === 0) return [hid, prev[1] === hid ? null : prev[1]];
                      return [prev[0] === hid ? null : prev[0], hid];
                    });
                    if (hid) {
                      setActiveHerdrId(hid);
                      setSelectedNodeId(hid);
                    }
                  }}
                  agents={workspaceProject ? [] : agents}
                  edges={workspaceProject ? [] : edges}
                  selectedNodeId={selectedNodeId}
                  activeHerdrId={currentAgent?.herdr_id || 't1'}
                  onSelectNode={setSelectedNodeId}
                  onFocusAgentTui={(hid) => openAgentInTui(hid)}
                  onSteerAgent={(id, text, attachments) => handleSteerAgent(id, text, false, attachments)}
                  onOpenSpawn={() => setSpawnModalOpen(true)}
                  titleAlert={titleAlert}
                  alertPanel={alert?.panel}
                  onTriggerTitleAlert={(panel, title) => setTitleAlert({ panel, title, session: activeSessionId })}
                  onClearTitleAlert={() => setTitleAlert(null)}
                  onClose={() => setRightOpen(false)}
                  sessionId={panelSessionId}
                  notesSessionId={notesSessionId}
                  notify={notify}
                  filesDirtySeq={filesDirtySeq}
                  mode={panelMode}
                  onModeChange={setPanelMode}
                  domain={activeDomain}
                  projectId={activeProject?.id}
                  onOpenInNotes={(noteId, compare) => openNotesView({ noteId, compare })}
                  onInsertReference={insertIntoPrompt}
                  onOpenProposalSession={openProposalSession}
                  onOpenFile={(path) => {
                    if (activeNav === 'workspace' && activeView === 'diff') setDiffReveal({ sessionId: activeSessionId, path });
                  }}
                  onInsertPath={(path) => {
                    // "@./" marks a file reference, and keeps it distinct from an "@model" mention.
                    const ref = /\s/.test(path) ? `@"./${path}"` : `@./${path}`;
                    setPromptValue((prev) => `${prev}${prev && !/\s$/.test(prev) ? ' ' : ''}${ref} `);
                    setActiveNav('workspace');
                    setActiveView('chat');
                  }}
                  mcpServers={mcpServers}
                  agentMcps={sessionMcpState.agents}
                  t={t}
                />
              </aside>
            );
          })()}
          </>
          )}
        </div>
      )}

      {!isMobile && hasPageNotes && pageNotesOpen && (
        <NotesSidebar
          domain={activeDomain}
          sessionId={notesSessionId || undefined}
          onClose={() => setPageNotesOpen(false)}
          onOpenNote={(noteId) => openNotesView({ noteId })}
          onInsertReference={insertIntoPrompt}
          notify={flashPill}
          t={t}
        />
      )}

      {!isMobile && (
        <NoteWindowLayer activeDomain={activeDomain} sessionId={activeSessionId || undefined} notifyError={notifyError} t={t} fontSize={fontSize} fontFamily={activeFontStack} />
      )}
      <PluginWindowLayer domain={activeDomain} sessionId={activeSessionId || undefined} t={t} />
      {proposalToast && (proposalToast.domain === 'UNASSIGNED' || proposalToast.domain === activeDomain) && (
        <div
          role="status"
          // Bottom left, clear of the right sidebar (Notes tree) and the note window dock.
          className="fixed bottom-14 left-4 z-50 max-w-sm rounded-xl px-3.5 py-2.5 shadow-2xl flex items-center gap-3 font-mono text-xs"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.purple}88`, color: t.textPrimary }}
        >
          <span className="min-w-0 break-words">New proposal: {proposalToast.title}</span>
          <button
            type="button"
            onClick={() => {
              openNotesView({ noteId: proposalToast.id });
              setProposalToast(null);
            }}
            className="underline shrink-0"
            style={{ color: t.purple }}
          >
            Open
          </button>
          <button
            type="button"
            onClick={() => setProposalToast(null)}
            aria-label="Dismiss notification"
            className="shrink-0"
            style={{ color: t.textMuted }}
          >
            ×
          </button>
        </div>
      )}
      <HcPillOverlay
        flights={hcFlights}
        onComplete={(id) => setHcFlights((prev) => prev.filter((f) => f.id !== id))}
        t={t}
      />
      {activeNav !== 'workspace' && activeNav !== 'notes' && (
        <ToastStack toasts={visibleToasts} onDismiss={dismissToast} t={t} />
      )}

      {paletteOpen && (
        <CommandPalette
          mode={paletteMode}
          onModeChange={setPaletteMode}
          domain={activeDomain}
          sessionId={activeSessionId}
          query={paletteQuery}
          onQueryChange={(query) => {
            if (paletteMode === 'commands') {
              // `>` typed into the empty palette is the "Switch to ADE" shortcut.
              if (query === '>') {
                setPaletteOpen(false);
                acceptAdeSuggestion();
                return;
              }
              // `?` opens the assigned Quick Edit bookmark in the floating editor.
              if (query === '?') {
                setPaletteOpen(false);
                openQuickBookmarkedNote();
                return;
              }
              // `*` switches the palette into bookmarks dropdown mode.
              if (query === '*') {
                setPaletteMode('bookmarks');
                setPaletteQuery('');
                return;
              }
              // `#` switches the palette into fuzzy note search mode.
              if (query === '#') {
                setPaletteMode('notes');
                setPaletteQuery('');
                return;
              }
            }
            setPaletteQuery(query);
          }}
          commands={paletteCommands}
          vaultNotes={vaultNotes}
          researchTopics={researchTopics}
          onSelectResearchTopic={(id) => dispatchResearchCommand(id)}
          onStartResearchQuery={(q) => dispatchResearchCommand(q)}
          onOpenNote={(noteId, line) => openNotesView({ noteId, line })}
          onEditNote={openNoteForEditing}
          onClose={() => {
            setPaletteOpen(false);
            setPaletteMode('commands');
            setPaletteQuery('');
          }}
          t={t}
        />
      )}
      {confirmDialog}

      {onboardingOpen && (
        <Suspense fallback={null}>
          <OnboardingModal
            providers={providers}
            routing={routing}
            worktreeByDefault={worktreeByDefault}
            onComplete={handleCompleteOnboarding}
            onSkip={handleSkipOnboarding}
            providerActions={providerActions}
            t={t}
          />
        </Suspense>
      )}

      {newSessionModalProjectId !== null && (
        <NewSessionModal
          projects={projects}
          machines={machines} sessions={sessions} machineStatus={machineStatus}
          initialMachineId={newSessionMachineId}
          initialProjectId={newSessionModalProjectId}
          worktreeByDefault={worktreeByDefault}
          routing={routing}
          providers={providers}
          mcpServers={mcpServers}
          busy={newSessionBusy}
          error={newSessionError}
          onCancel={() => {
            setNewSessionModalProjectId(null);
            setNewSessionError(null);
          }}
          onCreate={(payload) => void handleCreateSession(payload)}
          t={t}
        />
      )}

      {skillMcpPrompt && (
        <SkillMcpConfirmModal
          skillSlug={skillMcpPrompt.skillSlug}
          requests={sessionMcpState.pending.filter((r) =>
            skillMcpPrompt.requestIds.length > 0
              ? skillMcpPrompt.requestIds.includes(r.id)
              : skillMcpPrompt.missingIds.length > 0
                ? skillMcpPrompt.missingIds.includes(r.connection_id)
                : r.source === 'skill' && r.requested_by === skillMcpPrompt.skillSlug
          )}
          missingIds={skillMcpPrompt.missingIds}
          requestIds={skillMcpPrompt.requestIds}
          mcpServers={mcpServers}
          busy={skillMcpBusy}
          error={skillMcpError}
          onConfirm={() => void handleDecideSkillMcp('confirm')}
          onDecline={() => void handleDecideSkillMcp('decline')}
          onDismiss={() => {
            cancelSkillConfirmation();
            setSkillMcpError(null);
          }}
          t={t}
        />
      )}

      {spawnModalOpen && (
        <SpawnModal
          routing={routing}
          role={spawnRole}
          onRoleChange={setSpawnRole}
          task={spawnTask}
          onTaskChange={setSpawnTask}
          onCancel={() => {
            setSpawnModalOpen(false);
            setSpawnError(null);
          }}
          onSpawn={() => void handleSpawnSubagent(spawnRole, spawnTask)}
          busy={spawnBusy}
          error={spawnError}
          t={t}
        />
      )}


      {editSummaryTarget && (
        <Modal
          onClose={() => {
            if (!summaryBusy) setEditSummaryTarget(null);
          }}
          labelledBy="niu-edit-summary-title"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveSessionSummary();
            }}
            className="w-full max-w-lg rounded-xl p-5 space-y-3.5 shadow-2xl"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                id="niu-edit-summary-title"
                className="text-sm font-semibold font-mono"
                style={{ color: t.textPrimary }}
              >
                Session Summary · {editSummaryTarget.id}
              </h2>
              <span className="text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                Shown on hover
              </span>
            </div>

            <textarea
              autoFocus
              rows={4}
              disabled={summaryBusy}
              value={editSummaryDraft}
              onChange={(e) => setEditSummaryDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveSessionSummary();
                }
              }}
              placeholder="Brief summary of what this session is about..."
              className="w-full rounded-lg px-3 py-2.5 text-sm leading-relaxed font-sans resize-y disabled:opacity-50 niu-composer-textarea"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.border}`,
                color: t.textPrimary,
              }}
            />

            <div className="flex items-center justify-end gap-2 pt-1 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={summaryBusy}
                  onClick={() => setEditSummaryTarget(null)}
                  className="px-3 py-1.5 rounded-lg niu-hover-surface disabled:opacity-40"
                  style={{ color: t.textSecondary }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={summaryBusy}
                  className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                >
                  {summaryBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save
                </button>
              </div>
            </div>
          </form>
        </Modal>
      )}

      {deleteSessionTarget && (
        <Modal
          onClose={() => {
            if (!deleteBusy) setDeleteSessionTarget(null);
          }}
          labelledBy="delete-session-modal-title"
        >
          <div
            className="w-full max-w-md rounded-xl shadow-2xl overflow-hidden"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div
              className="px-4 py-3 flex items-center gap-2"
              style={{ borderBottom: `1px solid ${t.border}` }}
            >
              <Trash2 className="w-4 h-4 shrink-0" style={{ color: t.red }} />
              <h2
                id="delete-session-modal-title"
                className="text-sm font-semibold"
                style={{ color: t.textPrimary }}
              >
                Delete Session
              </h2>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <p style={{ color: t.textSecondary }}>
                Permanently delete <strong style={{ color: t.textPrimary }}>{deleteSessionTarget.title}</strong>? Any
                running agent terminals and shell PTYs for this session will be stopped.
              </p>
              {deleteSessionTarget.workspace_mode === 'directory' && (
                <p className="break-all" style={{ color: t.textSecondary }}>The directory and its files will be kept. {deleteSessionTarget.worktree_path}</p>
              )}
              {deleteSessionTarget.workspace_mode !== 'directory' && <>
                <p style={{ color: t.textSecondary }}>Any new activity will be summarized in the project wiki.</p>
                {deleteSummaryError && <p role="alert" style={{ color: t.red }}>{deleteSummaryError}</p>}
                <label className="flex items-center gap-2" style={{ color: t.textPrimary }}>
                  <input type="checkbox" checked={deleteSkipSummary} disabled={deleteBusy}
                    onChange={(e) => setDeleteSkipSummary(e.target.checked)} />
                  Delete without a wiki summary
                </label>
              </>}
              {Boolean(
                deleteSessionTarget.workspace_mode !== 'directory' && deleteSessionTarget.worktree_enabled &&
                  deleteSessionTarget.worktree_path &&
                  deleteSessionTarget.worktree_path.includes('/.worktrees/')
              ) && (
                <label
                  className="flex items-start gap-2 p-2.5 rounded-lg cursor-pointer"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                >
                  <input
                    type="checkbox"
                    checked={deleteRemoveWorktree}
                    onChange={(e) => setDeleteRemoveWorktree(e.target.checked)}
                    disabled={deleteBusy}
                    className="mt-0.5"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium" style={{ color: t.textPrimary }}>
                      Also remove git worktree &amp; branch
                    </span>
                    <span className="block font-mono text-[10.5px]" style={{ color: t.textMuted }}>
                      {deleteSessionTarget.worktree_branch || deleteSessionTarget.worktree_path}
                    </span>
                  </span>
                </label>
              )}
            </div>
            <div
              className="px-4 py-3 flex items-center justify-end gap-2"
              style={{ borderTop: `1px solid ${t.border}`, backgroundColor: t.bgMain }}
            >
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteSessionTarget(null)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium niu-hover-surface disabled:opacity-50"
                style={{ color: t.textSecondary, border: `1px solid ${t.border}` }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDeleteSession()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: t.red, color: '#1b1d24' }}
              >
                {deleteBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Delete Session
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Settings Modal Overlay (click Gear again, Esc, ×, or backdrop to close) */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
          className="fixed top-0 right-0 bottom-0 left-12 z-40 flex items-center justify-center p-4 sm:p-8"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(4px)' }}
        >
          <div
            className="w-full max-w-4xl h-[min(84vh,720px)] rounded-2xl overflow-hidden shadow-2xl flex"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            <Suspense fallback={<ViewLoading t={t} />}>
              <SettingsView
                onRunInTerminal={runDependencyInTerminal}
                activeTab={settingsTab}
                setActiveTab={setSettingsTab}
                sessions={sessions}
                initialAddMachineOpen={settingsOpenAddMachine}
                onClose={() => {
                  setSettingsOpen(false);
                  setSettingsOpenAddMachine(false);
                }}
                machines={machines}
                onWorkspacesChange={(nextMachines, nextProjects) => {
                  setMachines(nextMachines);
                  setProjects(nextProjects);
                }}
                healthReport={healthReport}
                healthBusy={healthBusy}
                healthError={healthError}
                healthOptional={healthOptional}
                setHealthOptional={setHealthOptional}
                onRunHealthcheck={loadHealthcheck}
                onRunHealthcheckFix={runHealthcheckFix}
                worktreeByDefault={worktreeByDefault}
                onWorktreeByDefaultChange={setWorktreeByDefault}
                themeId={themeId}
                onThemeChange={setThemeId}
                fontId={fontId}
                onFontChange={setFontId}
                fontSize={fontSize}
                onFontSizeChange={setFontSize}
                viewScale={viewScale}
                onViewScaleChange={setViewScale}
                paneGaps={paneGaps}
                onPaneGapsChange={setPaneGaps}
                adeSuggestions={!adeMuted}
                onAdeSuggestionsChange={(on) => changeAdeMuted(!on)}
                layout={layout}
                onLayoutChange={setLayout}
                onNotify={flashPill}
                t={t}
              />
            </Suspense>
          </div>
        </div>
      )}

      {projectPickerMachine && (
        <MachineProjectsModal
          machine={projectPickerMachine}
          onClose={() => setProjectPickerMachine(null)}
          onSaved={(nextMachines, nextProjects) => {
            setMachines(nextMachines);
            setProjects(nextProjects);
            flashPill(`Updated projects on ${projectPickerMachine.name}`);
          }}
          t={t}
        />
      )}

      <QuakeTerminalDrawer
        key={dependencyRun?.id ?? 'session'}
        initialCommand={dependencyCommand}
        open={quakeOpen}
        onClose={() => setQuakeOpen(false)}
        sessionId={dependencyCommand ? 'Updates' : activeSessionId}
        branchName={dependencyCommand ? 'Hub' : activeLocationLabel}
        worktreePath={dependencyCommand ? null : activeSession?.worktree_path || activeProject?.path}
        fontSize={fontSize}
        fontFamily={activeFontStack}
        focusSeq={quakeFocusSeq}
        onSendSelectionToChat={(text) => {
          const snippet = `\`\`\`\n${text}\n\`\`\``;
          setPromptValue((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${snippet}` : snippet));
          setQuakeOpen(false);
          setActiveNav('workspace');
          void switchView('chat');
          flashPill('Sent selection to ADE prompt');
        }}
        onOpenPtyPage={openPtyPage}
        onNotify={(msg, kind) => notify(msg, kind)}
        onConnChange={setQuakeConn}
        t={t}
      />

      <ModernTooltip />
      </div>
      {wikiLog && wikiLog.domain === activeDomain && (
        <WikiLogWindow target={wikiLog} onClose={() => setWikiLog(null)} t={t} />
      )}
      {instructionsTarget && instructionsTarget.domain === activeDomain && (
        <Suspense fallback={null}>
          <ProjectInstructionsModal
            key={`${instructionsTarget.domain}:${instructionsTarget.projectId}:${instructionsTarget.sessionId ?? ''}`}
            target={instructionsTarget}
            onClose={() => setInstructionsTarget(null)}
            notify={notify}
            t={t}
          />
        </Suspense>
      )}
      <UsageLimitBar
        backgroundActivities={backgroundActivities}
        disabledProviders={providers.filter((p) => !p.enabled).map((p) => p.id)}
        onOpenUsage={() => {
          setSettingsOpen(false);
          setMcpMenuOpen(false);
          setActiveNav('usage');
        }}
        leftSlot={
          activeNav === 'workspace' && !leftOpen ? (
            <button
              type="button"
              onClick={() => setLeftOpen(true)}
              className="p-1 rounded shrink-0 niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Show sidebar"
              aria-label="Show sidebar"
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          ) : undefined
        }
        rightSlot={
          <>
            {activeNav === 'workspace' && (
              <>
                <nav aria-label="Workspace views" className="flex items-center gap-0.5">
                  {VIEW_TABS.map(({ id, label, title, icon: Icon }) => {
                    const active = activeView === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => void switchView(id)}
                        aria-pressed={active}
                        title={title || label}
                        className="px-2 py-0.5 rounded flex items-center gap-1 text-[11px] font-mono transition-colors niu-hover-surface whitespace-nowrap"
                        style={{
                          backgroundColor: active ? t.bgElevated : 'transparent',
                          color: active ? t.textPrimary : t.textSecondary,
                        }}
                      >
                        <Icon className="w-3 h-3 shrink-0" />
                        <span className="hidden md:inline">{label}</span>
                      </button>
                    );
                  })}
                </nav>

                <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
              </>
            )}

            <button
              type="button"
              onClick={toggleQuakeTerminal}
              aria-pressed={quakeOpen}
              aria-expanded={quakeOpen}
              title={quakeOpen ? 'Hide Quake Terminal (Esc)' : 'Open Quake Terminal (Ctrl+¥)'}
              className="px-2 py-0.5 rounded flex items-center gap-1.5 text-[11px] font-mono transition-colors niu-hover-surface whitespace-nowrap"
              style={{
                backgroundColor: quakeOpen ? `${t.cyan}1f` : 'transparent',
                color: quakeOpen ? t.cyan : t.textSecondary,
                border: quakeOpen ? `1px solid ${t.cyan}55` : '1px solid transparent',
              }}
            >
              <span className="relative inline-flex items-center">
                <Terminal className="w-3 h-3 shrink-0" />
                {!quakeOpen && quakeConn !== 'idle' && (
                  <span
                    className="w-1.5 h-1.5 rounded-full ml-1 shrink-0"
                    style={{
                      backgroundColor:
                        quakeConn === 'open'
                          ? t.green
                          : quakeConn === 'exited'
                            ? t.red
                            : t.yellow,
                    }}
                  />
                )}
              </span>
              <span className="hidden md:inline">Terminal</span>
              <kbd
                className="text-[9.5px] px-1 rounded leading-tight"
                style={{ backgroundColor: `${t.textMuted}22`, color: quakeOpen ? t.cyan : t.textMuted }}
              >
                ^¥
              </kbd>
            </button>

            {hasPageNotes && (
              <button
                type="button"
                onClick={() => setPageNotesOpen((o) => !o)}
                className="p-1 rounded shrink-0 niu-hover-surface transition-colors"
                style={{ color: pageNotesOpen ? t.textPrimary : t.textSecondary }}
                title={pageNotesOpen ? 'Hide Notes sidebar' : 'Show Notes sidebar'}
                aria-label={pageNotesOpen ? 'Hide Notes sidebar' : 'Show Notes sidebar'}
                aria-pressed={pageNotesOpen}
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            )}

            {activeNav === 'workspace' && (
              <>
                <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: t.borderSubtle }} />
                <button
                  type="button"
                  onClick={() => setRightOpen((o) => !o)}
                  className="p-1 rounded shrink-0 niu-hover-surface transition-colors"
                  style={{ color: rightOpen ? t.textPrimary : t.textSecondary }}
                  title={rightOpen ? 'Hide agents panel' : 'Show agents panel'}
                  aria-label={rightOpen ? 'Hide agents panel' : 'Show agents panel'}
                  aria-pressed={rightOpen}
                >
                  <PanelRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </>
        }
        t={t}
      />
    </div>
    )}
    <CaptureTray onNotify={notify} />
    </WikiJobsContext.Provider>
    </PluginProvider>
  );
}

function ViewLoading({ t }: { t: { bgMain: string; textSecondary: string; yellow: string } }) {
  return (
    <div
      className="flex-1 flex items-center justify-center gap-2 text-[13px]"
      style={{ backgroundColor: t.bgMain, color: t.textSecondary }}
      role="status"
    >
      <Loader2 className="w-4 h-4 animate-spin" style={{ color: t.yellow }} /> Loading…
    </div>
  );
}
