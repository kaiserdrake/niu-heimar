import { Check, Pencil, RefreshCw, Send, Trash2 } from 'lucide-react';
import type { ResolvedDiffComment } from '../../lib/diffComments';
import type { ThemeTokens } from '../../theme';
import { DiffCommentEditor, formatAnchorBadge } from './DiffCommentEditor';
import { LiveText } from '../../lib/liveText';

function formatRelativeTime(ts?: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export interface DiffCommentThreadProps {
  comments: ResolvedDiffComment[];
  editingCommentId?: string | null;
  sendingCommentId?: string | null;
  sendDisabled?: boolean;
  sendDisabledReason?: string;
  showFilePath?: boolean;
  showSnippet?: boolean;
  sticky?: boolean;
  onStartEdit: (commentId: string) => void;
  onSaveEdit: (commentId: string, body: string) => void;
  onCancelEdit: () => void;
  onDelete: (commentId: string) => void;
  onSendSingle?: (commentId: string) => void | Promise<void>;
  onHighlightRange?: (resolved: ResolvedDiffComment) => void;
  t: ThemeTokens;
}

export function DiffCommentThread({
  comments,
  editingCommentId = null,
  sendingCommentId = null,
  sendDisabled = false,
  sendDisabledReason,
  showFilePath = false,
  showSnippet = false,
  sticky = true,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDelete,
  onSendSingle,
  onHighlightRange,
  t,
}: DiffCommentThreadProps) {
  if (comments.length === 0) return null;

  return (
    <div
      className={`${sticky ? 'sticky left-0' : ''} w-full max-w-full px-3 py-1.5 font-sans`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="rounded-lg overflow-hidden divide-y"
        style={{
          backgroundColor: t.bgChrome,
          border: `1px solid ${t.border}`,
          borderColor: t.border,
        }}
      >
        {comments.map((resolved, idx) => {
          const { comment, anchorState, resolvedAnchor } = resolved;

          if (editingCommentId === comment.id) {
            return (
              <div
                key={comment.id}
                style={{
                  borderTop: idx > 0 ? `1px solid ${t.borderSubtle}` : undefined,
                }}
              >
                <DiffCommentEditor
                  anchor={resolvedAnchor ?? comment.anchor}
                  mode="edit"
                  initialBody={comment.body}
                  onSave={(nextBody) => onSaveEdit(comment.id, nextBody)}
                  onCancel={onCancelEdit}
                  t={t}
                />
              </div>
            );
          }

          const isOutdatedOrShifted = anchorState === 'outdated' || anchorState === 'shifted';
          const isSent = comment.status === 'sent';
          const accentColor = isOutdatedOrShifted
            ? t.yellow
            : isSent
            ? t.green
            : t.blue;

          const rangeBadge = formatAnchorBadge(resolvedAnchor ?? comment.anchor);
          const isSendingThis = sendingCommentId === comment.id;
          const canSend = Boolean(onSendSingle) && !sendDisabled && !sendingCommentId;
          const sendTooltip = !onSendSingle
            ? 'Direct send unavailable'
            : sendDisabled
            ? sendDisabledReason || 'Lead is currently unavailable'
            : isSent
            ? 'Re-send this comment to Lead'
            : 'Send this comment to Lead';

          const canHighlight = Boolean(onHighlightRange) && resolved.renderLineIndex >= 0;

          return (
            <div
              key={comment.id}
              data-comment-id={comment.id}
              className="px-3 py-2"
              style={{
                borderLeft: `2px solid ${accentColor}`,
                borderTop: idx > 0 ? `1px solid ${t.borderSubtle}` : undefined,
                opacity: isSent && anchorState === 'resolved' ? 0.8 : 1,
              }}
            >
              {/* Meta & Actions Row */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                  {/* Primary Status Pill */}
                  {isSent ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{ backgroundColor: `${t.green}20`, color: t.green }}
                    >
                      <Check className="w-2.5 h-2.5" />
                      Sent{comment.sentAt ? <LiveText read={() => ` · ${formatRelativeTime(comment.sentAt)}`} /> : ''}
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{ backgroundColor: `${t.blue}20`, color: t.blue }}
                    >
                      Draft
                    </span>
                  )}

                  {/* Anchor State Pill */}
                  {anchorState === 'shifted' && (
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
                      title="Lines moved since this comment was drafted"
                    >
                      Shifted
                    </span>
                  )}
                  {anchorState === 'outdated' && (
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
                      title="Anchored lines changed or were removed from the diff"
                    >
                      Outdated
                    </span>
                  )}
                  {anchorState === 'resolved' && (
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{ backgroundColor: `${t.green}18`, color: t.textSecondary }}
                      title="File is no longer in the working tree diff"
                    >
                      Resolved
                    </span>
                  )}

                  {/* Clickable Range Badge */}
                  <button
                    type="button"
                    disabled={!canHighlight}
                    onClick={() => {
                      if (canHighlight) onHighlightRange?.(resolved);
                    }}
                    className={`px-1.5 py-0.5 rounded font-mono text-[10.5px] ${
                      canHighlight ? 'cursor-pointer niu-hover-surface' : 'cursor-default'
                    }`}
                    style={{
                      backgroundColor: t.bgElevated,
                      color: t.textSecondary,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                    title={canHighlight ? 'Highlight anchored lines' : undefined}
                  >
                    {rangeBadge}
                  </button>

                  {showFilePath && (
                    <span
                      className="font-mono text-[10.5px] truncate max-w-[260px]"
                      style={{ color: t.textMuted }}
                      title={comment.anchor.filePath}
                    >
                      {comment.anchor.filePath}
                    </span>
                  )}
                </div>

                {/* Compact Action Buttons */}
                <div className="flex items-center gap-1 shrink-0">
                  {!isSent && (
                    <button
                      type="button"
                      onClick={() => onStartEdit(comment.id)}
                      className="px-1.5 py-0.5 rounded text-[10.5px] flex items-center gap-1 niu-hover-surface"
                      style={{ color: t.textSecondary }}
                      title="Edit comment"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Edit</span>
                    </button>
                  )}

                  {onSendSingle && (
                    <button
                      type="button"
                      disabled={!canSend}
                      onClick={() => {
                        if (canSend) void onSendSingle(comment.id);
                      }}
                      title={sendTooltip}
                      className="px-1.5 py-0.5 rounded text-[10.5px] flex items-center gap-1 niu-hover-surface disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{ color: isSent ? t.textSecondary : t.blue }}
                    >
                      {isSendingThis ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <Send className="w-3 h-3" />
                      )}
                      <span>{isSendingThis ? 'Sending...' : isSent ? 'Re-send' : 'Send'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onDelete(comment.id)}
                    className="px-1.5 py-0.5 rounded text-[10.5px] flex items-center gap-1 niu-hover-surface"
                    style={{ color: t.textMuted }}
                    title="Delete comment"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span className="sr-only sm:not-sr-only">Delete</span>
                  </button>
                </div>
              </div>

              {/* Optional Snippet Preview for Outdated/Unanchored Comments */}
              {showSnippet && comment.anchor.snippetLines.length > 0 && (
                <pre
                  className="mt-1.5 px-2 py-1 rounded font-mono text-[10.5px] leading-4 overflow-x-auto"
                  style={{
                    backgroundColor: t.bgMain,
                    color: t.textMuted,
                    border: `1px solid ${t.borderSubtle}`,
                  }}
                >
                  {comment.anchor.snippetLines.slice(0, 4).join('\n')}
                  {comment.anchor.snippetLines.length > 4
                    ? `\n... (+${comment.anchor.snippetLines.length - 4} more lines)`
                    : ''}
                </pre>
              )}

              {/* Comment Body */}
              <div
                className="mt-1.5 text-xs leading-relaxed whitespace-pre-wrap break-words"
                style={{ color: isSent ? t.textSecondary : t.textPrimary }}
              >
                {comment.body}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
