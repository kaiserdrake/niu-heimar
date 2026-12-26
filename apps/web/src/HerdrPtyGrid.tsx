import { latestLeadRun } from '../../hub/src/sessionWaiting';
import { ImageContext } from './components/notes/Markdown';
import { traceImageUrl } from './lib/traceImages';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  NiuStatusGlyph,
  NiuTranscriptStream,
  ProviderIcon,
  getProviderMeta,
  type BlockedResolutionRecord,
  type HerdrAgentSummary,
  type NiuTranscriptActions,
  type NiuTranscriptBlock,
} from './HerdrChat';
import { HerdrTerminalPromptBar, type PromptSlashCommand } from './components/HerdrTerminalPromptBar';
import { PluginAdeCard } from './components/PluginAdeCard';
import { StreamPromptCard, type ActiveBlockedPrompt } from './components/StreamPromptCard';
import type { PluginCardRecord } from './plugins/pluginCards';
import { getXtermTheme, type ThemeTokens } from './theme';
import type { ChatAttachment, RoutingConfig, SkillRecord } from './types';
import { XtermPane } from './components/LazyXtermPane';
import type { XtermPaneActions } from './XtermPane';
import { displayModelName, isAdeSupportedLead } from './lib/providers';
import type { DraftSource } from './lib/promptDraft';

export interface HerdrPtyAgent extends HerdrAgentSummary {
  parent_agent_id?: string | null;
  hc_state?: string;
  summary?: string;
}

export type LeadLoadState = 'idle' | 'restoring' | 'starting';

export function WorkspaceSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-3 text-xs font-mono">
      <div aria-hidden="true" className="space-y-2 opacity-20 motion-safe:animate-pulse">
        <div className="h-1.5 w-40 rounded bg-current" />
        <div className="h-1.5 w-24 rounded bg-current" />
        <div className="h-1.5 w-32 rounded bg-current" />
      </div>
      Restoring workspace…
    </div>
  );
}

