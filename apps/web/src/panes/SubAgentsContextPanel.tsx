import { usePlugins } from '../plugins/PluginProvider';
import { useEffect, useState, useMemo, useRef } from 'react';
import {
  AlertTriangle,
  GitFork,
  List,
  Play,
  SquareTerminal,
  X,
  ZoomIn,
  ZoomOut,
  LocateFixed,
} from 'lucide-react';
import { buildAgentGraph, countFolded, effectiveStatus, type AgentBranch } from '../lib/agentGraph';
import { getAgentMcpInfo } from '../lib/mcpConnections';
import { hubFetch } from '../api';
import { isUnackedError } from '../../../hub/src/sessionWaiting';
import { agentDot } from '../lib/sessionDot';
import { isLightTheme, getAgentStatusColor, getProviderColor, type ThemeTokens } from '../theme';
import { HerdrTerminalPromptBar } from '../components/HerdrTerminalPromptBar';
import type { ChatAttachment, AgentEdge, AgentNode, McpServerConfig, SessionAgentMcpInfo } from '../types';
import { CustomPluginPane } from '../panes/CustomPluginPane';
import { FileManagerPane } from './FileManagerPane';
import type { ToastItem } from '../components/Toast';
import { NotesTree, useNoteTree } from '../components/notes/NotesTree';
import type { DomainName, SessionRecord } from '../types';

// ============================================================================
// Right Sidepanel: Sub-Agents | Graph | Files | Notes | Custom UI Plugins
// ============================================================================

/** How long a finished agent keeps its green outline before fading to the idle color. */
const DONE_HIGHLIGHT_MS = 4000;
const DONE_FADE = 'border-color 2s ease';
// Module-level so reopening the panel doesn't light up long-finished agents again.
const doneSeenAt = new Map<string, number>();

/** Wall clock that re-renders every minute so agents turn idle without a refresh. */
function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Stopped on purpose, usually by the lead. A restarted agent is no longer 'done', so the label clears. */
function isTerminated(ag: AgentNode): boolean {
  return ag.summary === 'Terminated' && (ag.status === 'done' || ag.status === 'idle');
}

function useAgentStatus(agents: AgentNode[], now: number) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const now = Date.now();
    let wait = Infinity;
    for (const ag of agents) {
      if (ag.status !== 'done') {
        doneSeenAt.delete(ag.id);
        continue;
      }
      const since = doneSeenAt.get(ag.id) ?? now;
      doneSeenAt.set(ag.id, since);
      const left = since + DONE_HIGHLIGHT_MS - now;
      if (left > 0) wait = Math.min(wait, left);
    }
    if (wait === Infinity) return;
    const timer = window.setTimeout(() => setTick((n) => n + 1), wait);
    return () => window.clearTimeout(timer);
  }, [agents, tick]);

  return (ag: AgentNode) => {
    const since = doneSeenAt.get(ag.id);
    const status = effectiveStatus(ag, now);
    const faded = status === 'done' && since !== undefined && Date.now() - since >= DONE_HIGHLIGHT_MS;
    return faded ? 'idle' : status;
  };
}

