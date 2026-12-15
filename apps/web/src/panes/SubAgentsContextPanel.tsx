import { useEffect, useState, useMemo } from 'react';
import {
  CheckCircle2,
  GitFork,
  List,
  Loader2,
  Play,
  ShieldAlert,
  SquareTerminal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { agentDot } from '../lib/sessionDot';
import { isLightTheme, getAgentStatusColor, getProviderColor, type ThemeTokens } from '../theme';
import type { AgentEdge, AgentNode, UiPluginConfig } from '../types';
import { CustomPluginPane } from '../panes/CustomPluginPane';
import { FileManagerPane } from './FileManagerPane';
import type { ToastItem } from '../components/Toast';
import { NotesTree, useNoteTree } from '../components/notes/NotesTree';
import type { DomainName } from '../types';

// ============================================================================
// Right Sidepanel: Sub-Agents | Graph | Files | Notes | Custom UI Plugins
// ============================================================================

/** How long a finished agent keeps its green outline before fading to the idle color. */
const DONE_HIGHLIGHT_MS = 4000;
const DONE_FADE = 'border-color 2s ease';
// Module-level so reopening the panel doesn't light up long-finished agents again.
const doneSeenAt = new Map<string, number>();

function useAgentStatus(agents: AgentNode[]) {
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
    const faded = ag.status === 'done' && since !== undefined && Date.now() - since >= DONE_HIGHLIGHT_MS;
    return faded ? 'idle' : ag.status;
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
  plugins,
  titleAlert,
  onTriggerTitleAlert,
  onClearTitleAlert,
  onOpenPluginSpec,
  onClose,
  sessionId,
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
  onSteerAgent: (herdrId: string, msg: string) => void;
  onOpenSpawn: () => void;
  plugins: UiPluginConfig[];
  titleAlert: string | null;
  onTriggerTitleAlert: (msg: string) => void;
  onClearTitleAlert: () => void;
  onOpenPluginSpec: () => void;
  onClose: () => void;
  sessionId: string;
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
  onOpenInNotes: (noteId: string, compare?: boolean) => void;
  onInsertReference: (text: string) => void;
  t: ThemeTokens;
}) {
  const displayedStatus = useAgentStatus(agents);
  const borderColor = (ag: AgentNode) => getAgentStatusColor(displayedStatus(ag), t);
  const [agentsView, setAgentsView] = useState<'list' | 'graph'>(() =>
    localStorage.getItem('niu:agentsPanelView') === 'graph' ? 'graph' : 'list'
  );
  const noteTree = useNoteTree(domain, sessionId);
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [steerMap, setSteerMap] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState(1);
  const [graphMenu, setGraphMenu] = useState<{
    herdrId: string;
    name: string;
    top: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    if (!graphMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest('[data-graph-node-menu]')) {
        setGraphMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGraphMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [graphMenu]);

  useEffect(() => {
    try {
      localStorage.setItem('niu:agentsPanelView', agentsView);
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
  const errors = agents.filter(a => a.status === 'error').length;
  const blocked = agents.filter(a => a.status === 'blocked').length;
  const attentionSummary = [
    errors && `${errors} error${errors === 1 ? '' : 's'}`,
    blocked && `Needs input (${blocked})`,
  ].filter(Boolean).join(' · ');
  const activePlugin = mode.startsWith('plugin:')
    ? plugins.find((p) => `plugin:${p.id}` === mode)
    : undefined;

  const positionedAgents = useMemo(
    () =>
      agents.map((ag, idx) => {
        if (ag.role === 'orchestrator' || idx === 0) {
          return { ...ag, x: 100, y: 26 };
        }
        const subIdx = idx - 1;
        return { ...ag, x: 16 + (subIdx % 2) * 168, y: 158 + Math.floor(subIdx / 2) * 108 };
      }),
    [agents]
  );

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
                className="px-2 py-0.5 rounded-md font-medium shrink-0 flex items-center gap-1"
                style={{
                  backgroundColor: isAct ? t.bgElevated : 'transparent',
                  color: titleAlert ? t.yellow : isAct ? t.purple : t.textSecondary,
                }}
              >
                <span>{pl.title}</span>
                {titleAlert && (
                  <span className="w-1.5 h-1.5 rounded-full animate-ping" style={{ backgroundColor: t.yellow }} />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenPluginSpec}
            className="px-1.5 py-1 rounded text-[10px] font-mono"
            style={{ backgroundColor: `${t.purple}22`, color: t.purple }}
            title="Custom UI Plugin Developer Specification"
          >
            +Plugin
          </button>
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
          domain={domain}
          sessionId={sessionId}
          projectId={projectId}
          selectedId={selectedNoteId}
          onSelect={setSelectedNoteId}
          onRead={onOpenInNotes}
          onOpenInNotes={onOpenInNotes}
          onInsertReference={onInsertReference}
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
          plugin={activePlugin}
          titleAlert={titleAlert}
          onTriggerTitleAlert={onTriggerTitleAlert}
          onClearTitleAlert={onClearTitleAlert}
          onOpenPluginSpec={onOpenPluginSpec}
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
                          {alert}
                        </strong>
                      )}
                      {ag.provider}/{ag.model}{!alert && ` · ${ag.status}`}
                    </div>
                    {ag.summary}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const text = (steerMap[ag.herdr_id] || '').trim();
                      if (!text) return;
                      onSteerAgent(ag.herdr_id, text);
                      setSteerMap((prev) => ({ ...prev, [ag.herdr_id]: '' }));
                    }}
                    className="px-2.5 py-1.5 flex items-center gap-1.5 font-mono text-[11px]"
                    style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                  >
                    <span style={{ color: t.cyan }}>❯</span>
                    <input
                      type="text"
                      value={steerMap[ag.herdr_id] || ''}
                      onChange={(e) => setSteerMap((prev) => ({ ...prev, [ag.herdr_id]: e.target.value }))}
                      placeholder={`Message ${ag.name || ag.herdr_id}…`}
                      className="flex-1 bg-transparent outline-none"
                      style={{ color: t.textPrimary }}
                    />
                  </form>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div
          className="flex-1 relative overflow-hidden"
          style={{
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
          </div>
          <div className="absolute inset-0 origin-top-left" style={{ transform: `scale(${zoom})` }}>
            <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible">
              {edges.map((ed) => {
                const src = positionedAgents.find((a) => a.id === ed.from_agent_id);
                const dst = positionedAgents.find((a) => a.id === ed.to_agent_id);
                if (!src || !dst) return null;
                const x1 = src.x + 76;
                const y1 = src.y + 68;
                const x2 = dst.x + 76;
                const y2 = dst.y;
                return (
                  <path
                    key={ed.id}
                    d={`M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`}
                    fill="none"
                    stroke={t.cyan}
                    strokeWidth={1.6}
                    strokeDasharray={ed.edge_type === 'message' ? '4 4' : undefined}
                  />
                );
              })}
            </svg>
            {positionedAgents.map((ag) => {
              const pColor = getProviderColor(ag.provider, t);
              const isBlocked = ag.status === 'blocked';
              const isWorker = ag.role !== 'orchestrator';
              const inSlot1 = isWorker && resolvedSlotIds[0] === ag.herdr_id;
              const inSlot2 = isWorker && resolvedSlotIds[1] === ag.herdr_id;
              const pinned1 = isWorker && ptySlots[0] === ag.herdr_id;
              const pinned2 = isWorker && ptySlots[1] === ag.herdr_id;
              return (
                <div
                  key={ag.id}
                  data-hc-sidebar-agent={ag.herdr_id}
                  onClick={() => {
                    onSelectNode(ag.herdr_id);
                  }}
                  onDoubleClick={() => onFocusAgentTui(ag.herdr_id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectNode(ag.herdr_id);
                    const z = Number(getComputedStyle(document.documentElement).zoom) || 1;
                    const vw = window.innerWidth / z;
                    const vh = window.innerHeight / z;
                    const menuWidth = 176;
                    const menuHeight = 44;
                    setGraphMenu({
                      herdrId: ag.herdr_id,
                      name: ag.name || ag.role,
                      left: Math.max(8, Math.min(e.clientX / z, vw - menuWidth - 8)),
                      top: Math.max(8, Math.min(e.clientY / z, vh - menuHeight - 8)),
                    });
                  }}
                  style={{
                    left: ag.x,
                    top: ag.y,
                    width: 158,
                    backgroundColor: selectedNodeId === ag.herdr_id ? t.bgElevated : t.bgChrome,
                    border: `1.5px solid ${borderColor(ag)}`,
                    transition: DONE_FADE,
                  }}
                  className="absolute rounded-xl p-2.5 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                    <span className="truncate" style={{ color: t.textPrimary }}>
                      {ag.herdr_id} · {ag.name}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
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
                      {isBlocked ? (
                        <ShieldAlert className="w-3.5 h-3.5 animate-pulse shrink-0" style={{ color: t.yellow }} />
                      ) : ag.status === 'working' ? (
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" style={{ color: t.blue }} />
                      ) : (
                        <CheckCircle2 className="w-3 h-3 shrink-0" style={{ color: t.green }} />
                      )}
                    </div>
                  </div>
                  <div className="text-[10px] font-mono mt-1 truncate" style={{ color: pColor }}>
                    {ag.provider}/{ag.model}
                  </div>
                  <div className="text-[10px] font-mono mt-1" style={{ color: t.textMuted }}>
                    {ag.role} · {ag.status}
                  </div>
                </div>
              );
            })}
          </div>
          {graphMenu && (
            <div
              data-graph-node-menu
              role="menu"
              className="fixed w-44 rounded-lg shadow-2xl py-1 z-50 text-[11.5px] font-mono"
              style={{
                top: graphMenu.top,
                left: graphMenu.left,
                backgroundColor: t.bgElevated,
                border: `1px solid ${t.border}`,
              }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetId = graphMenu.herdrId;
                  setGraphMenu(null);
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
      )}
    </div>
  );
}
