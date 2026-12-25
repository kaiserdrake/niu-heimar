import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FlaskConical,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ProviderIcon } from '../HerdrChat';
import { copyTextToClipboard } from '../lib/clipboard';
import { formatRelativeShort } from '../lib/format';
import { LiveText } from '../lib/liveText';
import type { ThemeTokens } from '../theme';
import type { ResearchTopicSummary } from '../types';

export interface ResearchTopicsSidebarProps {
  topics: ResearchTopicSummary[];
  selectedTopicId: string | null;
  ephemeralMessageCount: number;
  ephemeralTitle: string;
  ephemeralProvider: string;
  ephemeralModel: string;
  refreshingTopicIds: Record<string, string | null>;
  onSelectEphemeral: () => void;
  onNewEphemeral: () => void;
  onSaveEphemeral: () => void;
  onClearEphemeral: () => void;
  onSelectTopic: (topicId: string) => void;
  onRefreshTopic: (topicId: string) => void;
  onTogglePin: (topic: ResearchTopicSummary) => void;
  onRenameTopic: (topicId: string, nextTitle: string) => Promise<void> | void;
  onToggleArchive: (topic: ResearchTopicSummary) => void;
  onDeleteTopic: (topic: ResearchTopicSummary) => void;
  onNotify?: (msg: string) => void;
  t: ThemeTokens;
}

function compareTopics(a: ResearchTopicSummary, b: ResearchTopicSummary): number {
  const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
  if (pinDiff !== 0) return pinDiff;
  return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
}

