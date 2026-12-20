import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MessageSquare, Send, X } from 'lucide-react';
import type { DiffLineAnchor } from '../../lib/diffComments';
import type { ThemeTokens } from '../../theme';

const SOFT_CHAR_LIMIT = 2000;

export function formatAnchorBadge(anchor: DiffLineAnchor): string {
  if (anchor.side === 'file') return 'File comment';
  if (anchor.oldStartLine != null && anchor.newStartLine != null) {
    const oldSpan =
      anchor.oldEndLine != null && anchor.oldEndLine !== anchor.oldStartLine
        ? `L${anchor.oldStartLine}-L${anchor.oldEndLine}`
        : `L${anchor.oldStartLine}`;
    const newSpan =
      anchor.newEndLine != null && anchor.newEndLine !== anchor.newStartLine
        ? `L${anchor.newStartLine}-L${anchor.newEndLine}`
        : `L${anchor.newStartLine}`;
    return `old ${oldSpan} / new ${newSpan}`;
  }
  const { startLine: start, endLine: end } = anchor;
  if (start == null) return 'File comment';
  const span = end != null && end !== start ? `L${start}-L${end}` : `L${start}`;
  return anchor.side === 'old' ? `${span} deleted` : span;
}

export interface DiffCommentEditorProps {
  anchor: DiffLineAnchor;
  mode?: 'create' | 'edit';
  initialBody?: string;
  onSave: (body: string) => void;
  onSendNow?: (body: string) => void | Promise<void>;
  sendNowDisabled?: boolean;
  sendNowDisabledReason?: string;
  sending?: boolean;
  onCancel: () => void;
  t: ThemeTokens;
}

export function DiffCommentEditor({
  anchor,
  mode = 'create',
  initialBody = '',
  onSave,
  onSendNow,
  sendNowDisabled = false,
  sendNowDisabledReason,
  sending = false,
  onCancel,
  t,
}: DiffCommentEditorProps) {
  const [body, setBody] = useState(initialBody);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(260, Math.max(72, el.scrollHeight))}px`;
  }, [body]);

  const trimmed = body.trim();
  const canSave = trimmed.length > 0 && !sending;
  const canSendNow = Boolean(onSendNow) && !sendNowDisabled && trimmed.length > 0 && !sending;
  const overSoftLimit = body.length > SOFT_CHAR_LIMIT;
  const badge = formatAnchorBadge(anchor);
  const primaryTextColor = t.isLight ? '#ffffff' : t.bgPty;

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        if (canSendNow && onSendNow) void onSendNow(trimmed);
      } else if (canSave) {
        onSave(trimmed);
      }
    }
  };

  const sendTooltip = !onSendNow
    ? 'Direct send unavailable'
    : sendNowDisabled
    ? sendNowDisabledReason || 'Lead is currently unavailable'
    : 'Save and send immediately to Lead (Shift+Ctrl/Cmd+Enter)';

  return (
    <div
      className="sticky left-0 w-full max-w-full px-3 py-2 font-sans"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="rounded-lg overflow-hidden shadow-sm"
        style={{
          backgroundColor: t.bgChrome,
          border: `1px solid ${t.blue}66`,
        }}
      >
        {/* Header */}
        <div
          className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
          style={{
            backgroundColor: t.bgElevated,
            borderBottom: `1px solid ${t.borderSubtle}`,
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquare className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
            <span
              className="px-1.5 py-0.5 rounded font-mono text-[10.5px] font-medium shrink-0"
              style={{
                backgroundColor: `${t.blue}20`,
                color: t.blue,
              }}
            >
              {badge}
            </span>
            <span className="truncate font-mono text-[10.5px]" style={{ color: t.textMuted }}>
              {mode === 'edit' ? 'Editing comment' : anchor.filePath}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-0.5 rounded niu-hover-surface"
            style={{ color: t.textMuted }}
            title="Cancel (Esc)"
            aria-label="Cancel comment"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Textarea */}
        <div className="p-2.5">
          <textarea
            ref={textareaRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={sending}
            placeholder="Leave feedback for Lead…"
            rows={3}
            className="w-full resize-none rounded-md px-2.5 py-2 text-xs leading-relaxed outline-none font-sans"
            style={{
              backgroundColor: t.bgMain,
              color: t.textPrimary,
              border: `1px solid ${overSoftLimit ? t.yellow : t.border}`,
            }}
          />

          {/* Footer */}
          <div className="mt-2 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5 text-[10.5px] min-w-0">
              <span className="hidden sm:inline" style={{ color: t.textMuted }}>
                Ctrl/Cmd+Enter save
                {onSendNow && !sendNowDisabled ? ' · Shift+Ctrl/Cmd+Enter send' : ''} · Esc cancel
              </span>
              {(overSoftLimit || body.length >= 1500) && (
                <span
                  className="font-mono"
                  style={{ color: overSoftLimit ? t.yellow : t.textMuted }}
                >
                  {body.length.toLocaleString()} / {SOFT_CHAR_LIMIT.toLocaleString()}
                  {overSoftLimit ? ' (long comment)' : ''}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              <button
                type="button"
                onClick={onCancel}
                disabled={sending}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium niu-hover-surface disabled:opacity-50"
                style={{
                  color: t.textSecondary,
                  border: `1px solid ${t.borderSubtle}`,
                }}
              >
                Cancel
              </button>

              {mode === 'create' && (
                <button
                  type="button"
                  disabled={!canSendNow}
                  onClick={() => {
                    if (canSendNow && onSendNow) void onSendNow(trimmed);
                  }}
                  title={sendTooltip}
                  className="px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 niu-hover-surface disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: t.bgElevated,
                    color: canSendNow ? t.textPrimary : t.textMuted,
                    border: `1px solid ${t.border}`,
                  }}
                >
                  <Send className="w-3 h-3" />
                  {sending ? 'Sending...' : 'Send Now'}
                </button>
              )}

              <button
                type="button"
                disabled={!canSave}
                onClick={() => {
                  if (canSave) onSave(trimmed);
                }}
                className="px-3 py-1 rounded-md text-[11px] font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: t.blue,
                  color: primaryTextColor,
                }}
              >
                {mode === 'edit' ? 'Save' : 'Add to Review'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
