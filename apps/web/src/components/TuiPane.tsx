import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  RotateCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { NiuStatusGlyph, ProviderIcon, getProviderMeta } from '../HerdrChat';
import { displayModelName } from '../lib/providers';
import { XtermPane } from './LazyXtermPane';
import type { XtermPaneActions } from '../XtermPane';
import { getXtermTheme, type ThemeTokens } from '../theme';
import type { AgentNode } from '../types';

export interface TuiPaneProps {
  agent: AgentNode;
  allAgents: AgentNode[];
  slotIndex: number;
  isLead: boolean;
  isFocused: boolean;
  isPinned: boolean;
  isMaximized: boolean;
  visible: boolean;
  focusSeq: number;
  fontSize: number;
  fontFamily: string;
  onFocus: () => void;
  onTogglePin: () => void;
  onToggleMaximize: () => void;
  onRestart: () => void;
  onClosePane: () => void;
  onKillAgent?: () => void;
  onSwapAgent: (nextHerdrId: string) => void;
  className?: string;
  t: ThemeTokens;
}

export function TuiPane({
  agent,
  allAgents,
  slotIndex,
  isLead,
  isFocused,
  isPinned,
  isMaximized,
  visible,
  focusSeq,
  fontSize,
  fontFamily,
  onFocus,
  onTogglePin,
  onToggleMaximize,
  onRestart,
  onClosePane,
  onKillAgent,
  onSwapAgent,
  className = '',
  t,
}: TuiPaneProps) {
  const [swapOpen, setSwapOpen] = useState(false);
  const swapRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<XtermPaneActions | null>(null);

  useEffect(() => {
    if (!swapOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (swapRef.current && !swapRef.current.contains(e.target as Node)) {
        setSwapOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSwapOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [swapOpen]);

  const meta = getProviderMeta(agent.provider, t, agent.model, agent.role);
  const isBlocked = agent.status === 'blocked';
  const isFinished = agent.hc_state === 'finished' || agent.hc_state === 'lost' || agent.hc_state === 'exited' || agent.hc_state === 'missing';
  const paneTitle = isLead ? meta.displayName : agent.name || agent.role || agent.herdr_id;

  const borderColor = isBlocked
    ? t.yellow
    : isFocused
      ? meta.accent || t.blue
      : isLead
        ? 'rgba(156, 163, 175, 0.34)'
        : t.border;

  const ptyBg = isFocused ? t.bgPty : t.bgElevated;

  return (
    <div
      data-herdr-tile={agent.herdr_id}
      onMouseDown={onFocus}
      className={`rounded-xl overflow-hidden flex flex-col min-w-0 min-h-0 transition-colors ${
        visible ? '' : 'hidden'
      } ${className}`}
      style={{
        backgroundColor: ptyBg,
        border: `${isBlocked ? '1.5px' : '1px'} solid ${borderColor}`,
        boxShadow: isFocused ? `0 0 0 1px ${meta.accent || t.blue}33` : undefined,
      }}
    >
      {/* 36px Pane Header */}
      <div
        onDoubleClick={onToggleMaximize}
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
            title={`Slot ${slotIndex + 1} (Alt+${slotIndex + 1})`}
          >
            {slotIndex + 1}
          </span>
          <NiuStatusGlyph status={agent.status} hcState={agent.hc_state} size={11} t={t} />
          <ProviderIcon provider={agent.provider} model={agent.model} role={agent.role} size={13} t={t} />

          {/* Agent title + inline swap picker */}
          <div ref={swapRef} className="relative min-w-0 flex items-center">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (allAgents.length > 1) setSwapOpen((o) => !o);
              }}
              className="inline-flex items-center gap-1 min-w-0 rounded px-1 py-0.5 niu-hover-surface transition-colors"
              style={{ color: isFocused ? t.textPrimary : t.textSecondary }}
              title={allAgents.length > 1 ? 'Click to swap agent in this pane' : paneTitle}
            >
              <span className="text-[12px] font-medium truncate">{paneTitle}</span>
              {allAgents.length > 1 && <ChevronDown className="w-3 h-3 shrink-0 opacity-60" />}
            </button>

            {swapOpen && (
              <div
                role="menu"
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full left-0 mt-1 w-56 rounded-lg shadow-2xl py-1 z-50 font-mono text-[11px] max-h-60 overflow-y-auto"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <div
                  className="px-2.5 py-1 text-[9.5px] uppercase tracking-wider font-semibold"
                  style={{ color: t.textMuted }}
                >
                  Swap Slot {slotIndex + 1} Agent
                </div>
                {allAgents.map((cand) => {
                  const active = cand.herdr_id === agent.herdr_id;
                  const cMeta = getProviderMeta(cand.provider, t, cand.model, cand.role);
                  return (
                    <button
                      key={cand.herdr_id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSwapOpen(false);
                        if (!active) onSwapAgent(cand.herdr_id);
                      }}
                      className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface"
                      style={{ color: active ? cMeta.accent : t.textPrimary }}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <ProviderIcon provider={cand.provider} model={cand.model} role={cand.role} size={12} t={t} />
                        <span className="truncate">{cand.name || cand.role}</span>
                      </span>
                      <span className="text-[10px] shrink-0" style={{ color: t.cyan }}>
                        {cand.herdr_id}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <span
            className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
            style={{ backgroundColor: t.bgElevated, color: t.cyan }}
            title={`Terminal ID: ${agent.herdr_id}`}
          >
            {agent.herdr_id}
          </span>

          {isLead && (
            <span
              className="text-[9.5px] font-mono font-semibold px-1.5 py-0.5 rounded shrink-0"
              style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
            >
              LEAD
            </span>
          )}

          <span
            className="hidden xl:inline text-[10px] font-mono truncate"
            style={{ color: t.textMuted }}
            title={`${agent.provider} / ${agent.model}`}
          >
            {displayModelName(agent.model)}
          </span>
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
            title="Find in terminal (Alt+/)"
            aria-label="Find in terminal"
          >
            <Search className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{
              backgroundColor: isPinned ? `${t.cyan}22` : 'transparent',
              color: isPinned ? t.cyan : t.textMuted,
            }}
            title={isPinned ? 'Unpin pane' : 'Pin pane (protects from auto-replace)'}
            aria-label={isPinned ? `Unpin ${agent.herdr_id}` : `Pin ${agent.herdr_id}`}
          >
            {isPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRestart();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: isFinished ? t.yellow : t.textMuted }}
            title={`Restart ${agent.herdr_id}`}
            aria-label={`Restart ${agent.herdr_id}`}
          >
            <RotateCw className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMaximize();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: isMaximized ? t.blue : t.textMuted }}
            title={isMaximized ? 'Restore layout (Alt+Z)' : 'Maximize pane (Alt+Z)'}
            aria-label={isMaximized ? 'Restore pane' : 'Maximize pane'}
          >
            {isMaximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>

          {!isLead && onKillAgent && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onKillAgent();
              }}
              className="p-1 rounded-md niu-hover-surface transition-colors"
              style={{ color: t.red }}
              title={`Kill agent process ${agent.herdr_id} (terminates TUI)`}
              aria-label={`Kill ${agent.herdr_id}`}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClosePane();
            }}
            className="p-1 rounded-md niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title="Close pane (keeps agent running · Alt+W)"
            aria-label={`Close pane ${agent.herdr_id}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Live XtermPane Body */}
      <div className="flex-1 min-h-0 px-2.5 pt-1.5 pb-1 overflow-hidden transition-colors" style={{ backgroundColor: ptyBg }}>
        <XtermPane
          herdrId={agent.herdr_id}
          wsPath={`/ws/hc/${encodeURIComponent(agent.herdr_id)}`}
          visible={visible}
          fontSize={fontSize}
          fontFamily={fontFamily}
          theme={getXtermTheme(t, { background: ptyBg, cursor: meta.accent || t.blue })}
          focusSeq={focusSeq}
          onFocus={onFocus}
          passthroughAltShortcuts
          active={isFocused}
          actionsRef={actionsRef}
          searchButton={false}
        />
      </div>
    </div>
  );
}
