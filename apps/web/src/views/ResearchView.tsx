import React, { useState } from 'react';
import {
  FlaskConical,
} from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { ChatAttachment, ResearchSessionRecord } from '../types';
import { AttachmentList } from '../components/AttachmentList';
import { HerdrTerminalPromptBar } from '../components/HerdrTerminalPromptBar';
import { parseJsonArray } from '../lib/format';

// ============================================================================
// Projectless Research View (Wired to /api/research — Gemini Flash + 7d TTL)
// ============================================================================

export function ResearchView({
  sessions,
  defaultModel,
  onReload,
  t,
}: {
  sessions: ResearchSessionRecord[];
  defaultModel: string;
  onReload: () => Promise<void>;
  t: ThemeTokens;
}) {
  const [activeId, setActiveId] = useState(sessions[0]?.id || '');
  const [model, setModel] = useState(defaultModel || 'gemini-4-hydrogen-medium');
  const [promptInput, setPromptInput] = useState('');
  const [researchError, setResearchError] = useState<string | null>(null);

  const active = sessions.find((s) => s.id === activeId) || sessions[0];
  const messages = active
    ? parseJsonArray<{ role: string; text: string; attachments?: ChatAttachment[] }>(active.messages_json)
    : [];

  const handleNew = async () => {
    setResearchError(null);
    try {
      const res = await hubFetch<{ session: ResearchSessionRecord }>('/api/research', {
        method: 'POST',
        body: JSON.stringify({ title: `Research #${sessions.length + 1}`, model }),
      });
      await onReload();
      setActiveId(res.session.id);
    } catch (err: unknown) {
      setResearchError(`Failed to create session: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSend = async (e?: React.FormEvent, val?: string, attached: ChatAttachment[] = []) => {
    e?.preventDefault();
    const text = (val !== undefined ? val : promptInput).trim();
    if (!text && attached.length === 0) return;
    setResearchError(null);
    try {
      let targetId = active?.id;
      if (!targetId) {
        const created = await hubFetch<{ session: ResearchSessionRecord }>('/api/research', {
          method: 'POST',
          body: JSON.stringify({ title: (text || attached[0]?.name || 'Research').slice(0, 42), model }),
        });
        targetId = created.session.id;
        setActiveId(targetId);
      }

      await hubFetch(`/api/research/${encodeURIComponent(targetId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ prompt: text, attachments: attached }),
      });
      setPromptInput('');
      await onReload();
    } catch (err: unknown) {
      setResearchError(`Failed to send message: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="flex-1 flex min-w-0 overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <aside
        className="w-72 shrink-0 flex flex-col overflow-hidden"
        style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.border}` }}
      >
        <div className="h-11 px-3 flex items-center justify-between" style={{ borderBottom: `1px solid ${t.border}` }}>
          <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: t.textPrimary }}>
            <FlaskConical className="w-4 h-4" style={{ color: t.purple }} /> Research
          </span>
          <button
            type="button"
            onClick={handleNew}
            className="px-2 py-0.5 rounded text-[11px] font-medium"
            style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
          >
            + New
          </button>
        </div>

        <div className="p-2.5 space-y-1.5 font-mono text-[11px]" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: t.textMuted }}>Model:</span>
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="rounded px-1.5 py-0.5 outline-none"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.blue }}
            >
              <option value="gemini-4-hydrogen-medium">gemini-4-hydrogen-medium (default)</option>
              <option value="gemini-4-neon-medium">gemini-4-neon-medium</option>
              <option value="sonnet">claude/sonnet</option>
              <option value="qwen2.5-coder:32b">ollama/qwen2.5-coder</option>
            </select>
          </div>
          <div className="text-[10px]" style={{ color: t.textSecondary }}>
            Projectless · Auto-deletes after 7d unless Archived
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {sessions.map((s) => (
            <div
              key={s.id}
              onClick={() => setActiveId(s.id)}
              className="p-2.5 rounded-lg cursor-pointer space-y-1"
              style={{
                backgroundColor: s.id === active?.id ? t.bgElevated : 'transparent',
                border: `1px solid ${s.id === active?.id ? t.border : 'transparent'}`,
              }}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-medium truncate" style={{ color: t.textPrimary }}>{s.title}</span>
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    setResearchError(null);
                    try {
                      await hubFetch(`/api/research/${encodeURIComponent(s.id)}/archive`, {
                        method: 'PATCH',
                        body: JSON.stringify({ archived: !s.archived }),
                      });
                      await onReload();
                    } catch (err: unknown) {
                      setResearchError(`Failed to update archive: ${err instanceof Error ? err.message : String(err)}`);
                    }
                  }}
                  className="px-1.5 py-0.5 rounded text-[9.5px] font-mono shrink-0"
                  style={{
                    backgroundColor: s.archived ? `${t.green}22` : `${t.yellow}20`,
                    color: s.archived ? t.green : t.yellow,
                  }}
                >
                  {s.archived ? 'Archived' : 'Archive'}
                </button>
              </div>
              <div className="flex justify-between text-[10px] font-mono" style={{ color: t.textMuted }}>
                <span>{s.model}</span>
                <span>{s.archived ? 'Kept' : '7d TTL'}</span>
              </div>
            </div>
          ))}
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <div
          className="h-11 px-4 flex items-center justify-between font-mono text-xs shrink-0"
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
        >
          <span className="truncate font-semibold" style={{ color: t.textPrimary }}>
            no-project · {active?.title || 'Start a new research thread'}
          </span>
          <span style={{ color: active?.archived ? t.green : t.yellow }}>
            {active?.archived ? 'Archived' : 'Auto-delete: 7d'}
          </span>
        </div>

        {researchError && (
          <div
            role="alert"
            className="mx-4 mt-3 rounded-xl px-3.5 py-2 font-mono text-xs flex items-center justify-between gap-2"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
          >
            <span>{researchError}</span>
            <button type="button" onClick={() => setResearchError(null)} className="underline text-[11px]">
              Dismiss
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 font-mono text-xs" style={{ backgroundColor: t.bgPty }}>
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-2 py-12">
              <FlaskConical className="w-7 h-7" style={{ color: t.purple }} />
              <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                Projectless Research Scratchpad
              </div>
              <div className="text-[11px] max-w-sm" style={{ color: t.textSecondary }}>
                Ask quick questions without attaching a repository. Unarchived threads expire automatically after 7 days.
              </div>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="font-semibold" style={{ color: m.role === 'user' ? t.cyan : t.blue }}>
                  {m.role === 'user' ? '❯ you' : `✦ ${active?.model || model}`}
                </div>
                {m.text && <div className="pl-4 whitespace-pre-wrap" style={{ color: t.textPrimary }}>{m.text}</div>}
                {m.attachments && m.attachments.length > 0 && (
                  <div className="pl-4">
                    <AttachmentList attachments={m.attachments} t={t} />
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <HerdrTerminalPromptBar
          promptLabel="✦"
          accentColor={t.purple}
          value={promptInput}
          onChange={setPromptInput}
          onSubmit={handleSend}
          placeholder={`Ask ${model} (projectless · Shift+Enter for newline)...`}
          t={t}
          leftHint="Projectless Research · 7d TTL unless archived"
          rightHint={<span>{model}</span>}
        />
      </div>
    </div>
  );
}
