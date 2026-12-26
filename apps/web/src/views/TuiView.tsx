import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Loader2, Play, Plus, X } from 'lucide-react';
import { WorkspaceSkeleton, type LeadLoadState } from '../HerdrPtyGrid';
import { NiuStatusGlyph, ProviderIcon } from '../HerdrChat';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { AgentNode, TuiLayoutId, TuiSessionPaneState } from '../types';
import { LAYOUT_CAPACITY, TUI_LAYOUT_OPTIONS, TuiLayoutIcon } from '../components/TuiLayoutIcons';
import { TuiPane } from '../components/TuiPane';

export interface TuiViewProps {
  agents: AgentNode[];
  loadingLead?: boolean;
  leadLoadState?: LeadLoadState;
  hasSession: boolean;
  layout: TuiLayoutId;
  onLayoutChange: (next: TuiLayoutId) => void;
  paneState: TuiSessionPaneState;
  onPaneStateChange: (updater: (prev: TuiSessionPaneState) => TuiSessionPaneState) => void;
  activeHerdrId: string;
  onFocusAgent: (herdrId: string) => void;
  focusRequest: { herdrId: string; seq: number } | null;
  onRestartAgent: (herdrId: string) => void;
  onKillAgent: (herdrId: string) => void;
  onSpawnClick: () => void;
  fontSize: number;
  fontFamily: string;
  paneGaps: boolean;
  t: ThemeTokens;
}

const LAYOUT_CYCLE: TuiLayoutId[] = ['single', 'split-h', 'split-v', 'lead-stack', 'grid-2x2'];