export function ResearchTopicsSidebar({
  topics,
  selectedTopicId,
  ephemeralMessageCount,
  ephemeralTitle,
  ephemeralProvider,
  ephemeralModel,
  refreshingTopicIds,
  onSelectEphemeral,
  onNewEphemeral,
  onSaveEphemeral,
  onClearEphemeral,
  onSelectTopic,
  onRefreshTopic,
  onTogglePin,
  onRenameTopic,
  onToggleArchive,
  onDeleteTopic,
  onNotify,
  t,
}: ResearchTopicsSidebarProps) {
  const [draftMenuOpen, setDraftMenuOpen] = useState(false);
  const draftButton = React.useRef<HTMLButtonElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [topicMenuId, setTopicMenuId] = useState<string | null>(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchesTopic = (topic: ResearchTopicSummary) => {
    if (!normalizedQuery) return true;
    const hay = [
      topic.id,
      topic.title,
      topic.query_prompt,
      ...(Array.isArray(topic.tags) ? topic.tags : []),
    ]
      .join(' ')
      .toLowerCase();
    return normalizedQuery.split(/\s+/).every((tok) => hay.includes(tok));
  };

  const { activeTopics, archivedTopics } = useMemo(() => {
    const active: ResearchTopicSummary[] = [];
    const archived: ResearchTopicSummary[] = [];
    for (const topic of topics) {
      if (!matchesTopic(topic)) continue;
      if (topic.archived) archived.push(topic);
      else active.push(topic);
    }
    active.sort(compareTopics);
    archived.sort(compareTopics);
    return { activeTopics: active, archivedTopics: archived };
  }, [topics, normalizedQuery]);

  const showEphemeralRow = selectedTopicId === null || ephemeralMessageCount > 0;

  const startRename = (topic: ResearchTopicSummary) => {
    setRenamingId(topic.id);
    setRenameDraft(topic.title);
  };

  const commitRename = async (topic: ResearchTopicSummary) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === topic.title) return;
    await onRenameTopic(topic.id, trimmed);
  };

  const handleCopyCommand = async (topicId: string) => {
    const cmd = `/research ${topicId}`;
    const ok = await copyTextToClipboard(cmd);
    if (ok) {
      setCopiedId(topicId);
      onNotify?.(`Copied ${cmd}`);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === topicId ? null : cur));
      }, 1500);
    }
  };

  const renderTopicRow = (topic: ResearchTopicSummary, isArchived: boolean) => {
    const isSelected = selectedTopicId === topic.id;
    const isMenuTarget = topicMenuId === topic.id;
    const isRefreshing = topic.id in refreshingTopicIds;
    const isRenaming = renamingId === topic.id;
    const relTime = formatRelativeShort(topic.updated_at);

    return (
      <div
        key={topic.id}
        onClick={() => {
          if (!isRenaming) onSelectTopic(topic.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setTopicMenuId(topic.id);
        }}
        className={`group rounded-lg px-2 py-1.5 cursor-pointer transition-colors ${
          isArchived ? 'opacity-75 hover:opacity-100' : ''
        }`}
        style={{
          backgroundColor: isSelected ? t.bgElevated : 'transparent',
          border: `1px solid ${isSelected ? t.border : 'transparent'}`,
          outline: isMenuTarget ? `1.5px dotted ${t.blue}` : undefined,
          outlineOffset: isMenuTarget ? -1 : undefined,
        }}
      >
        <div className="flex items-start gap-1.5 min-w-0">
          <span className="mt-0.5 shrink-0 flex items-center justify-center w-4 h-4">
            {isRefreshing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: t.cyan }} />
            ) : (
              <ProviderIcon provider={topic.provider} model={topic.model} size={13} t={t} />
            )}
          </span>

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1 min-w-0">
              {Boolean(topic.pinned) && !isArchived && (
                <Pin className="w-2.5 h-2.5 shrink-0" style={{ color: t.yellow }} />
              )}
              {isRenaming ? (
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => void commitRename(topic)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitRename(topic);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setRenamingId(null);
                    }
                  }}
                  className="w-full px-1 py-0.5 rounded text-[11.5px] outline-none"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.blue}`,
                    color: t.textPrimary,
                  }}
                />
              ) : (
                <span
                  className="text-[11.5px] font-medium truncate flex-1"
                  style={{ color: isSelected ? t.textPrimary : t.textSecondary }}
                  title={topic.title}
                >
                  {topic.title}
                </span>
              )}
              {Boolean(topic.unread_updates) && !isRefreshing && (
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: t.cyan }}
                  title="New refresh updates available"
                />
              )}
            </div>

            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-mono min-w-0" style={{ color: t.textMuted }}>
              <span className="truncate">{topic.id}</span>
              {relTime && <span>· <LiveText read={() => formatRelativeShort(topic.updated_at)} /></span>}
              {Boolean(topic.tracking_enabled) && (
                <span
                  className="px-1 py-0 rounded text-[9px] font-sans font-medium shrink-0"
                  style={{ backgroundColor: `${t.purple}22`, color: t.purple }}
                >
                  Tracked
                </span>
              )}
            </div>
          </div>
        </div>

        {!isRenaming && (
          <div className="relative ml-auto w-fit -mt-5" onClick={(e) => e.stopPropagation()}>
            <button type="button" aria-label={`${topic.title} actions`} aria-expanded={topicMenuId === topic.id}
              onClick={() => setTopicMenuId((id) => id === topic.id ? null : topic.id)}
              onBlur={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) setTopicMenuId(null); }}
              className={`p-1 rounded niu-hover-surface transition-opacity ${isSelected || topicMenuId === topic.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}
              style={{ color: t.textMuted }}>
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {topicMenuId === topic.id && (
              <div onMouseDown={(e) => e.preventDefault()} className="absolute right-0 top-full z-20 w-40 rounded-lg p-1 shadow-lg text-[11px]"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
            {!isArchived && <button type="button" disabled={isRefreshing} onClick={() => { setTopicMenuId(null); onRefreshTopic(topic.id); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface disabled:opacity-40" style={{ color: t.cyan }}><RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} /> Refresh</button>}
            {!isArchived && (
              <button
                type="button"
                onClick={() => { setTopicMenuId(null); onTogglePin(topic); }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
                style={{ color: topic.pinned ? t.yellow : t.textMuted }}
                title={topic.pinned ? 'Unpin topic' : 'Pin topic'}
                aria-label={topic.pinned ? 'Unpin topic' : 'Pin topic'}
              >
                {topic.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />} {topic.pinned ? 'Unpin' : 'Pin'}
              </button>
            )}
            <button
              type="button"
              onClick={() => { setTopicMenuId(null); startRename(topic); }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
              style={{ color: t.textMuted }}
              title="Rename topic"
              aria-label="Rename topic"
            >
              <Pencil className="w-3 h-3" /> Rename
            </button>
            <button
              type="button"
              onClick={() => { setTopicMenuId(null); void handleCopyCommand(topic.id); }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
              style={{ color: copiedId === topic.id ? t.green : t.textMuted }}
              title={`Copy /research ${topic.id}`}
              aria-label={`Copy /research ${topic.id}`}
            >
              {copiedId === topic.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copiedId === topic.id ? 'Copied' : 'Copy command'}
            </button>
            <button
              type="button"
              onClick={() => { setTopicMenuId(null); onToggleArchive(topic); }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
              style={{ color: isArchived ? t.green : t.textMuted }}
              title={isArchived ? 'Unarchive topic' : 'Archive topic'}
              aria-label={isArchived ? 'Unarchive topic' : 'Archive topic'}
            >
              {isArchived ? <ArchiveRestore className="w-3 h-3" /> : <Archive className="w-3 h-3" />} {isArchived ? 'Unarchive' : 'Archive'}
            </button>
            <button
              type="button"
              onClick={() => { setTopicMenuId(null); onDeleteTopic(topic); }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
              style={{ color: t.red }}
              title="Delete topic"
              aria-label="Delete topic"
            >
              <Trash2 className="w-3 h-3" /> Delete
            </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-1.5">
      {/* Header */}
      <div className="px-1.5 mb-2 flex items-center justify-between">
        <span
          className="text-[10.5px] font-semibold uppercase tracking-wider flex items-center gap-1.5"
          style={{ color: t.textMuted }}
        >
          <FlaskConical className="w-3 h-3" style={{ color: t.purple }} />
          RESEARCH TOPICS
        </span>
        <button
          type="button"
          onClick={onNewEphemeral}
          className="p-1 rounded niu-hover-surface transition-colors"
          style={{ color: t.textMuted }}
          title="New ephemeral research"
          aria-label="New ephemeral research"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Search filter */}
      <div className="relative">
        <Search
          className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
          style={{ color: t.textMuted }}
        />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter topics, tags, ID..."
          aria-label="Filter research topics"
          className="w-full h-7 pl-7 pr-6 rounded-lg text-[11px] outline-none"
          style={{
            backgroundColor: t.bgMain,
            border: `1px solid ${t.borderSubtle}`,
            color: t.textPrimary,
          }}
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:opacity-80"
            style={{ color: t.textMuted }}
            aria-label="Clear filter"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Ephemeral Draft Row */}
      {showEphemeralRow && (
        <div
          onClick={onSelectEphemeral}
          onContextMenu={(e) => {
            e.preventDefault();
            draftButton.current?.focus();
            setDraftMenuOpen(true);
          }}
          className="group rounded-lg px-2 py-1.5 cursor-pointer transition-colors niu-hover-surface"
          style={{
            backgroundColor: selectedTopicId === null ? t.bgElevated : 'transparent',
            border: `1px solid ${selectedTopicId === null ? t.border : 'transparent'}`,
            outline: draftMenuOpen ? `1.5px dotted ${t.blue}` : undefined,
            outlineOffset: draftMenuOpen ? -1 : undefined,
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
            <span className="text-[11.5px] font-medium truncate flex-1" style={{ color: t.textPrimary }}>
              {ephemeralTitle || 'Ephemeral Draft'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span
              className="text-[9.5px] font-mono px-1.5 py-0.5 rounded"
              style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
            >
              Unsaved · Ephemeral
            </span>
            <div
              className="relative"
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setDraftMenuOpen(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDraftMenuOpen(false);
                  draftButton.current?.focus();
                }
              }}
            >
              <button
                ref={draftButton}
                type="button"
                aria-label="Ephemeral Draft menu"
                aria-expanded={draftMenuOpen}
                onClick={(e) => {
                  e.currentTarget.focus();
                  setDraftMenuOpen((open) => !open);
                }}
                className={`p-1 rounded niu-hover-surface transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${
                  selectedTopicId === null || draftMenuOpen ? 'opacity-100' : 'opacity-0'
                }`}
                style={{ color: t.textMuted }}
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
              {draftMenuOpen && (
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute right-0 top-full z-20 w-36 rounded-lg p-1 shadow-lg text-[11px]"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                >
                  <button
                    type="button"
                    disabled={!ephemeralMessageCount}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface disabled:opacity-40"
                    style={{ color: t.textPrimary }}
                    onClick={() => {
                      setDraftMenuOpen(false);
                      onSaveEphemeral();
                    }}
                  >
                    <Save className="w-3 h-3" /> Save Topic
                  </button>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 niu-hover-surface"
                    style={{ color: t.red }}
                    onClick={() => {
                      setDraftMenuOpen(false);
                      onClearEphemeral();
                    }}
                  >
                    <Trash2 className="w-3 h-3" /> Clear Draft
                  </button>
                </div>
              )}
            </div>
          </div>
          {ephemeralProvider && (
            <div className="flex items-center gap-1.5 text-[10px] font-mono truncate" style={{ color: t.textMuted }}>
              <ProviderIcon provider={ephemeralProvider} model={ephemeralModel} size={11} t={t} />
              <span className="truncate">{ephemeralModel || ephemeralProvider}</span>
              {ephemeralMessageCount > 0 && (
                <span className="ml-auto shrink-0">{ephemeralMessageCount} msg</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Saved Active Topics */}
      <div className="space-y-1">
        {activeTopics.length === 0 ? (
          <div className="px-2 py-3 text-[11px] text-center" style={{ color: t.textMuted }}>
            {normalizedQuery
              ? `No topics matching "${searchQuery}"`
              : 'No saved topics yet. Save an ephemeral chat to keep & refresh it.'}
          </div>
        ) : (
          activeTopics.map((topic) => renderTopicRow(topic, false))
        )}
      </div>

      {/* Collapsible Archived Section */}
      {archivedTopics.length > 0 && (
        <div className="pt-2" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
          <button
            type="button"
            onClick={() => setArchivedOpen((o) => !o)}
            className="w-full px-1.5 mb-2 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider rounded niu-hover-surface"
            style={{ color: t.textMuted }}
            aria-expanded={archivedOpen}
          >
            <span className="flex items-center gap-1">
              {archivedOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Archived ({archivedTopics.length})
            </span>
          </button>
          {archivedOpen && (
            <div className="space-y-0.5">
              {archivedTopics.map((topic) => renderTopicRow(topic, true))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
