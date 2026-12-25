import { usePluginCommands } from '../plugins/PluginProvider';
import { hidePromptCards } from '../plugins/pluginCards';
import type { CommandRun } from '../plugins/hostCommands';
import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import {
  Loader2,
  Paperclip,
  Send,
  Square,
} from 'lucide-react';
import { hubFetch, readFileAsBase64 } from '../api';
import { ProviderIcon } from '../HerdrChat';
import type { ThemeTokens } from '../theme';
import type { ChatAttachment, RoutingConfig, SkillRecord } from '../types';
import { ActivitySprite } from './ActivitySprite';
import { AttachmentList } from '../components/AttachmentList';
import { INLINE_MENTION, INLINE_SLASH, isCompletedSlash, matchesQuery, modelMentions } from '../lib/suggest';
import { getPromptTokenStyle, tokenizePrompt } from '../lib/promptHighlight';
import {
  enterRunsCommand, promptCommand, promptRows, startPromptCommand, suggestPluginRows, type PluginCommandRow,
} from '../lib/pluginSuggest';
import { dropPluginTextMarks, usePluginTextSources } from '../plugins/frame/promptMarks';

export interface PromptSlashCommand {
  id: string;
  label: string;
  desc: string;
  /** Optional text to insert into the prompt bar instead of executing immediately (e.g. '/research '). */
  insert?: string;
  run: () => void;
}

type SlashSuggestion =
  | { kind: 'command'; id: string; label: string; desc: string; badge: string; insert?: string; run: () => void }
  | { kind: 'plugin'; id: string; label: string; desc: string; badge: string; row: PluginCommandRow }
  | { kind: 'route'; id: string; label: string; desc: string; badge: string; insert: string }
  | { kind: 'skill'; id: string; label: string; desc: string; badge: string; skill: SkillRecord }
  | { kind: 'model'; id: string; label: string; desc: string; badge: string; insert: string };

// ============================================================================
// Multi-Line Herdr-Style Terminal Prompt Bar (Shift+Enter + /skills Picker)
// ============================================================================

