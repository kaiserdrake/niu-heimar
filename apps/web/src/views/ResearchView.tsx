import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileDown,
  FlaskConical,
  Globe,
  GlobeLock,
  History,
  Link2,
  Loader2,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Reply,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import { ProviderIcon } from '../HerdrChat';
import { AttachmentList } from '../components/AttachmentList';
import { HerdrTerminalPromptBar, type PromptSlashCommand } from '../components/HerdrTerminalPromptBar';
import { NotesTree, useNoteTree } from '../components/notes/NotesTree';
import { Markdown } from '../components/notes/Markdown';
import { copyTextToClipboard } from '../lib/clipboard';
import { formatRelativeShort } from '../lib/format';
import { ResearchModelSelector } from '../components/ResearchModelSelector';
import {
  getTopicIdsReferencedByAutomation,
  summarizeTrigger,
  type NormalizedAutomation,
} from '../components/automation/helpers';
import type { ThemeTokens } from '../theme';
import type {
  ChatAttachment,
  DomainName,
  ProviderEntry,
  ResearchCitation,
  ResearchGroundingMode,
  ResearchMessageRecord,
  ResearchRunRecord,
  ResearchTopicRecord,
  ResearchTopicSummary,
  RoutingConfig,
} from '../types';

export interface EphemeralResearchMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
  citations?: ResearchCitation[];
  searchQueries?: string[];
  provider?: string;
  model?: string;
  groundingUsed?: boolean;
  createdAt: string;
}

export interface EphemeralResearchDraft {
  draftTitle: string;
  provider: string;
  model: string;
  grounding: ResearchGroundingMode;
  messages: EphemeralResearchMessage[];
}

export interface ResearchViewProps {
  isMobile?: boolean;
  domain?: DomainName;
  topics: ResearchTopicSummary[];
  selectedTopicId: string | null;
  ephemeralDraft: EphemeralResearchDraft;
  onEphemeralDraftChange: React.Dispatch<React.SetStateAction<EphemeralResearchDraft>>;
  onClearEphemeral: () => void;
  onSaveEphemeral: (customTitle?: string) => Promise<ResearchTopicRecord | null>;
  onSelectTopic: (topicId: string) => void;
  onSelectEphemeral: () => void;
  onReloadTopics: () => Promise<void>;
  onDeleteTopic: (topic: ResearchTopicSummary) => void;
  onToggleArchiveTopic?: (topic: ResearchTopicSummary) => Promise<void>;
  onRefreshTopic: (topicId: string) => Promise<void>;
  onCancelRefresh: (topicId: string, runId: string) => Promise<void>;
  refreshingTopicIds: Record<string, string | null>;
  topicRefreshSeq: number;
  pendingPrompt: { text: string; seq: number } | null;
  onPendingPromptHandled: (seq: number) => void;
  onDispatchResearchCommand: (rawArg: string, opts?: { fromResearchView?: boolean }) => void;
  providers: ProviderEntry[];
  routing: RoutingConfig | null;
  leftOpen: boolean;
  onOpenLeft: () => void;
  onOpenProviders: () => void;
  onOpenRouting: () => void;
  onOpenVaultNote?: (noteId: string) => void;
  automations?: NormalizedAutomation[];
  onOpenAutomation?: (automationId: string) => void;
  onNotify?: (msg: string) => void;
  nowTick: number;
  fontSize?: number;
  t: ThemeTokens;
}

type ThreadMessage = ResearchMessageRecord | EphemeralResearchMessage;
type ReplyTarget = Pick<EphemeralResearchMessage, 'id' | 'role'> & { snippet: string };

type ResearchTab = 'thread' | 'brief' | 'sources';

function isResearchCapable(p: ProviderEntry): boolean {
  if (!p.enabled) return false;
  if (Array.isArray(p.capabilities)) return p.capabilities.includes('research');
  return p.transport === 'gemini-http' || p.transport === 'ollama-http' || p.transport === 'openai-http';
}

function providerSupportsNativeGrounding(p: ProviderEntry | undefined): boolean {
  return p?.transport === 'gemini-http';
}

function getDomain(url: string, fallback?: string): string {
  if (fallback) return fallback;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function formatDateShort(ts?: string | null): string {
  if (!ts) return '';
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ts.trim())
    ? `${ts.trim().replace(' ', 'T')}Z`
    : ts.trim();
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

async function readSseStream(
  url: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  onEvent: (ev: SseEvent) => void
): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const raw = (await res.text()).trim();
    let msg = `HTTP ${res.status}`;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { error?: string; message?: string };
        msg = parsed.error || parsed.message || raw;
      } catch {
        msg = raw;
      }
    }
    throw new Error(msg);
  }

  if (!res.body) {
    throw new Error('Empty response stream from hub');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown> = {};
    try {
      const json = JSON.parse(rawData);
      parsed = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : { value: json };
    } catch {
      parsed = { text: rawData };
    }
    const eventType = eventName !== 'message' ? eventName : (typeof parsed.type === 'string' ? parsed.type : 'message');
    onEvent({ event: eventType, data: parsed });
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.search(/\r?\n\r?\n/);
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx);
      const match = /\r?\n\r?\n/.exec(buffer.slice(sepIdx));
      buffer = buffer.slice(sepIdx + (match ? match[0].length : 2));
      if (block.trim()) flushBlock(block);
      sepIdx = buffer.search(/\r?\n\r?\n/);
    }
  }
  if (buffer.trim()) flushBlock(buffer);
}