export function TuiView({
  agents,
  loadingLead = false,
  leadLoadState = loadingLead ? 'starting' : 'idle',
  hasSession,
  layout,
  onLayoutChange,
  paneState,
  onPaneStateChange,
  activeHerdrId,
  onFocusAgent,
  focusRequest,
  onRestartAgent,
  onKillAgent,
  onSpawnClick,
  fontSize,
  fontFamily,
  paneGaps,
  t,
}: TuiViewProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [emptySlotMenuIdx, setEmptySlotMenuIdx] = useState<number | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);

  const lead = useMemo(
    () => agents.find((a) => a.role === 'orchestrator' || !a.parent_agent_id) || agents[0] || null,
    [agents]
  );

  const agentsById = useMemo(() => new Map(agents.map((a) => [a.herdr_id, a])), [agents]);

  const capacity = LAYOUT_CAPACITY[layout];
  const openIds = useMemo(
    () => paneState.openHerdrIds.filter((id) => agentsById.has(id)),
    [paneState.openHerdrIds, agentsById]
  );
  const pinnedSet = useMemo(() => new Set(paneState.pinnedHerdrIds), [paneState.pinnedHerdrIds]);
  const visibleIds = useMemo(() => {
    if (paneState.maximizedHerdrId && openIds.includes(paneState.maximizedHerdrId)) {
      return [paneState.maximizedHerdrId];
    }
    return openIds.slice(0, capacity);
  }, [openIds, capacity, paneState.maximizedHerdrId]);

  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const unopenAgents = useMemo(
    () => agents.filter((a) => !openIds.includes(a.herdr_id)),
    [agents, openIds]
  );

  useEffect(() => {
    if (!addMenuOpen && emptySlotMenuIdx === null) return;
    const onMouseDown = (e: MouseEvent) => {
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
      if (emptySlotMenuIdx !== null && !(e.target as Element)?.closest('[data-empty-slot-menu]')) {
        setEmptySlotMenuIdx(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAddMenuOpen(false);
        setEmptySlotMenuIdx(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [addMenuOpen, emptySlotMenuIdx]);

  const openAgent = (herdrId: string, targetSlotIdx?: number) => {
    setAddMenuOpen(false);
    setEmptySlotMenuIdx(null);
    onPaneStateChange((prev) => {
      const current = prev.openHerdrIds.filter((id) => agentsById.has(id));
      const existingIdx = current.indexOf(herdrId);
      let nextOpen = [...current];
      if (existingIdx !== -1) {
        // Already open: if off-screen, bring into targetSlotIdx or last visible slot
        if (existingIdx >= capacity) {
          const dest = Math.min(targetSlotIdx ?? capacity - 1, nextOpen.length - 1);
          [nextOpen[dest], nextOpen[existingIdx]] = [nextOpen[existingIdx], nextOpen[dest]];
        }
      } else if (typeof targetSlotIdx === 'number' && targetSlotIdx < nextOpen.length) {
        nextOpen[targetSlotIdx] = herdrId;
      } else {
        nextOpen.push(herdrId);
      }
      return {
        ...prev,
        openHerdrIds: nextOpen,
        maximizedHerdrId:
          prev.maximizedHerdrId && prev.maximizedHerdrId !== herdrId ? herdrId : prev.maximizedHerdrId,
      };
    });
    // If adding a 2nd pane while in single layout, auto-upgrade to split-h
    if (layout === 'single' && !openIds.includes(herdrId) && openIds.length >= 1) {
      onLayoutChange('split-h');
    }
    onFocusAgent(herdrId);
  };

  const closePane = (herdrId: string) => {
    onPaneStateChange((prev) => {
      const nextOpen = prev.openHerdrIds.filter((id) => id !== herdrId);
      const nextPinned = prev.pinnedHerdrIds.filter((id) => id !== herdrId);
      const nextMax = prev.maximizedHerdrId === herdrId ? null : prev.maximizedHerdrId;
      return {
        openHerdrIds: nextOpen,
        pinnedHerdrIds: nextPinned,
        maximizedHerdrId: nextMax,
      };
    });
  };

  const togglePin = (herdrId: string) => {
    onPaneStateChange((prev) => {
      const has = prev.pinnedHerdrIds.includes(herdrId);
      return {
        ...prev,
        pinnedHerdrIds: has
          ? prev.pinnedHerdrIds.filter((id) => id !== herdrId)
          : [...prev.pinnedHerdrIds, herdrId],
      };
    });
  };

  const toggleMaximize = (herdrId: string) => {
    onPaneStateChange((prev) => ({
      ...prev,
      maximizedHerdrId: prev.maximizedHerdrId === herdrId ? null : herdrId,
    }));
  };

  const swapSlotAgent = (slotIdx: number, nextHerdrId: string) => {
    onPaneStateChange((prev) => {
      const current = prev.openHerdrIds.filter((id) => agentsById.has(id));
      const existingIdx = current.indexOf(nextHerdrId);
      const next = [...current];
      if (existingIdx !== -1 && existingIdx !== slotIdx) {
        [next[slotIdx], next[existingIdx]] = [next[existingIdx], next[slotIdx]];
      } else {
        next[slotIdx] = nextHerdrId;
      }
      return {
        ...prev,
        openHerdrIds: next,
        maximizedHerdrId:
          prev.maximizedHerdrId === current[slotIdx] ? nextHerdrId : prev.maximizedHerdrId,
      };
    });
    onFocusAgent(nextHerdrId);
  };

  // Non-colliding Alt+* keyboard shortcuts for TUI view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key >= '1' && e.key <= '4') {
        const idx = Number(e.key) - 1;
        const targetId = openIds[idx];
        if (targetId) {
          e.preventDefault();
          onPaneStateChange((prev) => ({ ...prev, maximizedHerdrId: null }));
          onFocusAgent(targetId);
        }
        return;
      }
      if (e.key === 'z' || e.key === 'Z') {
        const target = openIds.includes(activeHerdrId) ? activeHerdrId : visibleIds[0];
        if (target) {
          e.preventDefault();
          toggleMaximize(target);
        }
        return;
      }
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        const nextIdx = (LAYOUT_CYCLE.indexOf(layout) + 1) % LAYOUT_CYCLE.length;
        onPaneStateChange((prev) => ({ ...prev, maximizedHerdrId: null }));
        onLayoutChange(LAYOUT_CYCLE[nextIdx]);
        return;
      }
      if (e.key === ']' || e.key === '[') {
        if (openIds.length > 1) {
          e.preventDefault();
          const curIdx = Math.max(0, openIds.indexOf(activeHerdrId));
          const delta = e.key === ']' ? 1 : -1;
          const nextId = openIds[(curIdx + delta + openIds.length) % openIds.length];
          openAgent(nextId);
        }
        return;
      }
      if (e.key === 'w' || e.key === 'W') {
        const target = openIds.includes(activeHerdrId) ? activeHerdrId : visibleIds[0];
        if (target) {
          e.preventDefault();
          closePane(target);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openIds, visibleIds, activeHerdrId, layout]);

  const isMaximizedMode = Boolean(paneState.maximizedHerdrId && openIds.includes(paneState.maximizedHerdrId));

  const gridLayoutClass = isMaximizedMode
    ? 'grid-cols-1 grid-rows-1'
    : layout === 'single'
      ? 'grid-cols-1 grid-rows-1'
      : layout === 'split-h'
        ? 'grid-cols-1 lg:grid-cols-2 lg:grid-rows-1'
        : layout === 'split-v'
          ? 'grid-cols-1 grid-rows-2'
          : layout === 'lead-stack'
            ? 'grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:grid-rows-2'
            : 'grid-cols-1 sm:grid-cols-2 grid-rows-2';

  const emptySlotCount = isMaximizedMode ? 0 : Math.max(0, capacity - visibleIds.length);

  if (agents.length === 0) {
    return (
      <div
        className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 gap-3 text-xs font-mono"
        style={{ backgroundColor: t.bgChrome, color: t.textSecondary }}
      >
        {leadLoadState === 'restoring' ? (
          <WorkspaceSkeleton />
        ) : leadLoadState === 'starting' ? (
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: t.blue }} />
            <span>Starting agent session…</span>
          </div>
        ) : !hasSession ? (
          <div>Waiting for session.</div>
        ) : (
          <>
            <div>No active agents in this session yet.</div>
            <button
              type="button"
              onClick={onSpawnClick}
              className="px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5"
              style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
            >
              <Play className="w-3 h-3" /> Spawn Agent
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgChrome }}>
      {/* 40px Compact Top Bar */}
      <div
        className="h-10 px-3 flex items-center justify-between gap-3 shrink-0 select-none"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        {/* Left: Open Agent Chips + Add Picker */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
          {openIds.map((hid) => {
            const ag = agentsById.get(hid);
            if (!ag) return null;
            const focused = activeHerdrId === hid;
            const pColor = getProviderColor(ag.provider, t);
            const isPinned = pinnedSet.has(hid);
            const isOffscreen = !visibleSet.has(hid);
            return (
              <div
                key={hid}
                className="inline-flex items-center gap-1.5 rounded-md px-2 h-6 text-[11px] font-mono shrink-0 transition-colors"
                style={{
                  backgroundColor: focused ? `${pColor}1e` : t.bgMain,
                  border: `1px solid ${focused ? `${pColor}66` : t.borderSubtle}`,
                  opacity: isOffscreen ? 0.65 : 1,
                }}
              >
                <button
                  type="button"
                  onClick={() => openAgent(hid)}
                  className="inline-flex items-center gap-1.5 min-w-0 cursor-pointer"
                  title={`${ag.name || ag.role} (${hid}) · Click to focus`}
                >
                  <NiuStatusGlyph status={ag.status} hcState={ag.hc_state} size={9} t={t} />
                  <span style={{ color: focused ? t.cyan : t.textSecondary }}>{hid}</span>
                  <span
                    className="truncate max-w-[100px]"
                    style={{ color: focused ? t.textPrimary : t.textSecondary }}
                  >
                    {ag.name || ag.role}
                  </span>
                  {isPinned && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: t.cyan }}
                      title="Pinned"
                    />
                  )}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closePane(hid);
                  }}
                  className="p-0.5 rounded niu-hover-surface"
                  style={{ color: t.textMuted }}
                  title={`Close ${hid} pane (keeps agent running)`}
                  aria-label={`Close ${hid} pane`}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}

          {/* + Add Agent Popover */}
          <div ref={addMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAddMenuOpen((o) => !o)}
              className="h-6 px-2 rounded-md inline-flex items-center gap-1 text-[11px] font-mono transition-colors hover:opacity-90"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.borderSubtle}`,
                color: t.textSecondary,
              }}
              title="Open another agent TUI in the grid"
            >
              <Plus className="w-3 h-3" />
              <span>Add</span>
              <ChevronDown className="w-3 h-3 opacity-70" />
            </button>

            {addMenuOpen && (
              <div
                role="menu"
                className="absolute top-full left-0 mt-1 w-60 rounded-xl shadow-2xl py-1.5 z-50 font-mono text-[11px] max-h-64 overflow-y-auto"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <div
                  className="px-3 py-1 text-[9.5px] uppercase tracking-wider font-semibold"
                  style={{ color: t.textMuted }}
                >
                  Session Agents
                </div>
                {unopenAgents.length === 0 ? (
                  <div className="px-3 py-2 text-[10.5px]" style={{ color: t.textMuted }}>
                    All session agents are open.
                  </div>
                ) : (
                  unopenAgents.map((ag) => (
                    <button
                      key={ag.herdr_id}
                      type="button"
                      role="menuitem"
                      onClick={() => openAgent(ag.herdr_id)}
                      className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface"
                      style={{ color: t.textPrimary }}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <ProviderIcon provider={ag.provider} model={ag.model} role={ag.role} size={12} t={t} />
                        <span className="truncate">{ag.name || ag.role}</span>
                      </span>
                      <span className="text-[10px] shrink-0" style={{ color: t.cyan }}>
                        {ag.herdr_id}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center: 5-Layout Switcher */}
        <div
          className="inline-flex items-center rounded-lg p-0.5 shrink-0"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
          role="group"
          aria-label="TUI pane layout"
        >
          {TUI_LAYOUT_OPTIONS.map((opt) => {
            const active = !isMaximizedMode && layout === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onPaneStateChange((prev) => ({ ...prev, maximizedHerdrId: null }));
                  onLayoutChange(opt.id);
                }}
                title={`${opt.label} · Alt+L to cycle`}
                className="w-[26px] h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? t.bgElevated : 'transparent',
                  color: active ? t.textPrimary : t.textMuted,
                }}
              >
                <TuiLayoutIcon layout={opt.id} />
              </button>
            );
          })}
        </div>

        {/* Right: Spawn CTA */}
        <button
          type="button"
          onClick={onSpawnClick}
          className="h-6 px-2 rounded-md text-[11px] font-medium font-mono inline-flex items-center gap-1 shrink-0 transition-colors hover:opacity-90"
          style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
          title="Spawn a routed sub-agent"
        >
          <Play className="w-3 h-3" />
          <span>Spawn</span>
        </button>
      </div>

      {/* Multi-Pane Grid Canvas (keeps all open XtermPanes mounted so maximize/layout never drops WS) */}
      <div
        className={`flex-1 min-h-0 grid ${gridLayoutClass} ${
          paneGaps ? 'gap-2.5 p-2.5' : 'gap-2 p-2'
        } overflow-hidden`}
      >
        {openIds.map((hid) => {
          const ag = agentsById.get(hid);
          if (!ag) return null;
          const visible = visibleSet.has(hid);
          const visIdx = visibleIds.indexOf(hid);
          const isLeadPane = Boolean(lead && ag.id === lead.id);
          const leadStackSpan = !isMaximizedMode && layout === 'lead-stack' && visIdx === 0 ? 'lg:row-span-2' : '';
          return (
            <TuiPane
              key={ag.herdr_id}
              agent={ag}
              allAgents={agents}
              slotIndex={visIdx >= 0 ? visIdx : 0}
              isLead={isLeadPane}
              isFocused={activeHerdrId === ag.herdr_id}
              isPinned={pinnedSet.has(ag.herdr_id)}
              isMaximized={paneState.maximizedHerdrId === ag.herdr_id}
              visible={visible}
              focusSeq={focusRequest && focusRequest.herdrId === ag.herdr_id ? focusRequest.seq : 0}
              fontSize={fontSize}
              fontFamily={fontFamily}
              onFocus={() => onFocusAgent(ag.herdr_id)}
              onTogglePin={() => togglePin(ag.herdr_id)}
              onToggleMaximize={() => toggleMaximize(ag.herdr_id)}
              onRestart={() => onRestartAgent(ag.herdr_id)}
              onClosePane={() => closePane(ag.herdr_id)}
              onKillAgent={!isLeadPane ? () => onKillAgent(ag.herdr_id) : undefined}
              onSwapAgent={(nextId) => swapSlotAgent(visIdx >= 0 ? visIdx : 0, nextId)}
              className={leadStackSpan}
              t={t}
            />
          );
        })}

        {/* Empty Slot Cards */}
        {Array.from({ length: emptySlotCount }).map((_, idx) => {
          const slotIdx = visibleIds.length + idx;
          const leadStackSpan = layout === 'lead-stack' && slotIdx === 0 ? 'lg:row-span-2' : '';
          const menuOpen = emptySlotMenuIdx === slotIdx;
          return (
            <div
              key={`empty-slot-${slotIdx}`}
              data-empty-slot-menu
              className={`rounded-xl flex flex-col items-center justify-center gap-3 p-4 min-w-0 min-h-0 ${leadStackSpan}`}
              style={{
                backgroundColor: t.bgMain,
                border: `1px dashed ${t.border}`,
              }}
            >
              <div className="text-xs font-mono" style={{ color: t.textMuted }}>
                Slot {slotIdx + 1} · Empty
              </div>
              <div className="flex items-center gap-2 relative">
                {unopenAgents.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setEmptySlotMenuIdx(menuOpen ? null : slotIdx)}
                      className="h-7 px-2.5 rounded-md text-[11px] font-mono inline-flex items-center gap-1 transition-colors hover:opacity-90"
                      style={{
                        backgroundColor: t.bgElevated,
                        color: t.textPrimary,
                        border: `1px solid ${t.borderSubtle}`,
                      }}
                    >
                      <Plus className="w-3 h-3" />
                      <span>Attach Agent</span>
                      <ChevronDown className="w-3 h-3 opacity-70" />
                    </button>
                    {menuOpen && (
                      <div
                        role="menu"
                        className="absolute top-full left-0 mt-1 w-56 rounded-lg shadow-2xl py-1 z-50 font-mono text-[11px] max-h-52 overflow-y-auto"
                        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                      >
                        {unopenAgents.map((ag) => (
                          <button
                            key={ag.herdr_id}
                            type="button"
                            role="menuitem"
                            onClick={() => openAgent(ag.herdr_id, slotIdx)}
                            className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface"
                            style={{ color: t.textPrimary }}
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <ProviderIcon provider={ag.provider} model={ag.model} role={ag.role} size={12} t={t} />
                              <span className="truncate">{ag.name || ag.role}</span>
                            </span>
                            <span className="text-[10px] shrink-0" style={{ color: t.cyan }}>
                              {ag.herdr_id}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={onSpawnClick}
                  className="h-7 px-2.5 rounded-md text-[11px] font-mono font-medium inline-flex items-center gap-1 transition-colors hover:opacity-90"
                  style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                >
                  <Play className="w-3 h-3" />
                  <span>Spawn</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