interface HerdrPtyGridProps {
  isMobile?: boolean;
  agents: HerdrPtyAgent[];
  sessionId: string;
  sessionTitle: string;
  workspacePath?: string;
  activeHerdrId: string;
  onFocusAgent: (herdrId: string) => void;
  onSpawnClick: () => void;
  onRestartAgent: (herdrId: string) => void;
  sendStatusText?: string | null;
  onInterruptAgent?: (herdrId: string) => void;
  onCloseAgent: (herdrId: string) => void;
  diffOpen: boolean;
  diffStats: { files: number; additions: number; removals: number } | null;
  onToggleDiff: () => void;
  diffDrawer?: React.ReactNode;
  loadingLead?: boolean;
  leadLoadState?: LeadLoadState;
  /** Hide the per-pane sidebar toggles when the host header already owns them. */
  hidePanelToggles?: boolean;
  /** Per-agent transcripts keyed by `${sessionId}:${herdrId}` */
  transcriptsByKey?: Record<string, NiuTranscriptBlock[]>;
  leadPromptDraft?: DraftSource;
  onLeadPromptChange?: (value: string) => void;
  onSendToAgent?: (herdrId: string, text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  onApproveBlock?: (herdrId: string, block: NiuTranscriptBlock, decision: 'approved' | 'denied') => void;
  onOpenPalette?: () => void;
  skills?: SkillRecord[];
  routing?: RoutingConfig | null;
  slashCommands?: PromptSlashCommand[];
  leftOpen?: boolean;
  onToggleLeft?: () => void;
  rightOpen?: boolean;
  onToggleRight?: () => void;
  fontSize?: number;
  fontFamily?: string;
  paneGaps?: boolean;
  onPromptReady?: () => void;
  /** Programmatic request to switch a specific agent pane to PTY mode and focus it. */
  ptyFocusRequest?: { herdrId: string; seq: number } | null;
  /** Controlled mode for the Main Lead pane ('pty' | 'stream'). Only the Lead has Stream mode. */
  leadMode: 'pty' | 'stream';
  onLeadModeChange?: (mode: 'pty' | 'stream') => void;
  /** Pinned subagent herdr_ids for View 1 and View 2 in PTY mode. */
  ptySlots?: [string | null, string | null];
  onUnpinSlot?: (slotIndex: 0 | 1) => void;
  /** Jump to a subagent (switches to PTY mode and opens it in View 1). */
  onJumpToSubagentPty?: (herdrId: string) => void;
  /** Active blocked approval/selection prompts for inline answering in Stream mode. */
  blockedPrompts?: ActiveBlockedPrompt[];
  blockedResolutionsByHerdrId?: Record<string, BlockedResolutionRecord[]>;
  onSelectBlockedOption?: (
    herdrId: string,
    keys: string[],
    optionLabel: string,
    optionKind?: 'approve' | 'deny' | 'neutral',
    text?: string
  ) => Promise<void>;
  /** Compact status/controls row merged into the bottom of the Main Lead pane. */
  leadFooter?: React.ReactNode;
  pluginCards?: PluginCardRecord[];
  onPinPluginCard?: (card: PluginCardRecord, placement: 'bottom' | 'sticky') => void;
  onDismissPluginCard?: (card: PluginCardRecord) => void;
  queuedAttachments?: { seq: number; attachments: ChatAttachment[] } | null;
  onQueuedAttachmentsConsumed?: (seq: number) => void;
  t: ThemeTokens;
}

export function resolvePtySlotWorkers<T extends { herdr_id: string; status: string }>(
  workers: T[],
  ptySlots: [string | null, string | null] = [null, null]
): Array<{ worker: T; slotIndex: 0 | 1; pinned: boolean }> {
  if (workers.length === 0) return [];
  const byId = new Map(workers.map((w) => [w.herdr_id, w]));
  // Prefer actively working/blocked workers, then most recently spawned (later in array)
  const ranked = [...workers]
    .map((w, i) => ({
      w,
      rank: (w.status === 'working' ? 2 : w.status === 'blocked' ? 1 : 0) * 10000 + i,
    }))
    .sort((a, b) => b.rank - a.rank)
    .map((x) => x.w);

  const pinned0 = ptySlots[0] ? byId.get(ptySlots[0]) || null : null;
  const pinned1Raw = ptySlots[1] ? byId.get(ptySlots[1]) || null : null;
  const pinned1 = pinned1Raw && pinned1Raw.herdr_id !== pinned0?.herdr_id ? pinned1Raw : null;

  const picked: Array<{ worker: T; slotIndex: 0 | 1; pinned: boolean }> = [];
  const used = new Set<string>();

  if (pinned0) {
    picked.push({ worker: pinned0, slotIndex: 0, pinned: true });
    used.add(pinned0.herdr_id);
  } else {
    const auto0 = ranked.find((w) => w.herdr_id !== pinned1?.herdr_id);
    if (auto0) {
      picked.push({ worker: auto0, slotIndex: 0, pinned: false });
      used.add(auto0.herdr_id);
    }
  }

  if (pinned1) {
    picked.push({ worker: pinned1, slotIndex: 1, pinned: true });
    used.add(pinned1.herdr_id);
  } else {
    const auto1 = ranked.find((w) => !used.has(w.herdr_id));
    if (auto1) {
      picked.push({ worker: auto1, slotIndex: 1, pinned: false });
      used.add(auto1.herdr_id);
    }
  }

  return picked;
}

interface NiuPaneProps {
  isMobile?: boolean;
  sessionId: string;
  agent: HerdrPtyAgent;
  isLead: boolean;
  isFocused: boolean;
  isMaximized: boolean;
  forcePtySeq?: number;
  showLeftToggle?: boolean;
  showRightToggle?: boolean;
  onToggleLeft?: () => void;
  onToggleRight?: () => void;
  tabTitle: string;
  workspacePath?: string;
  coordinatorTitle?: string;
  coordinatorAgent?: HerdrPtyAgent;
  transcript: NiuTranscriptBlock[];
  promptDraft: DraftSource;
  onPromptChange: (v: string) => void;
  onSubmitPrompt: (text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  onJumpToAgent: (herdrId: string) => void;
  onApproveBlock?: (block: NiuTranscriptBlock, decision: 'approved' | 'denied') => void;
  onFocus: () => void;
  onToggleMaximize: () => void;
  onRestart: () => void;
  sendStatusText?: string | null;
  onInterrupt?: () => void;
  onClose?: () => void;
  onSpawnClick?: () => void;
  diffOpen?: boolean;
  diffStats?: { files: number; additions: number; removals: number } | null;
  onToggleDiff?: () => void;
  diffDrawer?: React.ReactNode;
  onOpenPalette?: () => void;
  skills: SkillRecord[];
  routing?: RoutingConfig | null;
  slashCommands?: PromptSlashCommand[];
  fontSize?: number;
  fontFamily?: string;
  controlledMode?: 'pty' | 'stream';
  onModeChange?: (mode: 'pty' | 'stream') => void;
  slotBadge?: { index: 1 | 2; pinned: boolean; onUnpin?: () => void };
  allAgents?: HerdrPtyAgent[];
  blockedPrompts?: ActiveBlockedPrompt[];
  blockedResolutionsByHerdrId?: Record<string, BlockedResolutionRecord[]>;
  onSelectBlockedOption?: (
    herdrId: string,
    keys: string[],
    optionLabel: string,
    optionKind?: 'approve' | 'deny' | 'neutral',
    text?: string
  ) => Promise<void>;
  footerSlot?: React.ReactNode;
  pluginCards?: PluginCardRecord[];
  onPinPluginCard?: (card: PluginCardRecord, placement: 'bottom' | 'sticky') => void;
  onDismissPluginCard?: (card: PluginCardRecord) => void;
  queuedAttachments?: { seq: number; attachments: ChatAttachment[] } | null;
  onQueuedAttachmentsConsumed?: (seq: number) => void;
  t: ThemeTokens;
}

/** The prompt bar alone follows the draft, so a keystroke renders nothing else. */
function DraftPromptBar({
  draft,
  ...props
}: { draft: DraftSource } & Omit<React.ComponentProps<typeof HerdrTerminalPromptBar>, 'value'>) {
  const value = useSyncExternalStore(draft.subscribe, draft.get);
  return <HerdrTerminalPromptBar {...props} value={value} />;
}

function NiuAgentPane({
  isMobile = false,
  sessionId,
  agent,
  isLead,
  isFocused,
  isMaximized,
  forcePtySeq = 0,
  showLeftToggle,
  showRightToggle,
  onToggleLeft,
  onToggleRight,
  tabTitle,
  workspacePath,
  coordinatorTitle,
  coordinatorAgent,
  transcript,
  promptDraft,
  onPromptChange,
  onSubmitPrompt,
  onJumpToAgent,
  onApproveBlock,
  onFocus,
  onToggleMaximize,
  onRestart,
  sendStatusText,
  onInterrupt,
  onClose,
  onSpawnClick,
  diffOpen,
  diffStats,
  onToggleDiff,
  diffDrawer,
  onOpenPalette,
  skills,
  routing,
  slashCommands,
  fontSize,
  fontFamily,
  controlledMode,
  onModeChange,
  slotBadge,
  allAgents,
  blockedPrompts,
  blockedResolutionsByHerdrId,
  onSelectBlockedOption,
  footerSlot,
  pluginCards,
  onPinPluginCard,
  onDismissPluginCard,
  queuedAttachments,
  onQueuedAttachmentsConsumed,
  t,
}: NiuPaneProps) {
  const paneMode: 'pty' | 'stream' = isLead ? controlledMode || 'pty' : 'pty';
  // The terminal mounts when it is first shown, and then stays so that switching back keeps it.
  const [shownPty, setShownPty] = useState<string | null>(null);
  if (paneMode === 'pty' && shownPty !== agent.herdr_id) setShownPty(agent.herdr_id);
  const actionsRef = useRef<XtermPaneActions | null>(null);
  const transcriptRef = useRef<NiuTranscriptActions | null>(null);

  const panePluginCards = (pluginCards || []).filter((c) => {
    if (c.card.targetHerdrId) return c.card.targetHerdrId === agent.herdr_id;
    return isLead;
  });
  const streamPluginCards = panePluginCards.filter((c) => c.placement !== 'sticky');
  const stickyPluginCards = panePluginCards.filter((c) => c.placement === 'sticky');

  const meta = getProviderMeta(agent.provider, t, agent.model, agent.role);
  const isFinished = agent.hc_state === 'finished' || agent.hc_state === 'lost';

  const handleSubmit = async (text: string, attachments: ChatAttachment[]) => {
    return onSubmitPrompt(text, attachments);
  };

  const paneBg = t.bgPty;
  const ptySurfaceBg = t.bgPty;

  return (
    <div
      data-herdr-tile={agent.herdr_id}
      data-hc-lead={isLead ? 'true' : undefined}
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
      style={{ backgroundColor: paneBg }}
      onMouseDown={onFocus}
    >
      {!isMobile && (
      <div
        className="h-10 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none"
        style={{
          backgroundColor: t.bgMain,
          borderBottom: `1px solid ${t.borderSubtle}`,
        }}
      >
        <div className="flex items-center gap-1 min-w-0">
          {showLeftToggle && onToggleLeft && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleLeft();
              }}
              className="p-1.5 rounded-md niu-hover-surface transition-colors mr-0.5"
              style={{ color: t.textSecondary }}
              title="Toggle sidebar"
              aria-label="Toggle sidebar"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          )}

          {/* Active Pane Identity (matches reference: ProviderIcon + Name + Workspace Path) */}
          <div className="h-7 px-1.5 flex items-center gap-2 min-w-0 overflow-hidden">
            <NiuStatusGlyph status={agent.status} hcState={agent.hc_state} size={12} t={t} />
            <ProviderIcon provider={agent.provider} model={agent.model} role={agent.role} size={14} t={t} />
            <span
              className="text-[12px] font-medium shrink-0"
              style={{ color: isFocused ? t.textPrimary : t.textSecondary }}
              title={`${tabTitle} (${agent.herdr_id} · ${meta.displayName}/${agent.model})`}
            >
              {isLead ? meta.displayName : tabTitle}
            </span>
            <span
              className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
              style={{ backgroundColor: t.bgElevated, color: t.cyan }}
              title={`Terminal ID: ${agent.herdr_id}`}
            >
              {agent.herdr_id}
            </span>
            {workspacePath && (
              <span
                className="text-[11.5px] truncate"
                style={{ color: t.textMuted }}
                title={workspacePath}
              >
                {workspacePath}
              </span>
            )}
            {onClose && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                className="p-0.5 rounded niu-hover-surface transition-colors shrink-0 ml-0.5"
                style={{ color: t.textMuted }}
                title={`Close ${agent.herdr_id}`}
                aria-label={`Close ${agent.herdr_id}`}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* "+" Spawn Worker Tab Button */}
          {onSpawnClick && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSpawnClick();
              }}
              className="w-7 h-7 rounded-md flex items-center justify-center niu-hover-surface transition-colors shrink-0"
              style={{ color: t.textMuted }}
              title="Spawn worker agent"
              aria-label="Spawn worker agent"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Right-side compact pane controls */}
        <div className="flex items-center gap-1 shrink-0">
          {slotBadge && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono"
              style={{
                backgroundColor: slotBadge.pinned ? `${t.cyan}22` : t.bgElevated,
                color: slotBadge.pinned ? t.cyan : t.textMuted,
                border: `1px solid ${slotBadge.pinned ? `${t.cyan}55` : t.borderSubtle}`,
              }}
              title={
                slotBadge.pinned
                  ? `Pinned to View ${slotBadge.index} (click × to return to auto)`
                  : `Auto-assigned to View ${slotBadge.index} (most active/recent)`
              }
            >
              <span>View {slotBadge.index}</span>
              {slotBadge.pinned && slotBadge.onUnpin && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    slotBadge.onUnpin?.();
                  }}
                  className="hover:opacity-75"
                  aria-label={`Unpin View ${slotBadge.index}`}
                >
                  ×
                </button>
              )}
            </span>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocus();
              (paneMode === 'pty' ? actionsRef : transcriptRef).current?.openSearch();
            }}
            className="p-1.5 rounded-md niu-hover-surface transition-colors"
            style={{ color: t.textMuted }}
            title={`Find in ${paneMode === 'pty' ? 'terminal' : 'transcript'} (Alt+/)`}
            aria-label={`Find in ${paneMode === 'pty' ? 'terminal' : 'transcript'}`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRestart();
            }}
            className="p-1.5 rounded-md niu-hover-surface transition-colors"
            style={{ color: isFinished ? t.yellow : t.textMuted }}
            title={`Restart ${agent.herdr_id}`}
            aria-label={`Restart ${agent.herdr_id}`}
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          {paneMode !== 'stream' && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleMaximize();
              }}
              className="p-1.5 rounded-md niu-hover-surface transition-colors"
              style={{ color: t.textMuted }}
              title={isMaximized ? 'Restore split layout' : 'Maximize pane'}
              aria-label={isMaximized ? 'Restore split layout' : 'Maximize pane'}
            >
              {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}

          {showRightToggle && onToggleRight && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleRight();
              }}
              className="p-1.5 rounded-md niu-hover-surface transition-colors"
              style={{ color: t.textSecondary }}
              title="Toggle Sub-Agents & Plugins panel"
              aria-label="Toggle Sub-Agents & Plugins panel"
            >
              <PanelRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      )}
      {!isMobile && isLead && diffOpen && diffDrawer}

      {/* Pane Body: PTY or Niu Stream */}
      <div className="flex-1 min-h-0 flex flex-col relative" style={{ backgroundColor: paneBg }}>
        {!isMobile && (paneMode === 'pty' || shownPty === agent.herdr_id) && (
        <div
          className={`flex-1 min-h-0 px-3 pt-2 pb-1 ${paneMode === 'pty' ? 'flex flex-col' : 'hidden'}`}
          style={{ backgroundColor: ptySurfaceBg }}
        >
          <XtermPane
            key={agent.herdr_id}
            herdrId={agent.herdr_id}
            fontSize={fontSize}
            fontFamily={fontFamily}
            visible={paneMode === 'pty'}
            wsPath={`/ws/hc/${encodeURIComponent(agent.herdr_id)}`}
            theme={{
              ...getXtermTheme(t, { cursor: meta.accent }),
              background: ptySurfaceBg,
            }}
            autoFocus={isLead && isFocused && paneMode === 'pty'}
            focusSeq={forcePtySeq}
            onFocus={onFocus}
            active={isFocused && paneMode === 'pty'}
            actionsRef={actionsRef}
            searchButton={false}
          />
        </div>
        )}

        {paneMode === 'stream' && (
          <>
            <ImageContext.Provider value={{ thumbnail: true, resolveImage: src => traceImageUrl(sessionId, src) }}>
              <NiuTranscriptStream
                key={agent.herdr_id}
                actionsRef={transcriptRef}
                onSendSelectionToPrompt={(text) => {
                  const snippet = `\`\`\`\n${text}\n\`\`\``;
                  const current = promptDraft.get();
                  onPromptChange(current.trim() ? `${current.trimEnd()}\n\n${snippet}` : snippet);
                }}
                blocks={transcript}
                isWorker={!isLead}
                coordinatorTitle={coordinatorTitle}
                coordinatorProvider={coordinatorAgent?.provider}
                coordinatorModel={coordinatorAgent?.model}
                coordinatorHerdrId={coordinatorAgent?.herdr_id}
                agentSummary={agent.summary}
                agentStatus={agent.status}
                agents={allAgents}
                activeBlockedPrompts={blockedPrompts}
                blockedResolutionsByHerdrId={blockedResolutionsByHerdrId}
                onJumpToAgent={isMobile ? undefined : onJumpToAgent}
                onApproveBlock={onApproveBlock}
                pluginCards={streamPluginCards}
                onPinPluginCard={onPinPluginCard}
                onDismissPluginCard={onDismissPluginCard}
                t={t}
              />
            </ImageContext.Provider>
            {stickyPluginCards.length > 0 && (
              <div
                data-plugin-cards-sticky
                className="shrink-0 max-h-[30vh] overflow-y-auto px-3 md:px-5 pb-2 space-y-2"
              >
                {stickyPluginCards.map((card, idx) => (
                  <PluginAdeCard
                    key={card.key}
                    record={card}
                    t={t}
                    forceCollapsedByDefault={stickyPluginCards.length > 1 && idx > 0}
                    onPinChange={onPinPluginCard}
                    onDismiss={onDismissPluginCard}
                  />
                ))}
              </div>
            )}
            {isLead && blockedPrompts && blockedPrompts.length > 0 && onSelectBlockedOption && (
              <div className={isMobile
                ? 'min-w-0 max-h-[35dvh] overflow-y-auto [overflow-wrap:anywhere] [&>div]:px-2 [&_button]:min-h-10 [&_button]:max-w-full [&_button_.truncate]:whitespace-normal [&_input]:min-h-10'
                : 'contents'}>
                <StreamPromptCard
                  prompts={blockedPrompts}
                  onSelectOption={onSelectBlockedOption}
                  onOpenPty={isMobile ? undefined : (hid) => {
                    onModeChange?.('pty');
                    onJumpToAgent(hid);
                  }}
                  t={t}
                />
              </div>
            )}
            {isLead && !isAdeSupportedLead(agent.provider, agent.model) && (
              <div
                role="alert"
                className="mx-3 mb-1.5 px-3 py-2 rounded-lg flex items-start gap-2 text-[11.5px] leading-snug"
                style={{
                  backgroundColor: `${t.yellow}1a`,
                  border: `1px solid ${t.yellow}55`,
                  color: t.textPrimary,
                }}
              >
                <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: t.yellow }} />
                <span className="min-w-0 flex-1">
                  <span className="font-mono">
                    {meta.displayName}/{displayModelName(agent.model)}
                  </span>{' '}
                  is not officially supported as a Lead in ADE chat (reasoning and tool traces may be missing or
                  wrong). Use the TUI instead.
                </span>
                {onModeChange && (
                  <button
                    type="button"
                    onClick={() => onModeChange('pty')}
                    className="shrink-0 px-2 py-0.5 rounded-md font-mono text-[11px] niu-hover-surface"
                    style={{ color: t.yellow, border: `1px solid ${t.yellow}55` }}
                  >
                    Open TUI
                  </button>
                )}
              </div>
            )}
            <DraftPromptBar
              draft={promptDraft}
              isMobile={isMobile}
              key={`${sessionId}:${agent.herdr_id}`}
              imageTarget={agent.herdr_id}
              sessionId={sessionId}
              accentColor={meta.accent}
              onChange={onPromptChange}
              onSubmit={(_e, val, atts) => handleSubmit(val ?? promptDraft.get(), atts ?? [])}
              placeholder={isMobile ? `Message ${tabTitle}…` : isLead ? `Message ${tabTitle}… (type / for commands · Ctrl+Enter to send)` : `Steer ${tabTitle}… (Ctrl+Enter to send)`}
              skills={skills}
              routing={routing}
              slashCommands={slashCommands}
              onSelectSkill={(sk) => onPromptChange(`${sk.slug} `)}
              // Only the newest turn's own run counts. An older or worker run block that never got
              // its "done" would otherwise keep the spinner on after everything finished.
              working={agent.status === 'working' || latestLeadRun(transcript)?.status === 'running'}
              leadAgent={isLead}
              workingProvider={agent.provider}
              workingModel={agent.model}
              sendStatusText={sendStatusText}
              onStop={onInterrupt}
              fontSize={fontSize}
              queuedAttachments={queuedAttachments}
              onQueuedAttachmentsConsumed={onQueuedAttachmentsConsumed}
              t={t}
            />
          </>
        )}

        {isLead && footerSlot && (
          <div
            className={isMobile
              ? 'min-w-0 shrink-0 pb-1 [overflow-wrap:anywhere] [&>div]:px-2 [&>div]:flex-wrap [&>div>div]:flex-wrap [&_div]:max-w-full [&_select]:max-w-full [&_button]:max-w-full [&_button]:flex-wrap'
              : paneMode === 'stream' ? '-mt-1 pt-0.5 pb-2.5 shrink-0' : 'py-1.5 shrink-0'}
            style={{
              backgroundColor: t.bgChrome,
              borderTop: paneMode === 'stream' ? undefined : `1px solid ${t.border}`,
            }}
          >
            {footerSlot}
          </div>
        )}
      </div>
    </div>
  );
}

