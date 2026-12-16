import { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldAlert, Terminal } from 'lucide-react';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { ProviderId } from '../types';
import { normalizeFreeTextAnswer } from '../lib/freeTextAnswer';

export interface StreamPromptOption {
  id: string;
  keyHint: string;
  label: string;
  keys: string[];
  kind: 'approve' | 'deny' | 'neutral';
  /** Option opens a text input in the agent; answered inline from the card. */
  freeText?: boolean;
}

export interface ActiveBlockedPrompt {
  sessionId: string;
  herdrId: string;
  agentName: string;
  provider: ProviderId;
  model?: string;
  title: string;
  preview: string;
  options: StreamPromptOption[];
}

function FreeTextField({
  option,
  busy,
  onSend,
  onCancel,
  t,
}: {
  option: StreamPromptOption;
  busy: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  t: ThemeTokens;
}) {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const answer = normalizeFreeTextAnswer(value);
  const send = () => {
    if (answer && !busy) onSend(answer);
  };
  return (
    <div className="flex items-center gap-1.5 w-full" role="group" aria-label={`Answer: ${option.label}`}>
      <input
        ref={ref}
        type="text"
        value={value}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            send();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder={option.label}
        aria-label={`Type your answer: ${option.label}`}
        className="flex-1 min-w-0 px-2.5 py-1 rounded-lg text-[11.5px] outline-none disabled:opacity-50"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary }}
      />
      <button
        type="button"
        onClick={send}
        disabled={busy || !answer}
        aria-label="Send answer"
        className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
        style={{ backgroundColor: `${t.cyan}1c`, border: `1px solid ${t.cyan}66`, color: t.cyan }}
      >
        {busy && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
        <span>Send</span>
      </button>
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        aria-label="Cancel answer"
        className="px-2.5 py-1 rounded-lg text-[11.5px] hover:opacity-90 disabled:opacity-50"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
      >
        Cancel
      </button>
    </div>
  );
}

export function StreamPromptCard({
  prompts,
  onSelectOption,
  onOpenPty,
  t,
}: {
  prompts: ActiveBlockedPrompt[];
  onSelectOption: (
    herdrId: string,
    keys: string[],
    optionLabel: string,
    optionKind?: 'approve' | 'deny' | 'neutral',
    text?: string
  ) => Promise<void>;
  onOpenPty?: (herdrId: string) => void;
  t: ThemeTokens;
}) {
  const [sendingId, setSendingId] = useState<string | null>(null);
  /** `${herdrId}:${optionId}` of the free-text option currently expanded. */
  const [typingKey, setTypingKey] = useState<string | null>(null);

  if (prompts.length === 0) return null;

  return (
    <div className="px-4 pb-2 space-y-2 shrink-0">
      {prompts.map((p) => {
        const pColor = getProviderColor(p.provider, t);
        const busy = sendingId === p.herdrId;
        return (
          <div
            key={`${p.sessionId}:${p.herdrId}`}
            className="rounded-xl overflow-hidden shadow-lg"
            style={{
              backgroundColor: t.bgChrome,
              border: `1px solid ${t.yellow}77`,
            }}
          >
            {/* Header */}
            <div
              className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
              style={{
                backgroundColor: `${t.yellow}14`,
                borderBottom: `1px solid ${t.yellow}33`,
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" style={{ color: t.yellow }} />
                <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
                  {p.agentName}
                </span>
                <span
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                  style={{ backgroundColor: t.bgMain, color: t.cyan }}
                >
                  {p.herdrId}
                </span>
                <span className="text-[10px] font-mono truncate" style={{ color: pColor }}>
                  {p.provider}{p.model ? `/${p.model}` : ''}
                </span>
              </div>
              {onOpenPty && (
                <button
                  type="button"
                  onClick={() => onOpenPty(p.herdrId)}
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono inline-flex items-center gap-1 shrink-0 hover:opacity-85"
                  style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
                  title="Open live TUI"
                >
                  <Terminal className="w-2.5 h-2.5" />
                  <span>TUI ↗</span>
                </button>
              )}
            </div>

            {/* Prompt title + context preview */}
            <div className="px-3 py-2 space-y-2">
              <div className="text-[12px] font-medium" style={{ color: t.textPrimary }}>
                {p.title}
              </div>

              {p.preview && (
                <pre
                  className="rounded-lg px-2.5 py-1.5 text-[11px] font-mono whitespace-pre-wrap break-words max-h-28 overflow-y-auto leading-relaxed"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.borderSubtle}`,
                    color: t.textSecondary,
                  }}
                >
                  {p.preview}
                </pre>
              )}

              {/* Clickable options */}
              <div className="flex items-center flex-wrap gap-1.5 pt-0.5">
                {p.options.map((opt) => {
                  const optKey = `${p.herdrId}:${opt.id}`;
                  if (opt.freeText && typingKey === optKey) {
                    return (
                      <FreeTextField
                        key={opt.id}
                        option={opt}
                        busy={busy}
                        t={t}
                        onCancel={() => setTypingKey(null)}
                        onSend={(text) => {
                          setSendingId(p.herdrId);
                          void onSelectOption(p.herdrId, opt.keys, opt.label, opt.kind, text)
                            .then(() => setTypingKey(null))
                            .catch(() => {})
                            .finally(() => setSendingId((cur) => (cur === p.herdrId ? null : cur)));
                        }}
                      />
                    );
                  }
                  const accent =
                    opt.kind === 'approve'
                      ? t.green
                      : opt.kind === 'deny'
                        ? t.red
                        : t.cyan;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      aria-label={opt.freeText ? `${opt.label} (type an answer)` : undefined}
                      onClick={() => {
                        if (opt.freeText) {
                          setTypingKey(optKey);
                          return;
                        }
                        setSendingId(p.herdrId);
                        void onSelectOption(p.herdrId, opt.keys, opt.label, opt.kind).finally(() => {
                          setSendingId((cur) => (cur === p.herdrId ? null : cur));
                        });
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 disabled:opacity-50"
                      style={{
                        backgroundColor: `${accent}1c`,
                        border: `1px solid ${accent}66`,
                        color: accent,
                      }}
                    >
                      {busy ? (
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                      ) : (
                        <kbd
                          className="px-1 py-0.5 rounded text-[9.5px] font-mono leading-none"
                          style={{
                            backgroundColor: t.bgMain,
                            border: `1px solid ${accent}44`,
                            color: accent,
                          }}
                        >
                          {opt.keyHint}
                        </kbd>
                      )}
                      <span className="truncate max-w-[260px]">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