export function SubAgentsContextPanel({
  ptySlots,
  resolvedSlotIds,
  onAssignSlot,
  agents,
  edges,
  selectedNodeId,
  activeHerdrId,
  onSelectNode,
  onFocusAgentTui,
  onSteerAgent,
  onOpenSpawn,
  alertPanel,
  titleAlert,
  onTriggerTitleAlert,
  onClearTitleAlert,
  onClose,
  sessionId,
  notesSessionId,
  leadWaiting,
  notify,
  filesDirtySeq,
  onInsertPath,
  onOpenFile,
  mode,
  onModeChange: setMode,
  domain,
  projectId,
  onOpenInNotes,
  onInsertReference,
  onOpenProposalSession,
  mcpServers = [],
  agentMcps = [],
  t,
}: {
  ptySlots: [string | null, string | null];
  resolvedSlotIds: [string | null, string | null];
  onAssignSlot: (slotIndex: 0 | 1, herdrId: string | null) => void;
  agents: AgentNode[];
  edges: AgentEdge[];
  selectedNodeId: string;
  activeHerdrId: string;
  onSelectNode: (id: string) => void;
  onFocusAgentTui: (herdrId: string) => void;
  onSteerAgent: (herdrId: string, msg: string, attachments: ChatAttachment[]) => Promise<boolean>;
  onOpenSpawn: () => void;
  alertPanel?: string;
  titleAlert: string | null;
  onTriggerTitleAlert: (panel: string, msg: string) => void;
  onClearTitleAlert: () => void;
  onClose: () => void;
  sessionId: string;
  notesSessionId?: string;
  sessions?: SessionRecord[];
  leadWaiting?: string;
  notify: (message: string, kind?: ToastItem['kind']) => void;
  filesDirtySeq: number;
  onInsertPath: (path: string) => void;
  onOpenFile: (path: string) => void;
  /** Selected tab; owned by the host so it survives the panel being hidden. */
  mode: string;
  onModeChange: (mode: string) => void;
  domain: DomainName;
  projectId?: string;
  onOpenInNotes: (noteId: string, compare?: 'previous') => void;
  onInsertReference: (text: string) => void;
  onOpenProposalSession?: (sessionId?: string | null) => void;
  mcpServers?: McpServerConfig[];
  agentMcps?: SessionAgentMcpInfo[];
  t: ThemeTokens;
}) {
  const now = useNow();
  const displayedStatus = useAgentStatus(agents, now);
  const borderColor = (ag: AgentNode) => getAgentStatusColor(displayedStatus(ag), t);
  const [agentsView, setAgentsView] = useState<'list' | 'graph'>(() =>
    localStorage.getItem('niu:agentsPanelView:v2') === 'list' ? 'list' : 'graph'
  );
  const vaultSessionId = notesSessionId !== undefined ? notesSessionId : (sessionId.startsWith('project:') ? '' : sessionId);
  const noteTree = useNoteTree(domain, vaultSessionId || undefined, 'sidebar');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [steerMap, setSteerMap] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState(1);
  // Graph canvas offset, moved by dragging anywhere on it (including over agent cards).
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDrag = useRef<{ id: number; x: number; y: number; from: { x: number; y: number }; moved: boolean } | null>(null);
  const [panning, setPanning] = useState(false);
  // "N finished" groups are collapsed until the user expands them; this holds the ones they opened.
  // closedFinished holds finished cards the user collapsed once shown.
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set());
  const [closedFinished, setClosedFinished] = useState<Set<string>>(() => new Set());
  const toggleIn = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  useEffect(() => {
    setPan({ x: 0, y: 0 });
    setOpenGroups(new Set());
    setClosedFinished(new Set());
    setAgentMenu(null);
  }, [sessionId]);
  const [agentMenu, setAgentMenu] = useState<{
    id: string;
    top: number;
    left: number;
  } | null>(null);

  const menuAgent = agents.find(a => a.id === agentMenu?.id);

  function openAgentMenu(e: React.MouseEvent | React.KeyboardEvent, ag: AgentNode) {
    e.preventDefault();
    e.stopPropagation();
    onSelectNode(ag.herdr_id);
    const z = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const rect = e.currentTarget.getBoundingClientRect();
    setAgentMenu({
      id: ag.id,
      left: Math.max(8, Math.min(('clientX' in e ? e.clientX : rect.left) / z, window.innerWidth / z - 208)),
      top: Math.max(8, Math.min(('clientY' in e ? e.clientY : rect.top) / z, window.innerHeight / z - 88)),
    });
  }

  function errorAction(ag: AgentNode, menu = false) {
    if (ag.status !== 'error') return null;
    return (
      <button
        type="button"
        role={menu ? 'menuitem' : undefined}
        autoFocus={menu}
        className={menu ? 'w-full px-3 py-1.5 text-left niu-hover-surface' : 'rounded px-2 py-1 text-xs niu-hover-surface'}
        style={{ color: t.cyan, backgroundColor: menu ? undefined : t.bgElevated }}
        onClick={async e => {
          e.stopPropagation();
          setAgentMenu(null);
          try {
            await hubFetch(`/api/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(ag.herdr_id)}/error-ack`, {
              method: ag.error_acked_at ? 'DELETE' : 'POST', body: '{}',
            });
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Could not update error acknowledgement', 'error');
          }
        }}
      >
        {ag.error_acked_at ? 'Show error again' : 'Mark error as known'}
      </button>
    );
  }

  useEffect(() => {
    if (!agentMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest('[data-agent-menu]')) {
        setAgentMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAgentMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [agentMenu]);

  useEffect(() => {
    try {
      localStorage.setItem('niu:agentsPanelView:v2', agentsView);
    } catch {
      // ignore
    }
  }, [agentsView]);

  const leadAgent = agents.find((a) => a.role === 'orchestrator') ?? agents.find((a) => !a.parent_agent_id) ?? null;
  const subagents = agents
    .filter((a) => a.id !== leadAgent?.id)
    .slice()
    .reverse();
  const rosterAgents = leadAgent ? [leadAgent, ...subagents] : subagents;
  const errors = agents.filter(isUnackedError).length;
  const blocked = agents.filter(a => a.status === 'blocked').length;
  const attentionSummary = [
    errors && `${errors} error${errors === 1 ? '' : 's'}`,
    blocked && `Needs input (${blocked})`,
  ].filter(Boolean).join(' · ');
  const { panels: plugins } = usePlugins();
  const activePlugin = mode.startsWith('plugin:')
    ? plugins.find((p) => `plugin:${p.id}` === mode)
    : undefined;

  const mcpNameById = useMemo(
    () => new Map(mcpServers.map((m) => [m.id, m.name])),
    [mcpServers]
  );
  const agentMcpByHerdrId = useMemo(
    () => new Map(agentMcps.map((a) => [a.herdrId, a])),
    [agentMcps]
  );

  const { root } = useMemo(
    () => agentsView === 'graph' ? buildAgentGraph(agents, edges, now) : { root: null, finished: 0 },
    [agentsView, agents, edges, now]
  );

  function renderBranch(node: AgentBranch, last = true): React.ReactNode {
    const { agent: ag } = node;
    const lead = node === root;
    const status = displayedStatus(ag);
    // A finished agent shows its full card unless collapsed; collapsing also hides its own finished children.
    const compact = node.folded && closedFinished.has(ag.id);
    const children = node.children.filter(child => !child.folded);
    const foldedKids = node.children.filter(child => child.folded);
    const finishedCount = compact ? 0 : foldedKids.reduce((n, c) => n + countFolded(c), 0);
    const groupOpen = !compact && openGroups.has(ag.id);
    const completed = groupOpen ? foldedKids : [];
    const dot = agentDot(displayedStatus(ag), lead ? leadWaiting : undefined);
    const terminated = isTerminated(ag);
    const color = terminated || dot.color === 'gray' ? t.textSecondary : t[dot.color];
    const pColor = getProviderColor(ag.provider, t);
    const returning = status === 'done' || status === 'idle' || status === 'error';
    const symbol = terminated ? '■' : status === 'error' ? '✕' : status === 'blocked' ? '▲' : status === 'done' || node.folded ? '✓' : '●';
    const label = terminated ? 'terminated' : status === 'blocked' ? 'needs input' : status === 'idle' && lead && leadWaiting ? 'waiting' : status;
    const isWorker = ag.role !== 'orchestrator';
    const inSlot1 = isWorker && resolvedSlotIds[0] === ag.herdr_id;
    const inSlot2 = isWorker && resolvedSlotIds[1] === ag.herdr_id;
    const pinned1 = isWorker && ptySlots[0] === ag.herdr_id;
    const pinned2 = isWorker && ptySlots[1] === ag.herdr_id;
    const mcpInfo = getAgentMcpInfo(ag, agentMcpByHerdrId.get(ag.herdr_id));
    const mcpTooltipParts = [
      ag.summary || ag.name,
      mcpInfo.builtins.length ? `Built-ins: ${mcpInfo.builtins.join(', ')}` : '',
      mcpInfo.grants.length
        ? `Grants: ${mcpInfo.grants.map((id) => mcpNameById.get(id) ?? id).join(', ')}`
        : '',
      mcpInfo.warnings.length ? `Warnings: ${mcpInfo.warnings.join('; ')}` : '',
    ].filter(Boolean);

    return (
      <div key={ag.id} className={lead ? '' : 'relative pl-5 pt-1.5 min-w-[210px]'}>
        {!lead && (
          <>
            <span className="absolute top-0 left-2 w-px" style={{ background: t.textMuted, height: last ? (compact ? 20 : 29) : '100%' }} />
            <span aria-hidden className={`absolute left-2 w-3 flex items-center text-[9px] leading-none ${status === 'working' ? 'motion-safe:animate-pulse' : ''}`}
              style={{ top: compact ? 16 : 25, color }}>
              <span className="flex-1 h-px bg-current" />{returning ? '◄' : '►'}
            </span>
          </>
        )}
        <div
          title={mcpTooltipParts.join('\n')}
          data-hc-sidebar-agent={ag.herdr_id}
          onClick={() => {
            onSelectNode(ag.herdr_id);
          }}
          onDoubleClick={() => onFocusAgentTui(ag.herdr_id)}
          tabIndex={0}
          aria-haspopup="menu"
          onKeyDown={e => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) openAgentMenu(e, ag);
          }}
          onContextMenu={e => openAgentMenu(e, ag)}
          style={{
            minHeight: compact ? 28 : 46,
            backgroundColor: selectedNodeId === ag.herdr_id ? t.bgElevated : t.bgChrome,
            border: `1.5px solid ${borderColor(ag)}`,
            transition: DONE_FADE,
          }}
          className="flex flex-col justify-center rounded-lg px-2 py-1 cursor-pointer"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <span className="truncate" style={{ color: t.textPrimary }}>
              {ag.herdr_id} · {ag.name || ag.role}
            </span>
            {compact && <span className="truncate text-[10px] font-mono" style={{ color: pColor }}>{ag.model || ag.provider}</span>}
            <div className="ml-auto flex items-center gap-1 shrink-0">
              {node.folded && (
                <button type="button" aria-expanded={!compact} title={compact ? 'Expand' : 'Collapse'}
                  aria-label={compact ? 'Expand finished agent' : 'Collapse finished agent'}
                  onClick={e => { e.stopPropagation(); setClosedFinished(v => toggleIn(v, ag.id)); }}
                  className="px-1 text-[10px] leading-none" style={{ color: t.textSecondary }}>
                  {compact ? '▸' : '▾'}
                </button>
              )}
              {(inSlot1 || inSlot2) && (
                <span
                  className="px-1 py-0.5 rounded text-[9px] font-mono leading-none"
                  style={{
                    backgroundColor: pinned1 || pinned2 ? `${t.cyan}26` : t.bgElevated,
                    color: pinned1 || pinned2 ? t.cyan : t.textMuted,
                    border: `1px solid ${pinned1 || pinned2 ? `${t.cyan}66` : t.borderSubtle}`,
                  }}
                  title={
                    inSlot1
                      ? pinned1
                        ? 'Pinned to View 1'
                        : 'Auto-assigned to View 1'
                      : pinned2
                        ? 'Pinned to View 2'
                        : 'Auto-assigned to View 2'
                  }
                >
                  V{inSlot1 ? '1' : '2'}
                </span>
              )}
              <span className="text-[10px]" style={{ color }} aria-label={label}>
                {symbol}{!compact && ' ' + label}{ag.status === 'error' && ag.error_acked_at && ' · known'}
              </span>
            </div>
          </div>
          {!compact && (
            <div className="text-[10px] font-mono truncate" style={{ color: pColor }}>
              {ag.provider}{ag.model && '/' + ag.model}
            </div>
          )}
          {!compact && mcpInfo.hasAny && (
            <div className="mt-1 flex items-center flex-wrap gap-1 text-[9.5px] font-mono">
              {/* Standing WORK isolation notices are left to the hover text and agent details. */}
              {mcpInfo.warnings.filter((w) => !/strict MCP mode|MCP isolation not (verified|enforced)/i.test(w)).map((w) => (
                <span
                  key={w}
                  className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded"
                  style={{
                    backgroundColor: `${t.yellow}20`,
                    color: t.yellow,
                    border: `1px solid ${t.yellow}55`,
                  }}
                >
                  <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate max-w-[165px]">{w}</span>
                </span>
              ))}
              {mcpInfo.builtins.length > 0 && (
                <span
                  className="px-1 py-0.2 rounded truncate max-w-[165px]"
                  style={{
                    backgroundColor: t.bgMain,
                    color: t.textMuted,
                    border: `1px solid ${t.borderSubtle}`,
                  }}
                >
                  built-ins: {mcpInfo.builtins.join(', ')}
                </span>
              )}
              {mcpInfo.grants.length > 0 && (
                <span
                  className="px-1 py-0.2 rounded truncate max-w-[165px]"
                  style={{
                    backgroundColor: `${t.cyan}18`,
                    color: t.cyan,
                    border: `1px solid ${t.cyan}44`,
                  }}
                >
                  grants: {mcpInfo.grants.map((id) => mcpNameById.get(id) ?? id).join(', ')}
                </span>
              )}
            </div>
          )}
        </div>
        {children.map((child, index) => renderBranch(child, index === children.length - 1 && finishedCount === 0))}
        {finishedCount > 0 && (
          <div className="relative pl-5 pt-1.5">
            {completed.length > 0 && <span className="absolute top-0 left-2 h-full w-px" style={{ background: t.textMuted }} />}
            <span className="absolute top-0 left-2 h-5 w-3 border-l border-b" style={{ borderColor: t.textMuted }} />
            <button type="button" aria-expanded={groupOpen} onClick={() => setOpenGroups(v => toggleIn(v, ag.id))}
              className="w-full text-left rounded-lg h-7 px-2 text-xs"
              style={{ backgroundColor: t.bgChrome, color: t.textSecondary, border: `1px solid ${t.border}` }}>
              {groupOpen ? '▾' : '▸'} {finishedCount} finished
            </button>
          </div>
        )}
        {completed.map((child, index) => renderBranch(child, index === completed.length - 1))}
      </div>
    );
  }

  return (
    <div
      className="h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: t.bgChrome, borderLeft: `1px solid ${t.border}` }}
    >
      <div
        className="h-11 px-2.5 flex items-center justify-between gap-1.5 shrink-0"
        style={{ borderBottom: `1px solid ${t.border}` }}
      >
        <div
          className="flex items-center rounded-lg p-0.5 text-[10.5px] overflow-x-auto"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
        >
          <button
            type="button"
            onClick={() => setMode('agents')}
            className={`px-2 py-0.5 rounded-md font-medium shrink-0 ${attentionSummary ? 'sticky left-0 z-10' : ''}`}
            style={{
              backgroundColor: mode === 'agents' ? t.bgElevated : t.bgMain,
              color: mode === 'agents' ? t.textPrimary : t.textSecondary,
            }}
          >
            Agents ({rosterAgents.length})
            {attentionSummary && (
              <span className="block rounded px-1 text-[9px] leading-3 font-semibold" style={{
                color: t.textPrimary, backgroundColor: `${errors ? t.red : t.yellow}33`,
              }}>
                {attentionSummary}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMode('files')}
            className="px-2 py-0.5 rounded-md font-medium shrink-0"
            style={{
              backgroundColor: mode === 'files' ? t.bgElevated : 'transparent',
              color: mode === 'files' ? t.textPrimary : t.textSecondary,
            }}
          >
            Files
          </button>
          <button
            type="button"
            onClick={() => setMode('notes')}
            className="px-2 py-0.5 rounded-md font-medium shrink-0 flex items-center gap-1"
            style={{
              backgroundColor: mode === 'notes' ? t.bgElevated : 'transparent',
              color: mode === 'notes' ? t.textPrimary : t.textSecondary,
            }}
          >
            Notes
            {noteTree.unseenIds.size > 0 && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: t.blue }}
                aria-label="Unseen notes"
              />
            )}
          </button>
          {plugins.map((pl) => {
            const tabKey = `plugin:${pl.id}`;
            const isAct = mode === tabKey;
            return (
              <button
                key={pl.id}
                type="button"
                onClick={() => setMode(tabKey)}
                title={'pluginName' in pl ? `${pl.pluginName} plugin` : undefined}
                className="px-2 py-0.5 rounded-md font-medium shrink-0 flex items-center gap-1"
                style={{
                  backgroundColor: isAct ? t.bgElevated : 'transparent',
                  color: alertPanel === pl.id && titleAlert ? t.yellow : isAct ? t.purple : t.textSecondary,
                }}
              >
                <span>{pl.title}</span>
                {alertPanel === pl.id && titleAlert && (
                  <span className="w-1.5 h-1.5 rounded-full animate-ping" style={{ backgroundColor: t.yellow }} />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenSpawn}
            className="px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1"
            style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
            title="Spawn a routed sub-agent"
          >
            <Play className="w-3 h-3" /> Spawn
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:opacity-80"
            style={{ color: t.textSecondary }}
            title="Hide panel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {mode === 'notes' ? (
        <NotesTree
          data={noteTree}
          surface="sidebar"
          domain={domain}
          sessionId={vaultSessionId || undefined}
          projectId={projectId}
          selectedId={selectedNoteId}
          onSelect={setSelectedNoteId}
          onRead={onOpenInNotes}
          onOpenInNotes={onOpenInNotes}
          onInsertReference={onInsertReference}
          onOpenProposalSession={onOpenProposalSession}
          notify={notify}
          t={t}
        />
      ) : mode === 'files' ? (
        <FileManagerPane
          key={sessionId}
          sessionId={sessionId}
          dirtySeq={filesDirtySeq}
          onInsertPath={onInsertPath}
          onOpenFile={onOpenFile}
          notify={notify}
          t={t}
        />
      ) : activePlugin ? (
        <CustomPluginPane
          key={domain + ':' + sessionId + ':' + activePlugin.id}
          plugin={activePlugin}
          titleAlert={alertPanel === activePlugin.id ? titleAlert : null}
          onTriggerTitleAlert={title => onTriggerTitleAlert(activePlugin.id, title)}
          onClearTitleAlert={() => { if (alertPanel === activePlugin.id) onClearTitleAlert(); }}
          t={t}
        />
      ) : (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Agents List / Graph Switcher */}
          <div
            className="px-3 py-1.5 flex items-center justify-between gap-2 shrink-0"
            style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
          >
            <div
              className="inline-flex items-center rounded-md p-0.5 text-[10.5px] font-mono"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
            >
              <button
                type="button"
                onClick={() => setAgentsView('graph')}
                aria-pressed={agentsView === 'graph'}
                className="px-2 py-0.5 rounded inline-flex items-center gap-1 transition-colors"
                style={{
                  backgroundColor: agentsView === 'graph' ? t.bgElevated : 'transparent',
                  color: agentsView === 'graph' ? t.textPrimary : t.textMuted,
                }}
              >
                <GitFork className="w-3 h-3" />
                <span>Graph</span>
              </button>
              <button
                type="button"
                onClick={() => setAgentsView('list')}
                aria-pressed={agentsView === 'list'}
                className="px-2 py-0.5 rounded inline-flex items-center gap-1 transition-colors"
                style={{
                  backgroundColor: agentsView === 'list' ? t.bgElevated : 'transparent',
                  color: agentsView === 'list' ? t.textPrimary : t.textMuted,
                }}
              >
                <List className="w-3 h-3" />
                <span>List</span>
              </button>
            </div>
            <span className="text-[10px] font-mono" style={{ color: t.textMuted }}>
              {rosterAgents.length} active
            </span>
          </div>

          {agentsView === 'list' ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-3" style={{ backgroundColor: t.bgMain }}>
          {rosterAgents.length === 0 ? (
            <div className="text-center py-8 space-y-2 text-xs font-mono" style={{ color: t.textMuted }}>
              <div>No agents active in this session yet.</div>
              <div className="text-[11px]" style={{ color: t.textSecondary }}>
                Ask the lead agent to delegate, or click{' '}
                <span style={{ color: t.blue }}>Spawn</span>.
              </div>
            </div>
          ) : (
            rosterAgents.map((ag) => {
              const isLeadCard = Boolean(leadAgent && ag.id === leadAgent.id);
              const pColor = getProviderColor(ag.provider, t);
              const dot = agentDot(displayedStatus(ag), isLeadCard ? leadWaiting : undefined);
              const idleGray = isLightTheme(t) ? t.border : t.textPrimary;
              const color = dot.color === 'gray' ? idleGray : t[dot.color];
              const alert = ag.status === 'blocked' ? 'Needs input' : ag.status === 'error' ? 'Error' : '';
              const isFocused = activeHerdrId === ag.herdr_id;
              return (
                <div
                  key={ag.id}
                  data-hc-sidebar-agent={ag.herdr_id}
                  tabIndex={0}
                  onContextMenu={e => {
                    if (ag.status === 'error' && !(e.target as Element).closest('textarea, input, [contenteditable]')) openAgentMenu(e, ag);
                  }}
                  onClick={() => onSelectNode(ag.herdr_id)}
                  className="rounded-xl overflow-hidden cursor-pointer"
                  style={{
                    backgroundColor: alert ? `${color}18` : isFocused || selectedNodeId === ag.herdr_id ? t.bgElevated : t.bgChrome,
                    border: `1px solid ${alert ? color : borderColor(ag)}`,
                    transition: alert ? undefined : `background-color 0.15s, ${DONE_FADE}`,
                  }}
                >
                  <div
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        role="img"
                        aria-label={dot.label}
                        title={dot.label}
                        className={`w-2 h-2 rounded-full shrink-0 ${dot.pulse ? 'motion-safe:animate-pulse' : ''}`}
                        style={{
                          backgroundColor: color,
                          border: dot.color === 'gray' ? `1px solid ${t.textMuted}` : undefined,
                        }}
                      />
                      <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
                        {ag.herdr_id} · {ag.name}
                      </span>
                      {isLeadCard && (
                        <span
                          className="text-[9.5px] font-mono px-1.5 py-0.5 rounded shrink-0"
                          style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
                        >
                          LEAD
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusAgentTui(ag.herdr_id);
                      }}
                      className="px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0"
                      style={{
                        backgroundColor: isFocused ? `${pColor}30` : t.bgMain,
                        color: isFocused ? pColor : t.cyan,
                      }}
                    >
                      {isFocused ? 'Active TUI' : 'Open TUI ↗'}
                    </button>
                  </div>
                  <div
                    className="p-2.5 font-mono text-[11px] whitespace-pre-wrap leading-relaxed"
                    style={{ backgroundColor: t.bgPty, color: t.textSecondary }}
                  >
                    <div className="text-[10px] mb-1" style={{ color: pColor }}>
                      {alert && (
                        <strong className="mr-1.5 rounded px-1 py-0.5" style={{ color: t.textPrimary, backgroundColor: `${color}33` }}>
                          {alert}{ag.status === 'error' && ag.error_acked_at && ' · known'}
                        </strong>
                      )}
                      {ag.provider}/{ag.model}{!alert && ` · ${isTerminated(ag) ? 'terminated' : displayedStatus(ag)}`}
                    </div>
                    {ag.status === 'error' && <div className="mb-1">{errorAction(ag)}</div>}
                    {(() => {
                      const mcpInfo = getAgentMcpInfo(ag, agentMcpByHerdrId.get(ag.herdr_id));
                      if (!mcpInfo.hasAny) return null;
                      return (
                        <div className="mb-1.5 space-y-1 text-[10px]">
                          {mcpInfo.warnings.map((w) => (
                            <div
                              key={w}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5"
                              style={{
                                backgroundColor: `${t.yellow}20`,
                                color: t.yellow,
                                border: `1px solid ${t.yellow}55`,
                              }}
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>{w}</span>
                            </div>
                          ))}
                          {mcpInfo.builtins.length > 0 && (
                            <div className="flex items-center flex-wrap gap-1">
                              <span style={{ color: t.textMuted }}>Built-ins:</span>
                              {mcpInfo.builtins.map((id) => (
                                <span
                                  key={id}
                                  className="px-1.5 py-0.2 rounded"
                                  style={{
                                    backgroundColor: t.bgMain,
                                    color: t.textSecondary,
                                    border: `1px solid ${t.borderSubtle}`,
                                  }}
                                >
                                  {id}
                                </span>
                              ))}
                            </div>
                          )}
                          {mcpInfo.grants.length > 0 && (
                            <div className="flex items-center flex-wrap gap-1">
                              <span style={{ color: t.textMuted }}>Grants:</span>
                              {mcpInfo.grants.map((id) => (
                                <span
                                  key={id}
                                  className="px-1.5 py-0.2 rounded"
                                  style={{
                                    backgroundColor: `${t.cyan}18`,
                                    color: t.cyan,
                                    border: `1px solid ${t.cyan}44`,
                                  }}
                                >
                                  {mcpNameById.get(id) ?? id}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {ag.summary}
                  </div>
                  <HerdrTerminalPromptBar
                    key={sessionId + ':' + ag.herdr_id}
                    compact
                    sessionId={sessionId}
                    accentColor={pColor}
                    fontSize={11}
                    value={steerMap[ag.herdr_id] || ''}
                    onChange={value => setSteerMap(prev => ({ ...prev, [ag.herdr_id]: value }))}
                    placeholder={`Message ${ag.name || ag.herdr_id}…`}
                    imageTarget={ag.herdr_id}
                    promptsLead={isLeadCard}
                    onSubmit={(_, value, attachments = []) =>
                      onSteerAgent(ag.herdr_id, value?.trim() || '', attachments)}
                    t={t}
                  />
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div
          className={`flex-1 relative overflow-hidden select-none touch-none ${panning ? 'cursor-grabbing [&_*]:cursor-grabbing' : 'cursor-grab'}`}
          onPointerDown={(e) => {
            panDrag.current = null;
            if (e.button !== 0 || (e.target as Element).closest('button, [role="menu"]')) return;
            panDrag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: pan, moved: false };
          }}
          onPointerMove={(e) => {
            const d = panDrag.current;
            if (!d || d.id !== e.pointerId || !(e.buttons & 1)) return;
            // A small threshold keeps plain clicks and double clicks on cards working.
            if (!d.moved) {
              if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
              d.moved = true;
              setPanning(true);
              setAgentMenu(null);
              e.currentTarget.setPointerCapture(e.pointerId);
            }
            const z = Number(getComputedStyle(document.documentElement).zoom) || 1;
            setPan({ x: d.from.x + (e.clientX - d.x) / z, y: d.from.y + (e.clientY - d.y) / z });
          }}
          onLostPointerCapture={() => setPanning(false)}
          onClickCapture={(e) => {
            if (!panDrag.current?.moved) return;
            panDrag.current = null;
            e.stopPropagation();
          }}
          style={{
            backgroundPosition: `${pan.x}px ${pan.y}px`,
            backgroundColor: t.bgMain,
            backgroundImage: `radial-gradient(circle, ${t.canvasDot} 1px, transparent 1px)`,
            backgroundSize: '18px 18px',
          }}
        >
          <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.7, +(z - 0.1).toFixed(1)))}
              className="p-1 rounded"
              style={{ backgroundColor: t.bgChrome, color: t.textSecondary, border: `1px solid ${t.border}` }}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(1)))}
              className="p-1 rounded"
              style={{ backgroundColor: t.bgChrome, color: t.textSecondary, border: `1px solid ${t.border}` }}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => { setPan({ x: 0, y: 0 }); setZoom(1); }}
              title="Reset view"
              aria-label="Reset view"
              className="p-1 rounded"
              style={{ backgroundColor: t.bgChrome, color: t.textSecondary, border: `1px solid ${t.border}` }}
            >
              <LocateFixed className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="absolute inset-0 origin-top-left" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
            <div className="px-2 pt-10 min-w-[220px]">
              {root && renderBranch(root)}
            </div>
          </div>
        </div>
          )}
          {agentMenu && menuAgent && (
            <div
              data-agent-menu
              role="menu"
              className="fixed w-[200px] rounded-lg shadow-2xl py-1 z-50 text-[11.5px] font-mono"
              style={{
                top: agentMenu.top,
                left: agentMenu.left,
                backgroundColor: t.bgElevated,
                border: `1px solid ${t.border}`,
              }}
            >
              {errorAction(menuAgent, true)}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetId = menuAgent.herdr_id;
                  setAgentMenu(null);
                  onFocusAgentTui(targetId);
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 niu-hover-surface"
                style={{ color: t.textPrimary }}
              >
                <SquareTerminal className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                <span>Open TUI</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