export function HerdrTerminalPromptBar({
  sessionId,
  compact = false,
  isMobile = false,
  promptLabel = '❯',
  accentColor,
  value,
  onChange,
  onSubmit,
  placeholder,
  skills = [],
  routing,
  slashCommands = [],
  onSelectSkill,
  imageTarget,
  onOpenPalette,
  leftHint,
  rightHint,
  working = false,
  leadAgent = false,
  promptsLead = leadAgent,
  workingLabel,
  workingProvider,
  workingModel,
  sendStatusText,
  onStop,
  fontSize,
  queuedAttachments,
  onQueuedAttachmentsConsumed,
  t,
}: {
  sessionId?: string;
  compact?: boolean;
  isMobile?: boolean;
  promptLabel?: string;
  accentColor?: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: (e?: React.FormEvent, val?: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  placeholder: string;
  skills?: SkillRecord[];
  routing?: RoutingConfig | null;
  slashCommands?: PromptSlashCommand[];
  onSelectSkill?: (sk: SkillRecord) => void;
  imageTarget?: string;
  onOpenPalette?: () => void;
  leftHint?: React.ReactNode;
  rightHint?: React.ReactNode;
  working?: boolean;
  /** The Main Lead's prompt shows the activity animation instead of the provider spinner. */
  leadAgent?: boolean;
  /** Whether `imageTarget` is the Lead, for a bar that does not take the `leadAgent` layout. */
  promptsLead?: boolean;
  workingLabel?: string;
  workingProvider?: string;
  workingModel?: string;
  sendStatusText?: string | null;
  onStop?: () => void;
  fontSize?: number;
  queuedAttachments?: { seq: number; attachments: ChatAttachment[] } | null;
  onQueuedAttachmentsConsumed?: (seq: number) => void;
  t: ThemeTokens;
}) {
  const pluginCommands = usePluginCommands();
  const pluginText = usePluginTextSources(value);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isComposing, setIsComposing] = useState(false);
  const [attachments, setAttachments] = useState<{ attachment: ChatAttachment; file?: File }[]>([]);
  const lastQueuedSeqRef = useRef(0);
  useEffect(() => {
    if (!queuedAttachments || queuedAttachments.seq === lastQueuedSeqRef.current) return;
    lastQueuedSeqRef.current = queuedAttachments.seq;
    if (queuedAttachments.attachments.length > 0) {
      setAttachments((prev) => {
        const existingIds = new Set(prev.map((item) => item.attachment.id));
        const additions = queuedAttachments.attachments
          .filter((att) => !existingIds.has(att.id))
          .map((attachment) => ({ attachment }));
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });
    }
    onQueuedAttachmentsConsumed?.(queuedAttachments.seq);
  }, [queuedAttachments, onQueuedAttachmentsConsumed]);
  const [uploading, setUploading] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedSuggestIdx, setSelectedSuggestIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [caretPos, setCaretPos] = useState<number>(value.length);

  const syncScroll = useCallback(() => {
    const ta = textareaRef.current;
    const bd = backdropRef.current;
    if (!ta || !bd) return;
    bd.scrollTop = ta.scrollTop;
    bd.scrollLeft = ta.scrollLeft;
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
    syncScroll();
  }, [value, fontSize, syncScroll]);

  useEffect(() => {
    setSlashDismissed(false);
    setSelectedSuggestIdx(0);
    const el = textareaRef.current;
    if (el && document.activeElement === el) {
      setCaretPos(el.selectionStart ?? value.length);
    } else {
      setCaretPos(value.length);
    }
  }, [value]);

  const enabledSkills = useMemo(() => skills.filter((sk) => sk.enabled), [skills]);
  const highlightTokens = useMemo(
    () =>
      tokenizePrompt(value, {
        skills: enabledSkills,
        routing,
        commandLabels: [...promptRows(pluginCommands), ...slashCommands].map((cmd) => cmd.label),
      }),
    [value, enabledSkills, routing, pluginCommands, slashCommands],
  );
  const slashContext = useMemo<{
    isStart: boolean;
    startIdx: number;
    endIdx: number;
    query: string;
    queryNoSlash: string;
    /** Set for "@" model suggestions instead of "/" ones. */
    mention?: boolean;
  } | null>(() => {
    if (slashDismissed || !value) return null;
    const pos = Math.max(0, Math.min(caretPos, value.length));
    const beforeCaret = value.slice(0, pos);

    const mention = INLINE_MENTION.exec(beforeCaret);
    if (mention) {
      const q = mention[2].toLowerCase();
      return { isStart: false, startIdx: pos - mention[2].length - 1, endIdx: pos, query: `@${q}`, queryNoSlash: q, mention: true };
    }

    // Leading "/" on a single-line prompt -> full command + route + skill suggestions
    if (value.startsWith('/') && !value.includes('\n')) {
      if (isCompletedSlash(value, routing, enabledSkills)) return null;
      const lower = value.toLowerCase();
      // Once the user is typing free-form arguments to /research or /save (other than /research ls),
      // let Enter submit the prompt instead of hijacking it with autocomplete.
      if (lower.startsWith('/save ') && value.slice(6).trim().length > 0) return null;
      if (lower.startsWith('/research ')) {
        const arg = lower.slice(10).trim();
        if (arg.length > 0 && !'ls'.startsWith(arg) && !'list'.startsWith(arg)) return null;
      }
      const q = value.trim().toLowerCase();
      return {
        isStart: true,
        startIdx: 0,
        endIdx: value.length,
        query: q,
        queryNoSlash: q.slice(1),
      };
    }

    // Mid-sentence "/" (preceded by whitespace or "(" so file paths & URLs don't trigger)
    const inlineMatch = INLINE_SLASH.exec(beforeCaret);
    if (!inlineMatch) return null;
    const token = inlineMatch[2];
    const startIdx = pos - token.length;
    const q = token.toLowerCase();
    return {
      isStart: startIdx === 0 && !value.includes('\n'),
      startIdx,
      endIdx: pos,
      query: q,
      queryNoSlash: q.slice(1),
    };
  }, [slashDismissed, value, caretPos, routing, enabledSkills]);

  const slashSuggestions = useMemo<SlashSuggestion[]>(() => {
    if (!slashContext) return [];
    const { isStart, query: q, queryNoSlash: qNoSlash } = slashContext;
    const items: SlashSuggestion[] = [];

    const plugin = value.startsWith('/') && !value.includes('\n') ? suggestPluginRows(pluginCommands, value) : null;
    const pluginItems = (plugin?.rows ?? []).map((row): SlashSuggestion => (
      { kind: 'plugin', id: `cmd:${row.id}`, label: row.label, desc: row.desc, badge: 'CMD', row }
    ));
    // Once a plugin command has its arguments, nothing else applies.
    if (plugin?.exclusive) return pluginItems.slice(0, 14);

    if (slashContext.mention) {
      // Route labels reach the lead only, which is who can delegate to them.
      if (promptsLead) {
        for (const [rk, rule] of [...Object.entries(routing?.roles || {}), ...Object.entries(routing?.taskRoutes || {})]) {
          if (rule.hubOnly || !matchesQuery(`${rk} ${rule.label}`, qNoSlash)) continue;
          items.push({
            kind: 'route',
            id: `mention-route:${rk}`,
            label: `@${rk}`,
            desc: `${rule.label} → ${rule.default.provider}/${rule.default.model}`,
            badge: 'ROUTE',
            insert: `@${rk} `,
          });
        }
      }
      for (const m of modelMentions(routing)) {
        if (!matchesQuery(`${m.name} ${m.provider} ${m.roles.join(' ')}`, qNoSlash)) continue;
        items.push({
          kind: 'model',
          id: `model:${m.name}`,
          label: `@${m.name}`,
          desc: `${m.provider} · ${m.roles.join(', ')}`,
          badge: 'MODEL',
          insert: `@${m.name} `,
        });
      }
      return items;
    }

    // CMD suggestions only when "/" is at the start of the prompt
    if (isStart) {
      items.push(...pluginItems);
      for (const cmd of slashCommands) {
        const hay = `${cmd.label} ${cmd.desc}`.toLowerCase();
        if (matchesQuery(hay, qNoSlash) || cmd.label.toLowerCase().startsWith(q)) {
          items.push({
            kind: 'command',
            id: `cmd:${cmd.id}`,
            label: cmd.label,
            desc: cmd.desc,
            badge: 'CMD',
            insert: 'insert' in cmd ? cmd.insert : undefined,
            run: cmd.run,
          });
        }
      }
    }

    if (routing) {
      const routeEntries = [
        ...Object.entries(routing.roles || {}),
        ...Object.entries(routing.taskRoutes || {}),
      ];
      for (const [rk, rule] of routeEntries) {
        const slashLabel = `/delegate ${rk}`;
        const hay = `${slashLabel} /route ${rk} ${rule.label} ${rule.default.provider} ${rule.default.model}`;
        if (matchesQuery(hay, qNoSlash)) {
          items.push({
            kind: 'route',
            id: `route:${rk}`,
            label: slashLabel,
            desc: `${rule.label} → ${rule.default.provider}/${rule.default.model}`,
            badge: 'ROUTE',
            insert: `${slashLabel} `,
          });
        }
      }
    }

    for (const sk of enabledSkills) {
      const hay = `${sk.slug} ${sk.name} ${sk.role}`.toLowerCase();
      if (matchesQuery(hay, qNoSlash) || sk.slug.toLowerCase().startsWith(q)) {
        items.push({
          kind: 'skill',
          id: `skill:${sk.id}`,
          label: sk.slug,
          desc: `${sk.name} · ${sk.role}`,
          badge: 'SKILL',
          skill: sk,
        });
      }
    }

    // Entries that start with what was typed come first, so Enter picks them.
    const startsWithQuery = (item: SlashSuggestion) => Number(item.label.toLowerCase().startsWith(q));
    return items.sort((a, b) => startsWithQuery(b) - startsWithQuery(a)).slice(0, 14);
  }, [slashContext, value, pluginCommands, slashCommands, routing, enabledSkills, promptsLead]);

  const runPluginCommand = async (run: () => CommandRun) => {
    setPromptError(null);
    const started = await startPromptCommand(run, {
      text: value,
      set: onChange,
      current: () => textareaRef.current?.value,
    });
    if (!started) setPromptError('The command did not start because the session or plugin changed.');
  };

  const applySuggestion = (item: SlashSuggestion, viaTab = false) => {
    if (item.kind === 'plugin') {
      const { complete } = item.row;
      if (viaTab && complete) {
        onChange(complete);
        setCaretPos(complete.length);
        textareaRef.current?.focus();
        return;
      }
      void runPluginCommand(() => item.row.run('prompt'));
      return;
    }
    if (item.kind === 'command') {
      if (item.insert) {
        onChange(item.insert);
        setCaretPos(item.insert.length);
        setSlashDismissed(true);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(item.insert!.length, item.insert!.length);
            syncScroll();
          }
        });
        return;
      }
      onChange('');
      item.run();
      return;
    }

    const insertText = item.kind === 'skill' ? `${item.skill.slug} ` : item.insert;
    if (slashContext && (!slashContext.isStart || item.kind === 'model')) {
      const nextVal = `${value.slice(0, slashContext.startIdx)}${insertText}${value.slice(slashContext.endIdx)}`;
      const nextCaret = slashContext.startIdx + insertText.length;
      onChange(nextVal);
      setCaretPos(nextCaret);
      setSlashDismissed(true);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
          syncScroll();
        }
      });
      return;
    }

    if (item.kind === 'route') {
      onChange(item.insert);
      textareaRef.current?.focus();
    } else if (item.kind === 'skill') {
      if (onSelectSkill) onSelectSkill(item.skill);
      else onChange(`${item.skill.slug} `);
      textareaRef.current?.focus();
    }
  };

  const inferFileName = (file: File): string => {
    if (file.name && file.name.trim()) return file.name;
    const mime = (file.type || '').toLowerCase();
    const extMap: Record<string, string> = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'image/svg+xml': '.svg',
      'application/pdf': '.pdf',
      'text/plain': '.txt',
    };
    return `pasted-${Date.now()}${extMap[mime] || ''}`;
  };

  const uploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploading(true);
    setPromptError(null);
    try {
      const payload = await Promise.all(
        files.map(async (file) => ({
          name: inferFileName(file),
          mimeType: file.type || 'application/octet-stream',
          dataBase64: await readFileAsBase64(file),
        }))
      );
      const res = await hubFetch<{ attachments: ChatAttachment[] }>('/api/attachments', {
        method: 'POST',
        body: JSON.stringify({ sessionId, files: payload }),
      });
      const uploaded = res.attachments.map((attachment, i) => ({ attachment, file: files[i] }));
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (err: unknown) {
      setPromptError(`Upload failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeAttachment = (id: string) =>
    setAttachments(prev => prev.filter(item => item.attachment.id !== id));
  const canSend = (value.trim().length > 0 || attachments.length > 0) && !uploading;

  const triggerSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    const command = promptCommand(pluginCommands, value);
    if (command) {
      await runPluginCommand(command);
      return;
    }
    const toSend = attachments.map(item => item.attachment);
    setAttachments([]);
    setPromptError(null);
    const settleCards = sessionId && imageTarget ? hidePromptCards(sessionId, imageTarget, promptsLead) : undefined;
    // Session prompts clear optimistically. Research manages its own draft.
    if (sessionId) onChange('');
    try {
      const sent = await onSubmit(e, value, toSend) !== false;
      settleCards?.(sent);
      if (sent) return dropPluginTextMarks(value);
    } catch (err) {
      settleCards?.(false);
      setPromptError(err instanceof Error ? err.message : String(err));
    }
    setAttachments(current => [...attachments, ...current]);
    const input = textareaRef.current;
    if (sessionId && input && value) {
      // A slow failure must not overwrite a new draft.
      onChange(input.value ? `${value}\n${input.value}` : value);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (slashSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSuggestIdx((i) => (i + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSuggestIdx((i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey)) {
        const picked = slashSuggestions[selectedSuggestIdx] || slashSuggestions[0];
        if (picked) {
          e.preventDefault();
          applySuggestion(picked, e.key === 'Tab');
          return;
        }
      }
    }
    const runsCommand = slashSuggestions.length === 0
      && enterRunsCommand(e, { mobile: isMobile, dismissed: slashDismissed }, pluginCommands, value);
    if (runsCommand || ((e.ctrlKey || e.metaKey || (compact && !e.shiftKey && !e.altKey)) && e.key === 'Enter')) {
      e.preventDefault();
      if (canSend) triggerSubmit();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void uploadFiles(files);
      return;
    }
    const items = e.clipboardData?.items;
    if (items && items.length > 0) {
      const pastedFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void uploadFiles(pastedFiles);
      }
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files);
    }
  };

  return (
    <div
      className={`relative shrink-0 font-mono text-xs ${isMobile ? 'min-w-0 px-2 py-1.5 [overflow-wrap:anywhere]' : compact ? 'p-1.5' : 'px-4 py-2.5'}`}
      style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.border}` }}
    >
      {slashSuggestions.length > 0 && (
        <div
          className={`mb-1.5 rounded-xl overflow-hidden shadow-2xl z-30 ${isMobile ? 'max-w-[calc(100vw-16px)]' : ''} ${compact ? '' : isMobile ? 'absolute bottom-full inset-x-2' : 'absolute bottom-full left-4 right-4'}`}
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div
            className="px-3 py-1 flex items-center justify-between text-[10px] uppercase tracking-wider"
            style={{ backgroundColor: t.bgMain, color: t.textMuted, borderBottom: `1px solid ${t.borderSubtle}` }}
          >
            <span>
              {slashContext?.mention
                ? promptsLead ? 'Routes · Models' : 'Models'
                : slashContext?.isStart
                ? 'Slash Suggestions · Commands · Routes · Skills'
                : 'Inline Suggestions · Routes · Skills'}
            </span>
            <span className="font-mono normal-case">↑↓ · ↵/Tab · Esc</span>
          </div>
          <div className="max-h-56 overflow-y-auto divide-y" style={{ borderColor: t.borderSubtle }}>
            {slashSuggestions.map((item, idx) => {
              const active = idx === selectedSuggestIdx;
              const badgeColor =
                item.kind === 'command' || item.kind === 'plugin' ? t.cyan : item.kind === 'route' ? t.blue : item.kind === 'model' ? t.green : t.purple;
              return (
                <button
                  key={item.id}
                  type="button"
                  // Keeps the keyboard selection visible in a long list.
                  ref={active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                  onMouseEnter={() => setSelectedSuggestIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestion(item);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors"
                  style={{
                    backgroundColor: active ? t.bgElevated : 'transparent',
                    color: t.textPrimary,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="text-[9px] font-mono px-1.5 py-0.5 rounded shrink-0"
                      style={{ backgroundColor: `${badgeColor}22`, color: badgeColor }}
                    >
                      {item.badge}
                    </span>
                    <span className="font-semibold font-mono truncate" style={{ color: badgeColor }}>
                      {item.label}
                    </span>
                  </div>
                  <span className="text-[10.5px] truncate text-right" style={{ color: t.textSecondary }}>
                    {item.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void uploadFiles(e.target.files);
        }}
      />

      <form onSubmit={triggerSubmit} className="space-y-1.5">
        {(working || Boolean(sendStatusText)) && (
          <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
            {working ? (
              <div role="status" className="flex items-center gap-2 min-w-0">
                {leadAgent ? (
                  <ActivitySprite
                    color={accentColor || t.blue}
                    label={`Processing with ${workingProvider || 'the lead'}${workingModel ? ` (${workingModel})` : ''}`}
                  />
                ) : workingProvider ? (
                  <span
                    className="relative inline-flex items-center justify-center w-5 h-5 shrink-0"
                    title={`Processing with ${workingProvider}${workingModel ? ` (${workingModel})` : ''}`}
                  >
                    <svg
                      className="absolute inset-0 w-5 h-5 animate-spin"
                      viewBox="0 0 20 20"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle
                        cx="10"
                        cy="10"
                        r="8.5"
                        stroke={`${accentColor || t.blue}33`}
                        strokeWidth="1.5"
                      />
                      <path
                        d="M10 1.5A8.5 8.5 0 0 1 18.5 10"
                        stroke={accentColor || t.blue}
                        strokeWidth="1.75"
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="animate-pulse inline-flex items-center justify-center">
                      <ProviderIcon provider={workingProvider} model={workingModel} size={11} t={t} />
                    </span>
                  </span>
                ) : (
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" style={{ color: accentColor || t.yellow }} />
                )}
                <span className="text-[10.5px] font-mono truncate" style={{ color: t.textMuted }}>
                  /btw to add context
                </span>
              </div>
            ) : <div />}
            <div className="flex items-center gap-1.5 shrink-0">
              {sendStatusText && (
                <span
                  role="status"
                  aria-live="polite"
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-mono truncate max-w-[220px]"
                  style={{
                    backgroundColor: t.bgElevated,
                    color: t.textSecondary,
                    border: `1px solid ${t.borderSubtle}`,
                  }}
                >
                  {sendStatusText}
                </span>
              )}
              {working && onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  title="Stop current processing (Ctrl+C)"
                  aria-label="Stop processing"
                  className={`${isMobile ? 'min-h-[36px] min-w-[36px]' : 'w-6 h-6'} rounded-md inline-flex items-center justify-center cursor-pointer transition-colors hover:opacity-90 shrink-0`}
                  style={{
                    backgroundColor: `${t.red}22`,
                    color: t.red,
                  }}
                >
                  <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                </button>
              )}
            </div>
          </div>
        )}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDragging) setIsDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDragging(false);
            }
          }}
          onDrop={handleDrop}
          className="rounded-xl px-3 py-2 space-y-2 transition-colors"
          style={{
            backgroundColor: t.bgPty,
            border: `1px solid ${isDragging ? accentColor || t.blue : t.border}`,
          }}
        >
          {pluginText && (
            <div role="status" className="text-[11px]" style={{ color: t.yellow }}>
              Includes text added by {pluginText}. Read it before sending.
            </div>
          )}
          {(attachments.length > 0 || uploading || promptError) && (
            <div className="space-y-1.5 pb-1" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
              <AttachmentList
                attachments={attachments.map(item => item.attachment)}
                t={t}
                compact
                onRemove={removeAttachment}
                imageTarget={imageTarget}
                imageFile={id => attachments.find(item => item.attachment.id === id)?.file}
              />
              {uploading && (
                <div className="flex items-center gap-1.5 text-[11px]" style={{ color: t.cyan }}>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Uploading attachment(s)...</span>
                </div>
              )}
              {promptError && (
                <div className="text-[11px]" style={{ color: t.red }}>
                  {promptError}
                </div>
              )}
            </div>
          )}

          <div
            className="flex items-start gap-2"
            style={{ fontSize: fontSize ? `${fontSize}px` : 'var(--niu-font-size, 12px)' }}
          >
            <span className="font-bold pt-0.5 shrink-0 select-none" style={{ color: accentColor || t.blue }}>
              {promptLabel}
            </span>
            <div className="relative flex-1 min-w-0">
              <div
                ref={backdropRef}
                aria-hidden="true"
                className="niu-prompt-backdrop pointer-events-none select-none absolute inset-0 overflow-y-auto overflow-x-hidden leading-relaxed"
                style={{
                  color: t.textPrimary,
                  fontSize: isMobile ? `${Math.max(16, fontSize ?? 16)}px` : fontSize ? `${fontSize}px` : 'var(--niu-font-size, 12px)',
                  minHeight: 22,
                  maxHeight: 168,
                  opacity: isComposing ? 0 : 1,
                }}
              >
                {highlightTokens.map((tok, i) =>
                  tok.kind === 'plain' ? (
                    <React.Fragment key={i}>{tok.text}</React.Fragment>
                  ) : (
                    <span
                      key={i}
                      className="niu-prompt-token"
                      style={getPromptTokenStyle(tok.kind, t)}
                    >
                      {tok.text}
                    </span>
                  )
                )}
                {value.endsWith('\n') ? '\u200b' : null}
              </div>
              <textarea
                ref={textareaRef}
                data-hc-prompt="true"
                rows={1}
                value={value}
                onChange={(e) => {
                  setCaretPos(e.target.selectionStart ?? e.target.value.length);
                  onChange(e.target.value);
                }}
                onScroll={syncScroll}
                onCompositionStart={() => setIsComposing(true)}
                onCompositionEnd={() => {
                  setIsComposing(false);
                  syncScroll();
                }}
                onClick={(e) => setCaretPos(e.currentTarget.selectionStart ?? value.length)}
                onKeyUp={(e) => setCaretPos(e.currentTarget.selectionStart ?? value.length)}
                onSelect={(e) => setCaretPos(e.currentTarget.selectionStart ?? value.length)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={placeholder}
                className="niu-prompt-textarea relative block w-full bg-transparent outline-none resize-none leading-relaxed overflow-y-auto"
                style={{
                  color: isComposing ? t.textPrimary : 'transparent',
                  WebkitTextFillColor: isComposing ? t.textPrimary : 'transparent',
                  caretColor: t.textPrimary,
                  fontSize: isMobile ? `${Math.max(16, fontSize ?? 16)}px` : fontSize ? `${fontSize}px` : 'var(--niu-font-size, 12px)',
                  minHeight: 22,
                  maxHeight: 168,
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className={`${isMobile ? 'min-h-9 min-w-9 inline-flex items-center justify-center' : ''} p-1.5 rounded-lg shrink-0 hover:opacity-80 disabled:opacity-40`}
              style={{ backgroundColor: t.bgElevated, color: t.textSecondary, border: `1px solid ${t.border}` }}
              title="Attach image(s) or file(s)"
            >
              <Paperclip className="w-3.5 h-3.5" />
            </button>
            {isMobile && (
              <button
                type="submit"
                aria-label="Send message"
                disabled={!canSend}
                className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg disabled:opacity-40"
                style={{ backgroundColor: t.bgElevated, color: accentColor || t.blue }}
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {(leftHint || rightHint) && (
          <div className={`flex items-center justify-between gap-2 text-[10.5px] px-1 ${isMobile ? 'flex-wrap [&_button]:max-w-full' : ''}`} style={{ color: t.textMuted }}>
            <div className={isMobile ? 'flex min-w-0 max-w-full flex-wrap items-center gap-2' : 'flex items-center gap-2 truncate'}>{leftHint}</div>
            <div className={isMobile ? 'flex min-w-0 max-w-full flex-wrap items-center gap-2' : 'shrink-0'}>{rightHint}</div>
          </div>
        )}
      </form>
    </div>
  );
}