const noop = () => {};
const noSubscription = () => noop;
const EMPTY_DRAFT: DraftSource = { get: () => '', subscribe: noSubscription };
const sendUnavailable = async () => false;
const EMPTY_TRANSCRIPTS: Record<string, NiuTranscriptBlock[]> = {};
const EMPTY_SKILLS: SkillRecord[] = [];

export function HerdrPtyGrid({
  isMobile = false,
  agents,
  sessionId,
  sessionTitle,
  workspacePath,
  activeHerdrId,
  onFocusAgent,
  onSpawnClick,
  onRestartAgent,
  sendStatusText,
  onInterruptAgent,
  onCloseAgent,
  diffOpen,
  diffStats,
  onToggleDiff,
  diffDrawer,
  loadingLead = false,
  leadLoadState = loadingLead ? 'starting' : 'idle',
  hidePanelToggles = false,
  transcriptsByKey = EMPTY_TRANSCRIPTS,
  leadPromptDraft = EMPTY_DRAFT,
  onLeadPromptChange = noop,
  onSendToAgent = sendUnavailable,
  onApproveBlock,
  onOpenPalette,
  skills = EMPTY_SKILLS,
  routing = null,
  slashCommands = [],
  leftOpen = true,
  onToggleLeft = noop,
  onToggleRight = noop,
  fontSize = 12,
  fontFamily,
  paneGaps = false,
  onPromptReady,
  ptyFocusRequest = null,
  leadMode,
  onLeadModeChange,
  ptySlots = [null, null],
  onUnpinSlot,
  onJumpToSubagentPty,
  blockedPrompts = [],
  blockedResolutionsByHerdrId,
  onSelectBlockedOption,
  leadFooter,
  pluginCards,
  onPinPluginCard,
  onDismissPluginCard,
  queuedAttachments,
  onQueuedAttachmentsConsumed,
  t,
}: HerdrPtyGridProps) {
  const [maximizedHerdrId, setMaximizedHerdrId] = useState<string | null>(null);
  const [workerDrafts, setWorkerDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!ptyFocusRequest) return;
    setMaximizedHerdrId((prev) => (prev && prev !== ptyFocusRequest.herdrId ? ptyFocusRequest.herdrId : prev));
  }, [ptyFocusRequest]);

  const forcePtySeqFor = (herdrId: string) =>
    ptyFocusRequest && ptyFocusRequest.herdrId === herdrId ? ptyFocusRequest.seq : 0;

  const lead = agents.find((a) => a.role === 'orchestrator' || !a.parent_agent_id) || agents[0];
  const workers = lead ? agents.filter((a) => a.id !== lead.id) : [];

  useEffect(() => {
    if (!onPromptReady || !lead) return;
    if (maximizedHerdrId && maximizedHerdrId !== lead.herdr_id) {
      setMaximizedHerdrId(null);
      return;
    }
    const prompt = document.querySelector<HTMLTextAreaElement>('[data-hc-lead="true"] [data-hc-prompt="true"]');
    if (!prompt) return;
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    onPromptReady();
  }, [onPromptReady, lead, maximizedHerdrId]);

  if (!lead) {
    return (
      <div
        className="flex-1 min-h-0 flex items-center justify-center p-4 text-[13px] gap-2.5"
        style={{ backgroundColor: t.bgMain, color: t.textSecondary }}
      >
        {leadLoadState === 'restoring' ? (
          <WorkspaceSkeleton />
        ) : leadLoadState === 'starting' ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: t.yellow }} />
            <span>Starting agent session…</span>
          </>
        ) : (
          <span>Waiting for session.</span>
        )}
      </div>
    );
  }

  // Worker drafts are state of this grid, which renders again on each change: nothing to subscribe to.
  const getWorkerDraft = (hid: string): DraftSource => ({ get: () => workerDrafts[hid] || '', subscribe: noSubscription });
  const setWorkerDraft = (hid: string, val: string) =>
    setWorkerDrafts((prev) => ({ ...prev, [hid]: val }));

  const handleSubmitWorker = (hid: string, text: string, attachments: ChatAttachment[]) =>
    onSendToAgent(hid, text.trim(), attachments);

  const handleSubmitLead = (text: string, attachments: ChatAttachment[]) =>
    onSendToAgent(lead.herdr_id, text.trim(), attachments);

  const zoomedAgent = maximizedHerdrId ? agents.find((a) => a.herdr_id === maximizedHerdrId) : null;
  const visibleSlots = resolvePtySlotWorkers(workers, ptySlots);

  const leadFrameStyle: React.CSSProperties = {
    border: '1px solid rgba(156, 163, 175, 0.34)',
  };

  if (!isMobile && zoomedAgent) {
    const isLead = zoomedAgent.id === lead.id;
    const key = `${sessionId}:${zoomedAgent.herdr_id}`;
    return (
      <div className="flex-1 min-h-0 flex flex-col p-2" style={{ backgroundColor: t.bgChrome }}>
        <div
          className="flex-1 min-h-0 flex flex-col rounded-xl overflow-hidden"
          style={isLead ? leadFrameStyle : undefined}
        >
        <NiuAgentPane
          sessionId={sessionId}
          agent={zoomedAgent}
          isLead={isLead}
          sendStatusText={isLead ? sendStatusText : undefined}
          isFocused={activeHerdrId === zoomedAgent.herdr_id}
          isMaximized={true}
          forcePtySeq={forcePtySeqFor(zoomedAgent.herdr_id)}
          showLeftToggle={!hidePanelToggles && !leftOpen}
          showRightToggle={!hidePanelToggles}
          onToggleLeft={onToggleLeft}
          onToggleRight={onToggleRight}
          tabTitle={isLead ? sessionTitle || zoomedAgent.name : zoomedAgent.name || zoomedAgent.role}
          workspacePath={workspacePath}
          coordinatorTitle={sessionTitle}
          coordinatorAgent={lead}
          transcript={transcriptsByKey[key] || []}
          promptDraft={isLead ? leadPromptDraft : getWorkerDraft(zoomedAgent.herdr_id)}
          onPromptChange={
            isLead ? onLeadPromptChange : (v) => setWorkerDraft(zoomedAgent.herdr_id, v)
          }
          onSubmitPrompt={
            isLead
              ? handleSubmitLead
              : (text, atts) => handleSubmitWorker(zoomedAgent.herdr_id, text, atts)
          }
          onJumpToAgent={(hid) => {
            if (onJumpToSubagentPty && hid !== lead.herdr_id) {
              setMaximizedHerdrId(null);
              onJumpToSubagentPty(hid);
            } else {
              onFocusAgent(hid);
              setMaximizedHerdrId(hid);
            }
          }}
          onApproveBlock={
            onApproveBlock ? (b, dec) => onApproveBlock(zoomedAgent.herdr_id, b, dec) : undefined
          }
          onFocus={() => onFocusAgent(zoomedAgent.herdr_id)}
          onToggleMaximize={() => setMaximizedHerdrId(null)}
          onRestart={() => onRestartAgent(zoomedAgent.herdr_id)}
          onInterrupt={onInterruptAgent ? () => onInterruptAgent(zoomedAgent.herdr_id) : undefined}
          onClose={!isLead ? () => onCloseAgent(zoomedAgent.herdr_id) : undefined}
          onSpawnClick={onSpawnClick}
          diffOpen={isLead ? diffOpen : false}
          diffStats={isLead ? diffStats : null}
          onToggleDiff={isLead ? onToggleDiff : undefined}
          diffDrawer={isLead ? diffDrawer : undefined}
          onOpenPalette={onOpenPalette}
          skills={skills}
          routing={routing}
          slashCommands={slashCommands}
          fontSize={fontSize}
          fontFamily={fontFamily}
          controlledMode={isLead ? leadMode : 'pty'}
          onModeChange={isLead ? onLeadModeChange : undefined}
          allAgents={agents}
          blockedPrompts={isLead ? blockedPrompts : undefined}
          blockedResolutionsByHerdrId={isLead ? blockedResolutionsByHerdrId : undefined}
          onSelectBlockedOption={isLead ? onSelectBlockedOption : undefined}
          footerSlot={isLead ? leadFooter : undefined}
          pluginCards={pluginCards}
          onPinPluginCard={onPinPluginCard}
          onDismissPluginCard={onDismissPluginCard}
          queuedAttachments={isLead ? queuedAttachments : undefined}
          onQueuedAttachmentsConsumed={isLead ? onQueuedAttachmentsConsumed : undefined}
          t={t}
        />
        </div>
      </div>
    );
  }

  // In Stream mode, only the full-width Lead Stream is shown (subagent PTYs are hidden; subagent updates appear inline).
  if (isMobile || leadMode === 'stream' || visibleSlots.length === 0) {
    const key = `${sessionId}:${lead.herdr_id}`;
    return (
      <div className={isMobile ? 'flex flex-col flex-1 w-full h-full min-w-0 min-h-0' : 'flex-1 min-h-0 flex flex-col p-2'} style={{ backgroundColor: t.bgChrome }}>
        <div
          className={isMobile ? 'contents' : 'flex-1 min-h-0 flex flex-col rounded-xl overflow-hidden'}
          style={isMobile ? undefined : leadFrameStyle}
        >
        <NiuAgentPane
          isMobile={isMobile}
          sessionId={sessionId}
          agent={lead}
          isLead={true}
          sendStatusText={sendStatusText}
          isFocused={activeHerdrId === lead.herdr_id}
          isMaximized={false}
          forcePtySeq={forcePtySeqFor(lead.herdr_id)}
          showLeftToggle={!hidePanelToggles && !leftOpen}
          showRightToggle={!hidePanelToggles}
          onToggleLeft={onToggleLeft}
          onToggleRight={onToggleRight}
          tabTitle={sessionTitle || lead.name}
          workspacePath={workspacePath}
          coordinatorTitle={sessionTitle}
          coordinatorAgent={lead}
          transcript={transcriptsByKey[key] || []}
          promptDraft={leadPromptDraft}
          onPromptChange={onLeadPromptChange}
          onSubmitPrompt={handleSubmitLead}
          onJumpToAgent={(hid) => {
            if (onJumpToSubagentPty && hid !== lead.herdr_id) {
              onJumpToSubagentPty(hid);
            } else {
              onFocusAgent(hid);
            }
          }}
          onApproveBlock={
            onApproveBlock ? (b, dec) => onApproveBlock(lead.herdr_id, b, dec) : undefined
          }
          onFocus={() => onFocusAgent(lead.herdr_id)}
          onToggleMaximize={() => setMaximizedHerdrId(lead.herdr_id)}
          onRestart={() => onRestartAgent(lead.herdr_id)}
          onInterrupt={onInterruptAgent ? () => onInterruptAgent(lead.herdr_id) : undefined}
          onSpawnClick={onSpawnClick}
          diffOpen={diffOpen}
          diffStats={diffStats}
          onToggleDiff={onToggleDiff}
          diffDrawer={diffDrawer}
          onOpenPalette={onOpenPalette}
          skills={skills}
          routing={routing}
          slashCommands={slashCommands}
          fontSize={fontSize}
          fontFamily={fontFamily}
          controlledMode={isMobile ? 'stream' : leadMode}
          onModeChange={isMobile ? undefined : onLeadModeChange}
          allAgents={agents}
          blockedPrompts={blockedPrompts}
          blockedResolutionsByHerdrId={blockedResolutionsByHerdrId}
          onSelectBlockedOption={onSelectBlockedOption}
          footerSlot={leadFooter}
          pluginCards={pluginCards}
          onPinPluginCard={onPinPluginCard}
          onDismissPluginCard={onDismissPluginCard}
          queuedAttachments={queuedAttachments}
          onQueuedAttachmentsConsumed={onQueuedAttachmentsConsumed}
          t={t}
        />
        </div>
      </div>
    );
  }

  const leadKey = `${sessionId}:${lead.herdr_id}`;

  return (
    <div
      className={`flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] ${paneGaps ? 'gap-2.5 p-2.5' : 'gap-2 p-2'}`}
      style={{ backgroundColor: t.bgChrome }}
    >
      {/* Left column: Bigger Main Lead PTY Pane with crisp grayish border */}
      <div
        className="min-h-0 flex flex-col rounded-xl overflow-hidden"
        style={leadFrameStyle}
      >
        <NiuAgentPane
          sessionId={sessionId}
          agent={lead}
          isLead={true}
          sendStatusText={sendStatusText}
          isFocused={activeHerdrId === lead.herdr_id}
          isMaximized={false}
          forcePtySeq={forcePtySeqFor(lead.herdr_id)}
          showLeftToggle={!hidePanelToggles && !leftOpen}
          showRightToggle={false}
          onToggleLeft={onToggleLeft}
          tabTitle={sessionTitle || lead.name}
          workspacePath={workspacePath}
          coordinatorTitle={sessionTitle}
          coordinatorAgent={lead}
          transcript={transcriptsByKey[leadKey] || []}
          promptDraft={leadPromptDraft}
          onPromptChange={onLeadPromptChange}
          onSubmitPrompt={handleSubmitLead}
          onJumpToAgent={(hid) => {
            if (onJumpToSubagentPty && hid !== lead.herdr_id) {
              onJumpToSubagentPty(hid);
            } else {
              onFocusAgent(hid);
            }
          }}
          onApproveBlock={
            onApproveBlock ? (b, dec) => onApproveBlock(lead.herdr_id, b, dec) : undefined
          }
          onFocus={() => onFocusAgent(lead.herdr_id)}
          onToggleMaximize={() => setMaximizedHerdrId(lead.herdr_id)}
          onRestart={() => onRestartAgent(lead.herdr_id)}
          onInterrupt={onInterruptAgent ? () => onInterruptAgent(lead.herdr_id) : undefined}
          onSpawnClick={onSpawnClick}
          diffOpen={diffOpen}
          diffStats={diffStats}
          onToggleDiff={onToggleDiff}
          diffDrawer={diffDrawer}
          onOpenPalette={onOpenPalette}
          skills={skills}
          routing={routing}
          slashCommands={slashCommands}
          fontSize={fontSize}
          fontFamily={fontFamily}
          controlledMode={leadMode}
          onModeChange={onLeadModeChange}
          allAgents={agents}
          blockedPrompts={blockedPrompts}
          blockedResolutionsByHerdrId={blockedResolutionsByHerdrId}
          onSelectBlockedOption={onSelectBlockedOption}
          footerSlot={leadFooter}
          pluginCards={pluginCards}
          onPinPluginCard={onPinPluginCard}
          onDismissPluginCard={onDismissPluginCard}
          queuedAttachments={queuedAttachments}
          onQueuedAttachmentsConsumed={onQueuedAttachmentsConsumed}
          t={t}
        />
      </div>

      {/* Right column: Up to 2 smaller borderless filled subagent PTY viewports (View 1 & View 2) */}
      <div className={`min-h-0 flex flex-col ${paneGaps ? 'gap-2.5' : 'gap-2'}`}>
        {visibleSlots.map(({ worker, slotIndex, pinned }, idx) => {
          const wKey = `${sessionId}:${worker.herdr_id}`;
          return (
            <div
              key={worker.id}
              className="flex-1 min-h-0 flex flex-col rounded-xl overflow-hidden"
              style={{ backgroundColor: t.bgMain }}
            >
              <NiuAgentPane
                sessionId={sessionId}
                agent={worker}
                isLead={false}
                isFocused={activeHerdrId === worker.herdr_id}
                isMaximized={false}
                forcePtySeq={forcePtySeqFor(worker.herdr_id)}
                showRightToggle={!hidePanelToggles && idx === 0}
                onToggleRight={onToggleRight}
                tabTitle={worker.name || worker.role || worker.herdr_id}
                workspacePath={workspacePath}
                coordinatorTitle={sessionTitle}
                coordinatorAgent={lead}
                transcript={transcriptsByKey[wKey] || []}
                promptDraft={getWorkerDraft(worker.herdr_id)}
                onPromptChange={(v) => setWorkerDraft(worker.herdr_id, v)}
                onSubmitPrompt={(text, atts) => handleSubmitWorker(worker.herdr_id, text, atts)}
                onJumpToAgent={onFocusAgent}
                onApproveBlock={
                  onApproveBlock ? (b, dec) => onApproveBlock(worker.herdr_id, b, dec) : undefined
                }
                onFocus={() => onFocusAgent(worker.herdr_id)}
                onToggleMaximize={() => setMaximizedHerdrId(worker.herdr_id)}
                onRestart={() => onRestartAgent(worker.herdr_id)}
                onInterrupt={onInterruptAgent ? () => onInterruptAgent(worker.herdr_id) : undefined}
                onClose={() => onCloseAgent(worker.herdr_id)}
                onSpawnClick={onSpawnClick}
                onOpenPalette={onOpenPalette}
                skills={skills}
                fontSize={fontSize}
                fontFamily={fontFamily}
                controlledMode="pty"
                slotBadge={{
                  index: (slotIndex + 1) as 1 | 2,
                  pinned,
                  onUnpin: onUnpinSlot ? () => onUnpinSlot(slotIndex) : undefined,
                }}
                t={t}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