function CitationPanel({
  citations,
  searchQueries,
  t,
}: {
  citations: ResearchCitation[];
  searchQueries: string[];
  t: ThemeTokens;
}) {
  const [expanded, setExpanded] = useState(citations.length <= 4);

  if (citations.length === 0 && searchQueries.length === 0) return null;

  return (
    <div className="mt-2.5 space-y-1.5">
      {searchQueries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <Search className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
          {searchQueries.map((q, i) => (
            <span
              key={`${q}-${i}`}
              className="px-2 py-0.5 rounded-full text-[10.5px] font-mono"
              style={{
                backgroundColor: `${t.cyan}14`,
                border: `1px solid ${t.cyan}33`,
                color: t.cyan,
              }}
            >
              {q}
            </span>
          ))}
        </div>
      )}

      {citations.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-mono hover:opacity-80"
            style={{ color: t.textSecondary }}
          >
            {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            <Link2 className="w-3 h-3" style={{ color: t.blue }} />
            <span>Sources ({citations.length})</span>
          </button>

          {expanded && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {citations.map((c, idx) => {
                const domain = getDomain(c.url, c.domain);
                return (
                  <a
                    key={`${c.url}-${idx}`}
                    href={c.url}
                    target="_blank"
                    rel="noreferrer"
                    title={c.snippet ? `${c.title}\n${c.snippet}` : c.url}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] max-w-[260px] transition-opacity hover:opacity-90"
                    style={{
                      backgroundColor: t.bgElevated,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                    }}
                  >
                    <span
                      className="text-[9.5px] font-mono px-1 rounded shrink-0"
                      style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                    >
                      {idx + 1}
                    </span>
                    <span className="truncate font-medium">{c.title || domain}</span>
                    <span className="text-[10px] font-mono shrink-0" style={{ color: t.textMuted }}>
                      {domain}
                    </span>
                    <ExternalLink className="w-2.5 h-2.5 shrink-0" style={{ color: t.textMuted }} />
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ResearchView({
  isMobile = false,
  domain = 'PERSONAL',
  topics,
  selectedTopicId,
  ephemeralDraft,
  onEphemeralDraftChange,
  onClearEphemeral,
  onSaveEphemeral,
  onSelectTopic,
  onSelectEphemeral,
  onReloadTopics,
  onDeleteTopic,
  onRefreshTopic,
  onCancelRefresh,
  refreshingTopicIds,
  topicRefreshSeq,
  pendingPrompt,
  onPendingPromptHandled,
  onDispatchResearchCommand,
  providers,
  routing,
  leftOpen,
  onOpenLeft,
  onOpenProviders,
  onOpenRouting,
  onOpenVaultNote,
  automations = [],
  onOpenAutomation,
  onNotify,
  nowTick,
  fontSize,
  t,
}: ResearchViewProps) {
  const [notesOpen, setNotesOpen] = useState(() => window.innerWidth >= 1280);
  const noteTree = useNoteTree(domain, undefined, 'sidebar');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const openNote = (id: string) => onOpenVaultNote?.(id);
  const [activeTab, setActiveTab] = useState<ResearchTab>('thread');
  const [topicDetail, setTopicDetail] = useState<ResearchTopicRecord | null>(null);
  const [topicMessages, setTopicMessages] = useState<ResearchMessageRecord[]>([]);
  const [topicRuns, setTopicRuns] = useState<ResearchRunRecord[]>([]);
  const [loadingTopic, setLoadingTopic] = useState(false);

  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingCitations, setStreamingCitations] = useState<ResearchCitation[]>([]);
  const [streamingQueries, setStreamingQueries] = useState<string[]>([]);
  const [streamingNotice, setStreamingNotice] = useState<string | null>(null);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [inlineTopicListOpen, setInlineTopicListOpen] = useState(false);

  const [savingTopic, setSavingTopic] = useState(false);
  const [exportingNote, setExportingNote] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [queryPromptDraft, setQueryPromptDraft] = useState('');
  const [savingQueryPrompt, setSavingQueryPrompt] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string>('latest');

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastHandledPromptSeqRef = useRef<number>(0);

  const researchProviders = useMemo(() => providers.filter(isResearchCapable), [providers]);

  const activeProviderId = selectedTopicId
    ? topicDetail?.provider || routing?.researchDefault?.provider || researchProviders[0]?.id || 'gemini-api'
    : ephemeralDraft.provider || routing?.researchDefault?.provider || researchProviders[0]?.id || 'gemini-api';

  const activeProvider = useMemo(
    () => researchProviders.find((p) => p.id === activeProviderId) || providers.find((p) => p.id === activeProviderId),
    [researchProviders, providers, activeProviderId]
  );

  const activeModel = selectedTopicId
    ? topicDetail?.model || routing?.researchDefault?.model || activeProvider?.defaultModel || ''
    : ephemeralDraft.model || routing?.researchDefault?.model || activeProvider?.defaultModel || '';

  const activeGroundingOn = selectedTopicId
    ? Boolean(topicDetail?.grounding_enabled ?? 1)
    : ephemeralDraft.grounding !== 'off';

  const hasNativeGrounding = providerSupportsNativeGrounding(activeProvider);

  const isLegacyDefault = routing?.researchDefault?.provider === 'gemini-neon';
  const hasReadyResearchProvider = useMemo(
    () =>
      researchProviders.some((p) => {
        if (p.apiKey?.required && !p.apiKey.configured) return false;
        return true;
      }),
    [researchProviders]
  );

  const showConfigBanner = isLegacyDefault || !hasReadyResearchProvider;

  const isTopicRefreshing = selectedTopicId ? selectedTopicId in refreshingTopicIds : false;
  const activeRefreshRunId = selectedTopicId ? refreshingTopicIds[selectedTopicId] ?? null : null;
  const topicLoadSeqRef = useRef(0);

  useEffect(() => {
    setReplyTo(null);
    setEdit(null);
  }, [selectedTopicId, selectedTopicId ? null : ephemeralDraft.messages[0]?.id]);

  const loadTopicDetail = useCallback(
    async (id: string, markRead = true) => {
      const seq = ++topicLoadSeqRef.current;
      setLoadingTopic(true);
      setResearchError(null);
      try {
        const qs = markRead ? '?markRead=1' : '';
        const res = await hubFetch<{
          topic: ResearchTopicRecord;
          messages: ResearchMessageRecord[];
          runs: ResearchRunRecord[];
        }>(`/api/research/topics/${encodeURIComponent(id)}${qs}`);
        if (seq !== topicLoadSeqRef.current) return;
        setTopicDetail(res.topic);
        setTopicMessages(res.messages || []);
        setTopicRuns(res.runs || []);
        setQueryPromptDraft(res.topic.query_prompt || '');
        if (markRead && res.topic.unread_updates === 0) {
          void onReloadTopics();
        }
      } catch (err: unknown) {
        if (seq !== topicLoadSeqRef.current) return;
        setResearchError(`Failed to load topic: ${errorMessage(err)}`);
      } finally {
        if (seq === topicLoadSeqRef.current) setLoadingTopic(false);
      }
    },
    [onReloadTopics]
  );

  useEffect(() => {
    setInlineTopicListOpen(false);
    setResearchError(null);
    setStreamingNotice(null);
    setEditingTitle(false);
    setSelectedRunId('latest');
    if (!selectedTopicId) {
      topicLoadSeqRef.current += 1;
      setLoadingTopic(false);
      setTopicDetail(null);
      setTopicMessages([]);
      setTopicRuns([]);
      setActiveTab('thread');
      return;
    }
    void loadTopicDetail(selectedTopicId, true);
  }, [selectedTopicId, loadTopicDetail]);

  useEffect(() => {
    if (!selectedTopicId || topicRefreshSeq === 0) return;
    void loadTopicDetail(selectedTopicId, false);
  }, [topicRefreshSeq, selectedTopicId, loadTopicDetail]);

  useEffect(() => {
    if (activeTab === 'thread' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [ephemeralDraft.messages.length, topicMessages.length, streamingText, inlineTopicListOpen, activeTab]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleStopStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const handleModelChange = async (nextProviderId: string, nextModel: string) => {
    if (!selectedTopicId) {
      onEphemeralDraftChange((prev) => ({
        ...prev,
        provider: nextProviderId,
        model: nextModel,
      }));
      return;
    }
    try {
      const res = await hubFetch<{ topic: ResearchTopicRecord }>(
        `/api/research/topics/${encodeURIComponent(selectedTopicId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ provider: nextProviderId, model: nextModel }),
        }
      );
      setTopicDetail(res.topic);
      void onReloadTopics();
    } catch (err: unknown) {
      setResearchError(`Failed to update model: ${errorMessage(err)}`);
    }
  };

  const handleToggleGrounding = async () => {
    const nextOn = !activeGroundingOn;
    if (!selectedTopicId) {
      onEphemeralDraftChange((prev) => ({
        ...prev,
        grounding: nextOn ? 'auto' : 'off',
      }));
      return;
    }
    try {
      const res = await hubFetch<{ topic: ResearchTopicRecord }>(
        `/api/research/topics/${encodeURIComponent(selectedTopicId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ groundingEnabled: nextOn }),
        }
      );
      setTopicDetail(res.topic);
      void onReloadTopics();
    } catch (err: unknown) {
      setResearchError(`Failed to update web search setting: ${errorMessage(err)}`);
    }
  };

  const handleToggleTracking = async () => {
    if (!topicDetail) return;
    try {
      const res = await hubFetch<{ topic: ResearchTopicRecord }>(
        `/api/research/topics/${encodeURIComponent(topicDetail.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ trackingEnabled: !topicDetail.tracking_enabled }),
        }
      );
      setTopicDetail(res.topic);
      void onReloadTopics();
    } catch (err: unknown) {
      setResearchError(`Failed to update tracking: ${errorMessage(err)}`);
    }
  };

  const handleCommitTitle = async () => {
    if (!topicDetail) {
      setEditingTitle(false);
      return;
    }
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === topicDetail.title) return;
    try {
      const res = await hubFetch<{ topic: ResearchTopicRecord }>(
        `/api/research/topics/${encodeURIComponent(topicDetail.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ title: trimmed }),
        }
      );
      setTopicDetail(res.topic);
      void onReloadTopics();
    } catch (err: unknown) {
      setResearchError(`Failed to rename topic: ${errorMessage(err)}`);
    }
  };

  const handleSaveQueryPrompt = async () => {
    if (!topicDetail) return;
    setSavingQueryPrompt(true);
    setResearchError(null);
    try {
      const res = await hubFetch<{ topic: ResearchTopicRecord }>(
        `/api/research/topics/${encodeURIComponent(topicDetail.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ queryPrompt: queryPromptDraft.trim() }),
        }
      );
      setTopicDetail(res.topic);
      onNotify?.('Standing query saved');
      void onReloadTopics();
    } catch (err: unknown) {
      setResearchError(`Failed to save query prompt: ${errorMessage(err)}`);
    } finally {
      setSavingQueryPrompt(false);
    }
  };

  const handleExportToVault = async () => {
    if (!topicDetail || exportingNote) return;
    setExportingNote(true);
    setResearchError(null);
    try {
      const res = await hubFetch<{ path: string; id: string; title: string }>(
        `/api/research/topics/${encodeURIComponent(topicDetail.id)}/export-note`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      onNotify?.(`Exported brief to Vault: ${res.title}`);
      if (onOpenVaultNote && res.id) {
        // Keep user in Research by default; toast confirms export
      }
    } catch (err: unknown) {
      setResearchError(`Export to Vault failed: ${errorMessage(err)}`);
    } finally {
      setExportingNote(false);
    }
  };

  const handlePromoteEphemeral = async (customTitle?: string) => {
    if (savingTopic) return;
    setSavingTopic(true);
    setResearchError(null);
    try {
      await onSaveEphemeral(customTitle);
    } catch (err: unknown) {
      setResearchError(`Failed to save topic: ${errorMessage(err)}`);
    } finally {
      setSavingTopic(false);
    }
  };

  const submitPromptText = useCallback(
    async (rawText: string, attached: ChatAttachment[] = [], editId?: string) => {
      let text = rawText.trim();
      if (!text && attached.length === 0) return;

      // Intercept in-view slash commands before streaming
      if (!editId && attached.length === 0 && text.startsWith('/')) {
        const briefMatch = /^\/brief(?:\s+([\s\S]*))?$/i.exec(text);
        if (briefMatch) {
          setPromptInput('');
          const history = selectedTopicId ? topicMessages : ephemeralDraft.messages;
          const summary = (briefMatch[1] || '').trim() || topicDetail?.brief_markdown?.trim() || [...history].reverse().find((m) => m.role === 'assistant')?.content?.trim() || '';
          if (!summary) {
            onNotify?.('Nothing to send yet — run a research query or pass `/brief <summary>`.');
            return;
          }
          try {
            const response = await fetch('/api/notifications/brief', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: topicDetail?.title || ephemeralDraft.draftTitle || 'Research Brief', summary, topicId: selectedTopicId || undefined, source: 'research', domain }) });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
            onNotify?.('Sent brief to Discord');
          } catch (error) { onNotify?.(error instanceof Error ? error.message : String(error)); }
          return;
        }
        const resMatch = /^\/research(?:\s+([\s\S]+))?$/i.exec(text);
        if (resMatch) {
          const arg = (resMatch[1] || '').trim();
          setPromptInput('');
          if (arg.toLowerCase() === 'ls' || arg.toLowerCase() === 'list') {
            setInlineTopicListOpen(true);
            setActiveTab('thread');
            return;
          }
          onDispatchResearchCommand(arg, { fromResearchView: true });
          return;
        }

        const saveMatch = /^\/save(?:\s+([\s\S]+))?$/i.exec(text);
        if (saveMatch) {
          setPromptInput('');
          if (selectedTopicId) {
            onNotify?.('This topic is already saved');
            return;
          }
          if (ephemeralDraft.messages.length === 0) {
            onNotify?.('Ask a question first before saving');
            return;
          }
          await handlePromoteEphemeral((saveMatch[1] || '').trim() || undefined);
          return;
        }

        if (/^\/refresh$/i.test(text)) {
          setPromptInput('');
          if (!selectedTopicId) {
            onNotify?.('Save this ephemeral draft as a topic first to run /refresh');
            return;
          }
          await onRefreshTopic(selectedTopicId);
          return;
        }

        if (/^\/clear$/i.test(text)) {
          setPromptInput('');
          setInlineTopicListOpen(false);
          if (!selectedTopicId) {
            onClearEphemeral();
            onNotify?.('Cleared ephemeral draft');
          } else {
            onSelectEphemeral();
          }
          return;
        }
      }

      if (streaming) return;
      const history = selectedTopicId ? topicMessages : ephemeralDraft.messages;
      const editIndex = editId ? history.findIndex((m) => m.id === editId && m.role === 'user') : -1;
      if (editId && (editIndex < 0 || isTopicRefreshing || loadingTopic)) return;
      if (editId && selectedTopicId && topicDetail?.id !== selectedTopicId) return;
      if (!editId && replyTo) text = `> ${replyTo.snippet}\n\n${text}`;
      setResearchError(null);
      setStreamingNotice(null);
      setInlineTopicListOpen(false);
      setActiveTab('thread');
      if (!editId) {
        setPromptInput('');
        setReplyTo(null);
        setEdit(null);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setStreaming(true);
      setStreamingText('');
      setStreamingCitations([]);
      setStreamingQueries([]);

      const defaults = routing?.researchDefault;
      const routeOverride = activeProviderId === defaults?.provider && activeModel === defaults.model
        ? {}
        : { provider: activeProviderId, model: activeModel };
      const groundingMode: ResearchGroundingMode = !activeGroundingOn
        ? 'off'
        : defaults?.grounding === 'always' ? 'always' : 'auto';

      if (!selectedTopicId) {
        const userMsg: EphemeralResearchMessage = {
          id: `eph-u-${Date.now()}`,
          role: 'user',
          content: text,
          attachments: attached.length > 0 ? attached : undefined,
          createdAt: new Date().toISOString(),
        };
        const previous = editId ? ephemeralDraft.messages.slice(0, editIndex) : ephemeralDraft.messages;
        const nextHistory = [...previous, userMsg];
        setEdit(null);
        const nextTitle =
          ephemeralDraft.draftTitle || (text || attached[0]?.name || 'Ephemeral Research').slice(0, 60);

        onEphemeralDraftChange((prev) => ({
          ...prev,
          draftTitle: prev.draftTitle || nextTitle,
          messages: nextHistory,
        }));

        let accText = '';
        let accCitations: ResearchCitation[] = [];
        let accQueries: string[] = [];
        let metaProvider = activeProviderId;
        let metaModel = activeModel;
        let groundingUsed = false;

        try {
          await readSseStream(
            '/api/research/ephemeral/stream',
            {
              ...routeOverride,
              grounding: groundingMode,
              messages: nextHistory.map((m) => ({
                role: m.role,
                content: m.content,
                attachments: m.attachments,
              })),
            },
            controller.signal,
            ({ event, data }) => {
              if (event === 'meta') {
                if (typeof data.provider === 'string') metaProvider = data.provider;
                if (typeof data.model === 'string') metaModel = data.model;
                if (typeof data.groundingUsed === 'boolean') groundingUsed = data.groundingUsed;
                if (typeof data.notice === 'string' && data.notice) setStreamingNotice(data.notice);
              } else if (event === 'delta') {
                const chunk =
                  typeof data.text === 'string'
                    ? data.text
                    : typeof data.delta === 'string'
                      ? data.delta
                      : typeof data.chunk === 'string'
                        ? data.chunk
                        : '';
                if (chunk) {
                  accText += chunk;
                  setStreamingText(accText);
                }
              } else if (event === 'citations') {
                if (Array.isArray(data.citations)) {
                  accCitations = data.citations as ResearchCitation[];
                  setStreamingCitations(accCitations);
                }
                if (Array.isArray(data.searchQueries)) {
                  accQueries = data.searchQueries as string[];
                  setStreamingQueries(accQueries);
                }
                if (typeof data.groundingUsed === 'boolean') groundingUsed = data.groundingUsed;
              } else if (event === 'done') {
                if (typeof data.text === 'string' && data.text.length >= accText.length) {
                  accText = data.text;
                }
                if (Array.isArray(data.citations)) accCitations = data.citations as ResearchCitation[];
                if (Array.isArray(data.searchQueries)) accQueries = data.searchQueries as string[];
                if (typeof data.groundingUsed === 'boolean') groundingUsed = data.groundingUsed;
              } else if (event === 'error') {
                const errText =
                  typeof data.error === 'string'
                    ? data.error
                    : typeof data.message === 'string'
                      ? data.message
                      : 'Research stream error';
                setResearchError(errText);
              }
            }
          );

          if (accText.trim() || accCitations.length > 0) {
            const assistantMsg: EphemeralResearchMessage = {
              id: `eph-a-${Date.now()}`,
              role: 'assistant',
              content: accText,
              citations: accCitations,
              searchQueries: accQueries,
              provider: metaProvider,
              model: metaModel,
              groundingUsed,
              createdAt: new Date().toISOString(),
            };
            onEphemeralDraftChange((prev) => ({
              ...prev,
              messages: [...prev.messages, assistantMsg],
            }));
          }
        } catch (err: unknown) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            if (accText.trim()) {
              onEphemeralDraftChange((prev) => ({
                ...prev,
                messages: [
                  ...prev.messages,
                  {
                    id: `eph-a-${Date.now()}`,
                    role: 'assistant',
                    content: `${accText}\n\n_(stopped)_`,
                    citations: accCitations,
                    searchQueries: accQueries,
                    provider: metaProvider,
                    model: metaModel,
                    groundingUsed,
                    createdAt: new Date().toISOString(),
                  },
                ],
              }));
            }
          } else {
            setResearchError(errorMessage(err));
          }
        } finally {
          abortRef.current = null;
          setStreaming(false);
          setStreamingText('');
          setStreamingCitations([]);
          setStreamingQueries([]);
        }
        return;
      }

      // Saved topic streaming turn
      const optimisticUser: ResearchMessageRecord = {
        id: `temp-u-${Date.now()}`,
        topic_id: selectedTopicId,
        run_id: null,
        role: 'user',
        content: text,
        attachments: attached,
        citations: [],
        search_queries: [],
        provider: null,
        model: null,
        tokens_in: 0,
        tokens_out: 0,
        created_at: new Date().toISOString(),
      };

      let accText = '';
      let accCitations: ResearchCitation[] = [];
      let accQueries: string[] = [];

      try {
        const messagesUrl = `/api/research/topics/${encodeURIComponent(selectedTopicId)}/messages`;
        if (editId) {
          const response = await fetch(`${messagesUrl}/${encodeURIComponent(editId)}`, {
            method: 'DELETE',
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`Could not edit message (HTTP ${response.status})`);
          setEdit(null);
        }
        setTopicMessages((prev) => [...(editId ? prev.slice(0, editIndex) : prev), optimisticUser]);
        await readSseStream(
          `${messagesUrl}/stream`,
          {
            content: text,
            attachments: attached.length > 0 ? attached : undefined,
            ...routeOverride,
            grounding: groundingMode,
          },
          controller.signal,
          ({ event, data }) => {
            if (event === 'meta') {
              if (typeof data.notice === 'string' && data.notice) setStreamingNotice(data.notice);
            } else if (event === 'delta') {
              const chunk =
                typeof data.text === 'string'
                  ? data.text
                  : typeof data.delta === 'string'
                    ? data.delta
                    : typeof data.chunk === 'string'
                      ? data.chunk
                      : '';
              if (chunk) {
                accText += chunk;
                setStreamingText(accText);
              }
            } else if (event === 'citations') {
              if (Array.isArray(data.citations)) {
                accCitations = data.citations as ResearchCitation[];
                setStreamingCitations(accCitations);
              }
              if (Array.isArray(data.searchQueries)) {
                accQueries = data.searchQueries as string[];
                setStreamingQueries(accQueries);
              }
            } else if (event === 'error') {
              const errText =
                typeof data.error === 'string'
                  ? data.error
                  : typeof data.message === 'string'
                    ? data.message
                    : 'Research stream error';
              setResearchError(errText);
            }
          }
        );

        await loadTopicDetail(selectedTopicId, false);
        void onReloadTopics();
      } catch (err: unknown) {
        await loadTopicDetail(selectedTopicId, false);
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          setResearchError(errorMessage(err));
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
        setStreamingText('');
        setStreamingCitations([]);
        setStreamingQueries([]);
      }
    },
    [
      streaming,
      replyTo,
      topicMessages,
      topicDetail?.id,
      topicDetail?.title,
      topicDetail?.brief_markdown,
      domain,
      loadingTopic,
      isTopicRefreshing,
      activeGroundingOn,
      routing?.researchDefault,
      selectedTopicId,
      ephemeralDraft,
      activeProviderId,
      activeModel,
      onEphemeralDraftChange,
      onDispatchResearchCommand,
      onClearEphemeral,
      onSelectEphemeral,
      onRefreshTopic,
      onNotify,
      loadTopicDetail,
      onReloadTopics,
    ]
  );

  // Auto-submit pending prompt injected via `/research <topic>`
  useEffect(() => {
    if (!pendingPrompt) return;
    if (pendingPrompt.seq <= lastHandledPromptSeqRef.current) return;
    if (selectedTopicId !== null || streaming) return;
    lastHandledPromptSeqRef.current = pendingPrompt.seq;
    onPendingPromptHandled(pendingPrompt.seq);
    void submitPromptText(pendingPrompt.text, []);
  }, [pendingPrompt, selectedTopicId, streaming, onPendingPromptHandled, submitPromptText]);

  const researchSlashCommands = useMemo<PromptSlashCommand[]>(() => {
    const cmds: PromptSlashCommand[] = [
      {
        id: 'res-open',
        label: '/research',
        desc: 'Start ephemeral research or open topic (/research <topic|id|ls>)',
        insert: '/research ',
        run: () => onSelectEphemeral(),
      },
      {
        id: 'res-ls',
        label: '/research ls',
        desc: 'List all saved Research Topics',
        run: () => {
          setInlineTopicListOpen(true);
          setActiveTab('thread');
        },
      },
      {
        id: 'res-brief',
        label: '/brief',
        desc: 'Send this brief (or custom summary) to Discord (DISCORD_WEBHOOK_BRIEFS)',
        insert: '/brief ',
        run: () => void submitPromptText('/brief'),
      },
    ];
    if (!selectedTopicId) {
      cmds.push(
        {
          id: 'res-save',
          label: '/save',
          desc: 'Save current ephemeral draft as a Research Topic (/save [title])',
          insert: '/save ',
          run: () => void handlePromoteEphemeral(),
        },
        {
          id: 'res-clear',
          label: '/clear',
          desc: 'Discard current ephemeral scratchpad',
          run: () => {
            onClearEphemeral();
            onNotify?.('Cleared ephemeral draft');
          },
        }
      );
    } else {
      cmds.push({
        id: 'res-refresh',
        label: '/refresh',
        desc: 'Run delta refresh on this saved topic',
        run: () => void onRefreshTopic(selectedTopicId),
      });
    }
    return cmds;
  }, [selectedTopicId, onSelectEphemeral, onClearEphemeral, onNotify, onRefreshTopic, submitPromptText]);

  const runsById = useMemo(() => {
    const map = new Map<string, ResearchRunRecord>();
    for (const r of topicRuns) map.set(r.id, r);
    return map;
  }, [topicRuns]);

  const displayedRun = useMemo(() => {
    if (selectedRunId === 'latest') return null;
    return runsById.get(selectedRunId) || null;
  }, [selectedRunId, runsById]);

  const briefMarkdownToShow = displayedRun ? displayedRun.brief_snapshot : topicDetail?.brief_markdown || '';

  const linkedAutomations = useMemo(() => {
    if (!topicDetail || automations.length === 0) return [];
    const topicTags = new Set((topicDetail.tags || []).map((tg) => tg.toLowerCase()));
    return automations.filter((auto) => {
      if (!auto.enabled) return false;
      if (topicDetail.automation_meta?.lastAutomationJobId === auto.id) return true;
      const refs = getTopicIdsReferencedByAutomation(auto);
      if (refs.topicIds.has(topicDetail.id)) return true;
      if (refs.allTracked && Boolean(topicDetail.tracking_enabled)) return true;
      for (const tg of refs.tags) {
        if (topicTags.has(tg)) return true;
      }
      return false;
    });
  }, [topicDetail, automations]);

  const handleCopyTopicId = async () => {
    if (!topicDetail) return;
    const ok = await copyTextToClipboard(`/research ${topicDetail.id}`);
    if (ok) {
      setCopiedId(true);
      onNotify?.(`Copied /research ${topicDetail.id}`);
      window.setTimeout(() => setCopiedId(false), 1500);
    }
  };

  const handlePromptSubmit = async (e?: React.FormEvent, val?: string, attached: ChatAttachment[] = []) => {
    e?.preventDefault();
    const text = val !== undefined ? val : promptInput;
    await submitPromptText(text, attached);
  };

  const renderActions = (message: ThreadMessage) => {
    const { id, role, content, attachments } = message;
    if (role === 'system' || streaming || edit?.id === id) return null;
    return (
      <div
        className="flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
        style={{ color: t.textMuted }}
      >
        <button
          type="button"
          title="Reply"
          aria-label="Reply"
          className="p-1 rounded niu-hover-surface"
          onClick={() => {
            const context = content.trim().replace(/\s+/g, ' ') || attachments?.map((a) => a.name).join(', ') || role;
            setEdit(null);
            setReplyTo({ id, role, snippet: context.length > 240 ? `${context.slice(0, 240)}…` : context });
          }}
        >
          <Reply className="w-3.5 h-3.5" />
        </button>
        {role === 'user' && (
          <button
            type="button"
            title="Edit"
            aria-label="Edit message"
            disabled={loadingTopic || isTopicRefreshing}
            className="p-1 rounded niu-hover-surface disabled:opacity-40"
            onClick={() => {
              setReplyTo(null);
              setEdit({ id, text: content });
            }}
          >
            <Pencil className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  };

  const renderContent = (message: ThreadMessage) => {
    if (edit?.id === message.id) {
      return (
        <div className="pl-4 space-y-1.5 text-xs">
          <textarea
            autoFocus
            aria-label="Edit message"
            rows={Math.min(12, Math.max(3, edit.text.split('\n').length))}
            value={edit.text}
            disabled={streaming}
            onChange={(e) => setEdit({ id: message.id, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEdit(null);
            }}
            className="w-full rounded-lg p-2 border resize-y"
            style={{ backgroundColor: t.bgChrome, color: t.textPrimary, borderColor: t.border }}
          />
          <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: t.textMuted }}>
            <span className="mr-auto">Resending replaces this message and removes later messages.</span>
            <button
              type="button"
              disabled={streaming}
              onClick={() => setEdit(null)}
              className="rounded px-2 py-1 niu-hover-surface"
            >
              Cancel
            </button>
            <button
              type="button"
              className="rounded px-2 py-1 font-medium disabled:opacity-40"
              style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
              disabled={streaming || loadingTopic || isTopicRefreshing || !edit.text.trim()}
              onClick={() => void submitPromptText(edit.text, message.attachments, message.id)}
            >
              Save &amp; Resend
            </button>
          </div>
        </div>
      );
    }
    return message.content && (
      <div className="pl-4 text-xs leading-relaxed" style={{ color: t.textPrimary }}>
        {message.role === 'user' ? (
          <div className="whitespace-pre-wrap">{message.content}</div>
        ) : (
          <Markdown text={message.content} t={t} />
        )}
      </div>
    );
  };

  const chat = (
    <main
      className="relative flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden p-2"
      style={{ backgroundColor: t.bgChrome }}
    >
      <div
        className="flex-1 min-h-0 flex flex-col rounded-xl overflow-hidden"
        style={{
          border: '1px solid rgba(156, 163, 175, 0.34)',
          backgroundColor: t.bgPty,
        }}
      >
      {/* Top Header Bar (40px, aligned with Workspace ADE pane bar) */}
      <header
        className={`px-2.5 flex items-center justify-between shrink-0 select-none ${isMobile ? 'flex-wrap gap-1 py-1' : 'h-10 gap-2'}`}
        style={{ backgroundColor: t.bgMain, borderBottom: `1px solid ${t.borderSubtle}` }}
      >
        <div className="flex items-center gap-1 min-w-0">
          {!isMobile && !leftOpen && (
            <button
              type="button"
              onClick={onOpenLeft}
              className="p-1.5 rounded-md niu-hover-surface transition-colors mr-0.5 shrink-0"
              style={{ color: t.textSecondary }}
              title="Show Research Topics sidebar"
              aria-label="Show Research Topics sidebar"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          )}

          <div className={`flex items-center min-w-0 ${isMobile ? 'flex-wrap gap-1' : 'h-7 px-1.5 gap-2 overflow-hidden'}`}>
          {!selectedTopicId ? (
            <>
              <FlaskConical className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
              <span className="text-[12px] font-medium truncate" style={{ color: t.textPrimary }}>
                Ephemeral Research
              </span>
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
                style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
              >
                Not saved
              </span>
              {ephemeralDraft.messages.length > 0 && (
                <button
                  type="button"
                  disabled={streaming}
                  onClick={onClearEphemeral}
                  className="h-6 px-2 rounded-md text-[10.5px] font-medium shrink-0 niu-hover-surface disabled:opacity-40"
                  style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
                >
                  Clear
                </button>
              )}
            </>
          ) : (
            <>
              <ProviderIcon provider={activeProviderId} model={activeModel} size={14} t={t} />
              {editingTitle ? (
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void handleCommitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCommitTitle();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingTitle(false);
                    }
                  }}
                  className={`px-2 py-0.5 rounded text-[12px] font-medium outline-none max-w-[320px] ${isMobile ? 'min-w-0 flex-1' : 'min-w-[160px]'}`}
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.blue}`,
                    color: t.textPrimary,
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (!topicDetail) return;
                    setTitleDraft(topicDetail.title);
                    setEditingTitle(true);
                  }}
                  className="group flex items-center gap-1 text-[12px] font-medium truncate max-w-[260px] hover:opacity-85 text-left"
                  style={{ color: t.textPrimary }}
                  title="Click to rename topic"
                >
                  <span className="truncate">{topicDetail?.title || selectedTopicId}</span>
                  <Pencil className="w-3 h-3 shrink-0 opacity-0 group-hover:opacity-70" style={{ color: t.textMuted }} />
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleCopyTopicId()}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 hover:opacity-90"
                style={{
                  backgroundColor: t.bgElevated,
                  color: copiedId ? t.green : t.cyan,
                }}
                title="Copy /research command"
              >
                <span className={isMobile ? 'max-w-[25vw] truncate' : undefined}>{selectedTopicId}</span>
                {copiedId ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
              </button>

              {topicDetail && (
                <button
                  type="button"
                  onClick={() => void handleToggleTracking()}
                  className="h-6 px-2 rounded-md text-[10.5px] font-medium flex items-center gap-1 shrink-0 transition-colors"
                  style={{
                    backgroundColor: topicDetail.tracking_enabled ? `${t.purple}24` : t.bgElevated,
                    border: `1px solid ${topicDetail.tracking_enabled ? `${t.purple}66` : t.borderSubtle}`,
                    color: topicDetail.tracking_enabled ? t.purple : t.textSecondary,
                  }}
                  title="Toggle topic curation & tracking"
                >
                  <Sparkles className="w-3 h-3" />
                  {topicDetail.tracking_enabled ? 'Tracked' : 'Track'}
                </button>
              )}

              {topicDetail && linkedAutomations.length > 0 && (
                <a
                  href={`#/automation/${encodeURIComponent(linkedAutomations[0].id)}`}
                  onClick={(e) => {
                    if (onOpenAutomation) {
                      e.preventDefault();
                      onOpenAutomation(linkedAutomations[0].id);
                    }
                  }}
                  className="h-6 px-2 rounded-md text-[10.5px] font-medium inline-flex items-center gap-1 shrink-0 transition-opacity hover:opacity-85"
                  style={{
                    backgroundColor: `${t.blue}1a`,
                    border: `1px solid ${t.blue}44`,
                    color: t.blue,
                  }}
                  title={linkedAutomations
                    .map((a) => `${a.name} (${summarizeTrigger(a.trigger)})`)
                    .join('\n')}
                >
                  <Workflow className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[140px]">
                    {linkedAutomations.length === 1
                      ? summarizeTrigger(linkedAutomations[0].trigger)
                      : `${linkedAutomations.length} automations`}
                  </span>
                </a>
              )}
            </>
          )}
          </div>
        </div>

        {/* Topic actions and Notes */}
        <div className={isMobile ? 'flex flex-wrap items-center gap-1 empty:hidden' : 'flex items-center gap-1 shrink-0'}>
          {/* Saved-topic action buttons */}
          {selectedTopicId && topicDetail && (
            <>
              {isTopicRefreshing ? (
                <button
                  type="button"
                  onClick={() => {
                    if (activeRefreshRunId) void onCancelRefresh(selectedTopicId, activeRefreshRunId);
                  }}
                  disabled={!activeRefreshRunId}
                  className="h-7 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  style={{
                    backgroundColor: `${t.red}20`,
                    border: `1px solid ${t.red}55`,
                    color: t.red,
                  }}
                  title="Cancel active refresh run"
                >
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Cancel</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void onRefreshTopic(selectedTopicId)}
                  className="h-7 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 hover:opacity-90"
                  style={{
                    backgroundColor: `${t.cyan}20`,
                    border: `1px solid ${t.cyan}55`,
                    color: t.cyan,
                  }}
                  title={
                    !hasNativeGrounding
                      ? 'Offline model · No live web search (switch to Google Gemini API for live web updates)'
                      : topicDetail.last_refreshed_at
                        ? `Last refreshed ${formatRelativeShort(topicDetail.last_refreshed_at, nowTick)} ago`
                        : 'Synthesize Living Brief & check for new updates'
                  }
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Refresh</span>
                </button>
              )}

              <button
                type="button"
                disabled={exportingNote || (!topicDetail.brief_markdown && topicMessages.length === 0)}
                onClick={() => void handleExportToVault()}
                className="h-7 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 niu-hover-surface disabled:opacity-40"
                style={{ border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
                title="Save Living Brief to Vault (PERSONAL/Notes/)"
              >
                {exportingNote ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileDown className="w-3 h-3" />}
                <span className="hidden xl:inline">Save Brief to Vault</span>
              </button>

              <button
                type="button"
                onClick={() => onDeleteTopic(topicDetail)}
                className="p-1.5 rounded-md inline-flex items-center justify-center niu-hover-surface transition-colors"
                style={{ color: t.red }}
                title="Delete topic"
                aria-label="Delete topic"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          {!isMobile && (
            <button
              type="button"
              aria-label="Toggle Notes"
              title="Toggle Notes"
              aria-expanded={notesOpen}
              onClick={() => setNotesOpen((open) => !open)}
              className="p-1.5 rounded-md niu-hover-surface transition-colors"
              style={{ color: notesOpen ? t.textPrimary : t.textSecondary }}
            >
              <PanelRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Saved Topic Sub-Tabs + Offline Model Indicator */}
      {selectedTopicId && topicDetail && (
        <div
          className={`px-2.5 flex items-center justify-between shrink-0 text-xs ${isMobile ? 'flex-wrap gap-1 py-1' : 'h-9 gap-2'}`}
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div
            className={`inline-flex items-center rounded-md p-0.5 text-[11px] ${isMobile ? 'flex-wrap max-w-full' : ''}`}
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
          >
            {(
              [
                { id: 'thread' as const, label: 'Thread', icon: MessageSquare, count: topicMessages.length },
                { id: 'brief' as const, label: isMobile ? 'Brief' : 'Living Brief', icon: BookOpen, count: topicRuns.length },
                { id: 'sources' as const, label: 'Sources', icon: Link2, count: topicDetail.sources?.length || 0 },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="px-2 py-0.5 rounded inline-flex items-center gap-1.5 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor: active ? t.bgElevated : 'transparent',
                    color: active ? t.textPrimary : t.textMuted,
                  }}
                >
                  <Icon className="w-3 h-3" style={{ color: active ? t.blue : t.textMuted }} />
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span
                      className="text-[10px] font-mono px-1 rounded"
                      style={{ backgroundColor: `${t.textMuted}20`, color: t.textSecondary }}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className={`flex items-center gap-2 text-[10.5px] font-mono ${isMobile ? 'flex-wrap min-w-0 empty:hidden' : ''}`} style={{ color: t.textMuted }}>
            {!hasNativeGrounding && (
              <span
                className="px-1.5 py-0.5 rounded inline-flex items-center gap-1"
                style={{ backgroundColor: `${t.yellow}18`, color: t.yellow }}
              >
                <GlobeLock className="w-3 h-3" />
                Offline model · No live web search
              </span>
            )}
            {topicDetail.last_refreshed_at && (
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Refreshed {formatRelativeShort(topicDetail.last_refreshed_at, nowTick)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Provider / Routing Config Warning Banner */}
      {showConfigBanner && (
        <div
          className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
          style={{
            backgroundColor: `${t.yellow}16`,
            border: `1px solid ${t.yellow}55`,
            color: t.textPrimary,
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
            <span className="text-[11.5px]">
              {isLegacyDefault
                ? 'Research now uses direct API-key providers (e.g. Google Gemini API or Ollama). Select a Research provider in Agent Routing.'
                : 'No research-capable provider with a configured API key is enabled. Configure Google Gemini API or Ollama to start researching.'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenProviders}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold"
              style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
            >
              Open Providers
            </button>
            <button
              type="button"
              onClick={onOpenRouting}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold"
              style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
            >
              Agent Routing
            </button>
          </div>
        </div>
      )}

      {/* Error & Grounding Notices */}
      {researchError && (
        <div
          role="alert"
          className="mx-4 mt-3 rounded-xl px-3.5 py-2 font-mono text-xs flex items-center justify-between gap-2 shrink-0"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <span className="break-all">{researchError}</span>
          <button type="button" onClick={() => setResearchError(null)} className="underline text-[11px] shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {streamingNotice && (
        <div
          className="mx-4 mt-2 rounded-lg px-3 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2 shrink-0"
          style={{ backgroundColor: `${t.yellow}14`, border: `1px solid ${t.yellow}44`, color: t.yellow }}
        >
          <span>{streamingNotice}</span>
          <button type="button" onClick={() => setStreamingNotice(null)} className="hover:opacity-80">
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Main Content Area */}
      <div
        ref={scrollRef}
        className={`flex-1 min-h-0 overflow-y-auto py-4 space-y-4 ${isMobile ? 'min-w-0 px-3 break-words [overflow-wrap:anywhere] overflow-x-auto [&_pre]:overflow-x-auto [&_a]:break-all' : 'px-5'}`}
        style={{ backgroundColor: t.bgPty, fontSize: fontSize ? `${fontSize}px` : undefined }}
      >
        {/* Inline non-persisted `/research ls` table */}
        {inlineTopicListOpen && (
          <div
            className="rounded-xl p-3 space-y-2"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: t.cyan }}>
                <FlaskConical className="w-3.5 h-3.5" />
                Saved Research Topics ({topics.length})
              </span>
              <button
                type="button"
                onClick={() => setInlineTopicListOpen(false)}
                className="p-1 rounded niu-hover-surface"
                style={{ color: t.textMuted }}
                aria-label="Close topic list"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {topics.length === 0 ? (
              <div className="text-xs font-mono py-2" style={{ color: t.textMuted }}>
                No saved topics yet. Run /save [title] after asking a question.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${t.borderSubtle}`, color: t.textMuted }}>
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">Title</th>
                      <th className="py-1.5 pr-3 font-medium">Model</th>
                      <th className="py-1.5 pr-3 font-medium">Status</th>
                      <th className="py-1.5 text-right font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topics.map((tp) => (
                      <tr
                        key={tp.id}
                        onClick={() => {
                          setInlineTopicListOpen(false);
                          onSelectTopic(tp.id);
                        }}
                        className="cursor-pointer transition-colors hover:opacity-85"
                        style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
                      >
                        <td className="py-1.5 pr-3 whitespace-nowrap" style={{ color: t.cyan }}>
                          {tp.id}
                        </td>
                        <td className="py-1.5 pr-3 font-sans font-medium" style={{ color: t.textPrimary }}>
                          {tp.title}
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap" style={{ color: t.textSecondary }}>
                          {tp.model}
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">
                          {tp.archived ? (
                            <span style={{ color: t.textMuted }}>Archived</span>
                          ) : tp.tracking_enabled ? (
                            <span style={{ color: t.purple }}>Tracked</span>
                          ) : (
                            <span style={{ color: t.textSecondary }}>Saved</span>
                          )}
                        </td>
                        <td className="py-1.5 text-right whitespace-nowrap" style={{ color: t.textMuted }}>
                          {formatRelativeShort(tp.updated_at, nowTick)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Loading saved topic */}
        {selectedTopicId && loadingTopic && !topicDetail ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs font-mono" style={{ color: t.textMuted }}>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading topic {selectedTopicId}...</span>
          </div>
        ) : activeTab === 'brief' && selectedTopicId && topicDetail ? (
          /* Living Brief Tab */
          <div className="max-w-4xl mx-auto space-y-4">
            {/* Standing Query Editor */}
            <div
              className="group rounded-xl p-3.5 space-y-2"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                  Standing Curation Query
                </span>
                <button
                  type="button"
                  disabled={savingQueryPrompt || queryPromptDraft.trim() === (topicDetail.query_prompt || '').trim()}
                  onClick={() => void handleSaveQueryPrompt()}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
                  style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
                >
                  {savingQueryPrompt ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                  Save Query
                </button>
              </div>
              <textarea
                rows={2}
                value={queryPromptDraft}
                onChange={(e) => setQueryPromptDraft(e.target.value)}
                placeholder="Describe what this topic should track and refresh over time..."
                className="w-full rounded-lg px-2.5 py-2 text-xs font-mono outline-none resize-y"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.borderSubtle}`,
                  color: t.textPrimary,
                }}
              />
            </div>

            {/* Run History Switcher */}
            {topicRuns.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-mono" style={{ color: t.textSecondary }}>
                  <History className="w-3.5 h-3.5" style={{ color: t.purple }} />
                  <span>Snapshot:</span>
                  <select
                    aria-label="Select run snapshot"
                    value={selectedRunId}
                    onChange={(e) => setSelectedRunId(e.target.value)}
                    className="h-7 rounded-lg px-2 text-[11px] font-mono outline-none"
                    style={{
                      backgroundColor: t.bgChrome,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                    }}
                  >
                    <option value="latest">Current Living Brief</option>
                    {topicRuns.map((run) => (
                      <option key={run.id} value={run.id}>
                        {formatDateShort(run.started_at)} · {run.status} ({run.trigger})
                      </option>
                    ))}
                  </select>
                </div>

                {displayedRun && (
                  <div className="text-[11px] font-mono" style={{ color: t.textMuted }}>
                    {displayedRun.provider}/{displayedRun.model}
                    {displayedRun.new_sources.length > 0 && ` · +${displayedRun.new_sources.length} new sources`}
                  </div>
                )}
              </div>
            )}

            {/* Selected Run Delta Summary */}
            {displayedRun && displayedRun.delta_summary && (
              <div
                className="group rounded-xl p-3.5 space-y-2"
                style={{ backgroundColor: `${t.cyan}10`, border: `1px solid ${t.cyan}44` }}
              >
                <div className="text-[11px] font-mono font-semibold" style={{ color: t.cyan }}>
                  What&apos;s New ({formatDateShort(displayedRun.started_at)})
                </div>
                <div className="text-xs leading-relaxed" style={{ color: t.textPrimary }}>
                  <Markdown text={displayedRun.delta_summary} t={t} />
                </div>
              </div>
            )}

            {/* Living Brief Content */}
            <div
              className="rounded-xl p-5"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              {briefMarkdownToShow ? (
                <div className="text-xs leading-relaxed" style={{ color: t.textPrimary }}>
                  <Markdown text={briefMarkdownToShow} t={t} />
                </div>
              ) : (
                <div className="py-10 text-center space-y-2">
                  <BookOpen className="w-6 h-6 mx-auto" style={{ color: t.purple }} />
                  <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                    No Living Brief synthesized yet
                  </div>
                  <div className="text-[11px] max-w-md mx-auto" style={{ color: t.textSecondary }}>
                    Click Refresh (or run /refresh) to synthesize a curated Living Brief and track new developments over time.
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : activeTab === 'sources' && selectedTopicId && topicDetail ? (
          /* Sources Registry Tab */
          <div className="max-w-4xl mx-auto space-y-2">
            {(!topicDetail.sources || topicDetail.sources.length === 0) ? (
              <div className="py-12 text-center space-y-2">
                <Link2 className="w-6 h-6 mx-auto" style={{ color: t.blue }} />
                <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                  No sources recorded yet
                </div>
                <div className="text-[11px]" style={{ color: t.textSecondary }}>
                  Citations collected during grounded research turns and refreshes appear here deduplicated.
                </div>
              </div>
            ) : (
              topicDetail.sources.map((src, idx) => (
                <a
                  key={`${src.url}-${idx}`}
                  href={src.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-xl p-3 transition-opacity hover:opacity-90"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: t.textPrimary }}>
                        <span className="truncate">{src.title || src.domain || src.url}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" style={{ color: t.blue }} />
                      </div>
                      <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: t.cyan }}>
                        {src.url}
                      </div>
                    </div>
                    <span
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                      style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
                    >
                      {src.domain || getDomain(src.url)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                    <span>First seen: {formatDateShort(src.firstSeenAt)}</span>
                    <span>Last seen: {formatDateShort(src.lastSeenAt)}</span>
                  </div>
                </a>
              ))
            )}
          </div>
        ) : (
          /* Thread Tab (Ephemeral or Saved) */
          <div className="space-y-4">
            {(!selectedTopicId ? ephemeralDraft.messages : topicMessages).length === 0 && !streaming ? (
              <div className="py-16 flex flex-col items-center justify-center text-center gap-2.5">
                <FlaskConical className="w-8 h-8" style={{ color: t.purple }} />
                <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                  {selectedTopicId ? topicDetail?.title || 'Research Topic' : 'Research'}
                </div>
                <div className="text-xs max-w-md leading-relaxed" style={{ color: t.textSecondary }}>
                  Research — Ephemeral by default. Ask a quick question, or save any thread as a Research Topic to curate and refresh over time.
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-mono" style={{ color: t.textMuted }}>
                  <span className="px-2 py-0.5 rounded" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}>
                    /research &lt;topic&gt;
                  </span>
                  <span className="px-2 py-0.5 rounded" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}>
                    /research ls
                  </span>
                  <span className="px-2 py-0.5 rounded" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}>
                    /save [title]
                  </span>
                  <span className="px-2 py-0.5 rounded" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}>
                    /refresh
                  </span>
                </div>
              </div>
            ) : !selectedTopicId ? (
              /* Ephemeral messages */
              ephemeralDraft.messages.map((m) => (
                <div key={m.id} className="group space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-mono font-semibold">
                    {m.role === 'user' ? (
                      <span style={{ color: t.cyan }}>❯ you</span>
                    ) : (
                      <>
                        <ProviderIcon provider={m.provider || activeProviderId} model={m.model || activeModel} size={13} t={t} />
                        <span style={{ color: t.blue }}>{m.model || activeModel}</span>
                        {m.groundingUsed && (
                          <span
                            className="text-[9.5px] px-1.5 py-0 rounded font-normal"
                            style={{ backgroundColor: `${t.green}1e`, color: t.green }}
                          >
                            Grounded
                          </span>
                        )}
                      </>
                    )}
                    {renderActions(m)}
                  </div>
                  {renderContent(m)}
                  {m.attachments && m.attachments.length > 0 && (
                    <div className="pl-4">
                      <AttachmentList attachments={m.attachments} t={t} />
                    </div>
                  )}
                  {m.role === 'assistant' && (
                    <div className="pl-4">
                      <CitationPanel
                        citations={m.citations || []}
                        searchQueries={m.searchQueries || []}
                        t={t}
                      />
                    </div>
                  )}
                </div>
              ))
            ) : (
              /* Saved Topic messages (including Refresh Delta cards) */
              topicMessages.map((m) => {
                const linkedRun = m.run_id ? runsById.get(m.run_id) : undefined;
                if (linkedRun) {
                  const sinceLabel = linkedRun.since_at
                    ? `What's New Since ${formatDateShort(linkedRun.since_at)}`
                    : `Initial Curation · ${formatDateShort(linkedRun.started_at)}`;
                  return (
                    <div
                      key={m.id}
                      className="group rounded-xl p-3.5 space-y-2"
                      style={{
                        backgroundColor: `${t.cyan}0d`,
                        border: `1px solid ${t.cyan}44`,
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="font-semibold flex items-center gap-1.5" style={{ color: t.cyan }}>
                          <RefreshCw className="w-3 h-3" />
                          {sinceLabel}
                        </span>
                        {renderActions(m)}
                        <span style={{ color: t.textMuted }}>
                          {linkedRun.status === 'no_changes' ? 'No major changes' : `${linkedRun.provider}/${linkedRun.model}`}
                          {' · '}
                          {formatRelativeShort(linkedRun.started_at, nowTick)}
                        </span>
                      </div>
                      <div className="text-xs leading-relaxed" style={{ color: t.textPrimary }}>
                        <Markdown text={m.content} t={t} />
                      </div>
                      <CitationPanel
                        citations={m.citations || []}
                        searchQueries={m.search_queries || []}
                        t={t}
                      />
                    </div>
                  );
                }

                return (
                  <div key={m.id} className="group space-y-1.5">
                    <div className="flex items-center gap-2 text-xs font-mono font-semibold">
                      {m.role === 'user' ? (
                        <span style={{ color: t.cyan }}>❯ you</span>
                      ) : (
                        <>
                          <ProviderIcon
                            provider={m.provider || activeProviderId}
                            model={m.model || activeModel}
                            size={13}
                            t={t}
                          />
                          <span style={{ color: t.blue }}>{m.model || activeModel}</span>
                        </>
                      )}
                      <span className="text-[10px] font-normal ml-auto" style={{ color: t.textMuted }}>
                        {formatRelativeShort(m.created_at, nowTick)}
                      </span>
                      {renderActions(m)}
                    </div>
                    {renderContent(m)}
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="pl-4">
                        <AttachmentList attachments={m.attachments} t={t} />
                      </div>
                    )}
                    {m.role === 'assistant' && (
                      <div className="pl-4">
                        <CitationPanel
                          citations={m.citations || []}
                          searchQueries={m.search_queries || []}
                          t={t}
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {/* Live SSE Streaming Turn */}
            {streaming && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-mono font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: t.purple }} />
                  <span style={{ color: t.blue }}>{activeModel || activeProviderId}</span>
                  <button
                    type="button"
                    onClick={handleStopStream}
                    className="ml-auto px-2 py-0.5 rounded text-[10.5px] font-mono inline-flex items-center gap-1"
                    style={{ backgroundColor: `${t.red}20`, color: t.red }}
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    Stop
                  </button>
                </div>
                <div className="pl-4 text-xs leading-relaxed" style={{ color: t.textPrimary }}>
                  {streamingText ? (
                    <Markdown text={streamingText} t={t} />
                  ) : (
                    <span className="font-mono text-[11px]" style={{ color: t.textMuted }}>
                      Searching &amp; drafting response...
                    </span>
                  )}
                </div>
                <div className="pl-4">
                  <CitationPanel
                    citations={streamingCitations}
                    searchQueries={streamingQueries}
                    t={t}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {replyTo && (
        <div
          className={`flex items-center gap-2 py-1.5 border-t text-[11px] ${isMobile ? 'px-3' : 'px-4'}`}
          style={{ backgroundColor: t.bgChrome, borderColor: t.border, color: t.textSecondary }}
        >
          <Reply className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
          <span className="shrink-0">Replying to {replyTo.role === 'user' ? 'yourself' : 'assistant'}</span>
          <span className="truncate flex-1" style={{ color: t.textMuted }}>{replyTo.snippet}</span>
          <button
            type="button"
            aria-label="Cancel reply"
            onClick={() => setReplyTo(null)}
            className="p-1 rounded niu-hover-surface"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Prompt Bar */}
      <div className={isMobile ? 'shrink-0 min-w-0 [&>div]:px-3' : 'contents'}>
        <HerdrTerminalPromptBar
          promptLabel="✦"
          accentColor={t.purple}
          value={promptInput}
          onChange={setPromptInput}
          onSubmit={handlePromptSubmit}
          placeholder={
            selectedTopicId
              ? `Follow up on ${topicDetail?.title || selectedTopicId} (/refresh · /research <topic|id|ls>)...`
              : `Ask ${activeModel || activeProviderId} (/save · /clear · /research <topic|id|ls>)...`
          }
          slashCommands={researchSlashCommands}
          working={streaming}
          workingProvider={activeProviderId}
          workingModel={activeModel}
          onStop={streaming ? handleStopStream : undefined}
          fontSize={fontSize}
          isMobile={isMobile}
          t={t}
        />
      </div>

      {/* Compact status/controls footer matching Workspace ADE leadFooter */}
      <div className="-mt-1 pt-0.5 pb-2.5 shrink-0" style={{ backgroundColor: t.bgChrome }}>
        <div
          className={`py-0.5 flex items-center justify-between gap-2 select-none text-[11px] font-mono ${isMobile ? 'relative px-3 flex-wrap' : 'px-4'}`}
          style={{ color: t.textSecondary }}
        >
          <div className={`flex items-center gap-2 min-w-0 ${isMobile ? 'grow basis-24' : ''}`}>
            {/* Web Search Grounding toggle */}
            <button
              type="button"
              onClick={() => void handleToggleGrounding()}
              disabled={streaming}
              className="h-6 px-2 rounded-md text-[11px] font-mono inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 shrink-0"
              style={{
                backgroundColor: activeGroundingOn && hasNativeGrounding ? `${t.green}1e` : t.bgElevated,
                border: `1px solid ${activeGroundingOn && hasNativeGrounding ? `${t.green}55` : t.border}`,
                color: activeGroundingOn && hasNativeGrounding ? t.green : t.textMuted,
              }}
              title={
                hasNativeGrounding
                  ? activeGroundingOn
                    ? 'Web Search Grounding enabled (click to disable)'
                    : 'Web Search Grounding off (click to enable)'
                  : 'Offline model · No live web search on this provider'
              }
            >
              {activeGroundingOn && hasNativeGrounding ? (
                <Globe className="w-3 h-3" />
              ) : (
                <GlobeLock className="w-3 h-3" />
              )}
              <span>{activeGroundingOn && hasNativeGrounding ? 'Grounded' : 'Offline'}</span>
            </button>
            <span className="truncate" style={{ color: t.textMuted }}>
              {selectedTopicId ? `Saved topic · ${selectedTopicId}` : 'Save via the Ephemeral Draft menu or /save'}
            </span>
          </div>
          <div className={isMobile ? 'flex min-w-0 max-w-full ml-auto' : 'flex items-center gap-1.5 shrink-0'}>
            <ResearchModelSelector
              isMobile={isMobile}
              current={{ provider: activeProviderId, model: activeModel }}
              defaults={routing?.researchDefault}
              providers={researchProviders}
              onSelect={handleModelChange}
              disabled={streaming || researchProviders.length === 0}
              t={t}
            />
          </div>
        </div>
      </div>
      </div>
    </main>
  );

  return (
    <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
      {chat}
      {!isMobile && notesOpen && (
        <aside className="w-[360px] shrink-0 overflow-hidden">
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
                <span
                  className="px-2 py-0.5 rounded-md font-medium shrink-0 flex items-center gap-1"
                  style={{
                    backgroundColor: t.bgElevated,
                    color: t.textPrimary,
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
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="Close Notes"
                  onClick={() => setNotesOpen(false)}
                  className="p-1 rounded hover:opacity-80"
                  style={{ color: t.textSecondary }}
                  title="Hide panel"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <NotesTree
              data={noteTree}
              surface="sidebar"
              domain={domain}
              selectedId={selectedNoteId}
              onSelect={setSelectedNoteId}
              onRead={openNote}
              onOpenInNotes={openNote}
              onInsertReference={(text) => setPromptInput((value) => value ? `${value} ${text}` : text)}
              notify={(message) => onNotify?.(message)}
              t={t}
            />
          </div>
        </aside>
      )}
    </div>
  );
}
