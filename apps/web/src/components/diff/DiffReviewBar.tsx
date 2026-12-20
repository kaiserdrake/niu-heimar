import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ListChecks,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  Send,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { ResolvedDiffComment } from '../../lib/diffComments';
import { getAgentStatusColor, type ThemeTokens } from '../../theme';
import type { LeadLoadState } from '../../HerdrPtyGrid';
import type { AgentNode } from '../../types';
import { formatAnchorBadge } from './DiffCommentEditor';

export type DiffLeadState = 'ready' | 'working' | 'blocked' | 'starting' | 'offline';

export function deriveDiffLeadState(
  leadAgent?: AgentNode | null,
  leadBusy?: boolean,
  leadLoadState?: LeadLoadState,
): DiffLeadState {
  if (leadLoadState && leadLoadState !== 'idle') return 'starting';
  if (!leadAgent?.herdr_id || leadAgent.role === 'orchestrator-parked' || (leadAgent.hc_state && leadAgent.hc_state !== 'live')) return 'offline';
  if (leadAgent.status === 'blocked') return 'blocked';
  if (leadBusy || leadAgent.status === 'working') return 'working';
  return 'ready';
}

export interface DiffReviewBarProps {
  drafts: ResolvedDiffComment[];
  sentCount: number;
  overallNote: string;
  onOverallNoteChange: (note: string) => void;
  leadAgent?: AgentNode | null;
  leadBusy?: boolean;
  leadLoadState?: LeadLoadState;
  sending?: boolean;
  isMobile?: boolean;
  onSendBatch?: () => void | Promise<void>;
  onAttachToChat?: () => void;
  onClearSent: () => void;
  onJumpToComment: (resolved: ResolvedDiffComment) => void;
  onDeleteDraft: (commentId: string) => void;
  onJumpToLead?: () => void;
  t: ThemeTokens;
}

export function DiffReviewBar({
  drafts,
  sentCount,
  overallNote,
  onOverallNoteChange,
  leadAgent = null,
  leadBusy = false,
  leadLoadState,
  sending = false,
  isMobile = false,
  onSendBatch,
  onAttachToChat,
  onClearSent,
  onJumpToComment,
  onDeleteDraft,
  onJumpToLead,
  t,
}: DiffReviewBarProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const draftCount = drafts.length;
  const totalCount = draftCount + sentCount;
  const leadState = deriveDiffLeadState(leadAgent, leadBusy, leadLoadState);

  const draftFileCount = useMemo(
    () => new Set(drafts.map((d) => d.comment.anchor.filePath)).size,
    [drafts],
  );

  const draftsByFile = useMemo(() => {
    const map = new Map<string, ResolvedDiffComment[]>();
    for (const d of drafts) {
      const fp = d.comment.anchor.filePath;
      const list = map.get(fp);
      if (list) list.push(d);
      else map.set(fp, [d]);
    }
    return Array.from(map.entries());
  }, [drafts]);

  if (totalCount === 0) return null;

  const primaryTextColor = t.isLight ? '#ffffff' : t.bgPty;
  const leadDotColor =
    leadState === 'offline' || leadState === 'starting'
      ? t.textMuted
      : leadState === 'working'
      ? t.blue
      : leadState === 'blocked'
      ? t.yellow
      : leadAgent
      ? getAgentStatusColor(leadAgent.status, t) === t.border
        ? t.green
        : getAgentStatusColor(leadAgent.status, t)
      : t.textMuted;

  const leadStatusLabel =
    leadState === 'working'
      ? 'working'
      : leadState === 'blocked'
      ? 'waiting on prompt'
      : leadState === 'starting'
      ? 'starting'
      : leadState === 'offline'
      ? 'offline'
      : 'ready';

  const canSend = (leadState === 'ready' || leadState === 'working') && draftCount > 0 && !sending && Boolean(onSendBatch);

  return (
    <div
      className="shrink-0 max-h-[55%] overflow-y-auto font-sans z-20"
      style={{
        backgroundColor: t.bgChrome,
        borderTop: `1px solid ${t.border}`,
        boxShadow: t.isLight ? '0 -2px 10px rgba(0,0,0,0.06)' : '0 -2px 12px rgba(0,0,0,0.28)',
      }}
    >
      {/* Blocked Warning Banner */}
      {leadState === 'blocked' && draftCount > 0 && (
        <div
          className="px-4 py-1.5 flex items-center justify-between gap-2 text-[11px]"
          style={{
            backgroundColor: `${t.yellow}1a`,
            borderBottom: `1px solid ${t.yellow}44`,
            color: t.yellow,
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Lead is waiting for your input in the terminal.</span>
          </div>
          {onJumpToLead && (
            <button
              type="button"
              onClick={onJumpToLead}
              className="px-2 py-0.5 rounded font-semibold shrink-0 flex items-center gap-1 niu-hover-surface"
              style={{ border: `1px solid ${t.yellow}66`, color: t.yellow }}
            >
              Jump to Lead
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>
      )}

      {/* Expandable Review Drafts Drawer */}
      {drawerOpen && draftCount > 0 && (
        <div
          className="max-h-60 overflow-y-auto px-4 py-2.5 space-y-2.5"
          style={{
            backgroundColor: t.bgMain,
            borderBottom: `1px solid ${t.borderSubtle}`,
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold" style={{ color: t.textPrimary }}>
              Draft review comments ({draftCount})
            </span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="text-[11px] niu-hover-surface px-1.5 py-0.5 rounded"
              style={{ color: t.textMuted }}
            >
              Close
            </button>
          </div>

          {draftsByFile.map(([filePath, items]) => (
            <div key={filePath} className="space-y-1">
              <div
                className="font-mono text-[10.5px] font-semibold truncate"
                style={{ color: t.textSecondary }}
                title={filePath}
              >
                {filePath}
              </div>
              <div className="space-y-1">
                {items.map((resolved) => {
                  const badge = formatAnchorBadge(
                    resolved.resolvedAnchor ?? resolved.comment.anchor,
                  );
                  return (
                    <div
                      key={resolved.comment.id}
                      className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-md text-xs"
                      style={{
                        backgroundColor: t.bgChrome,
                        border: `1px solid ${t.borderSubtle}`,
                        borderLeft: `2px solid ${
                          resolved.anchorState === 'outdated' || resolved.anchorState === 'shifted'
                            ? t.yellow
                            : t.blue
                        }`,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToComment(resolved);
                          if (isMobile) setDrawerOpen(false);
                        }}
                        className="flex items-start gap-2 min-w-0 flex-1 text-left"
                      >
                        <span
                          className="font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0 mt-0.5"
                          style={{ backgroundColor: t.bgElevated, color: t.blue }}
                        >
                          {badge}
                        </span>
                        <span
                          className="min-w-0 text-[11.5px] line-clamp-2 break-words"
                          style={{ color: t.textPrimary }}
                        >
                          {resolved.comment.body}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteDraft(resolved.comment.id)}
                        className="p-1 rounded shrink-0 niu-hover-surface"
                        style={{ color: t.textMuted }}
                        title="Delete draft"
                        aria-label="Delete draft"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Expandable Overall Note Input */}
      {noteOpen && (
        <div
          className="px-4 py-2"
          style={{
            backgroundColor: t.bgMain,
            borderBottom: `1px solid ${t.borderSubtle}`,
          }}
        >
          <label className="block text-[10.5px] font-medium mb-1" style={{ color: t.textSecondary }}>
            Overall note (optional)
          </label>
          <textarea
            value={overallNote}
            onChange={(e) => onOverallNoteChange(e.target.value)}
            rows={2}
            placeholder="Add an overall instruction for Lead (included at the top of the feedback)…"
            className="w-full resize-none rounded-md px-2.5 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: t.bgChrome,
              color: t.textPrimary,
              border: `1px solid ${t.border}`,
            }}
          />
        </div>
      )}

      {/* Main Sticky Bar Row */}
      <div className="px-4 py-2.5 flex items-center justify-between gap-2.5 flex-wrap text-xs">
        {/* Left: Count Badge, Overall Note Toggle, Lead Status Pill */}
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <span
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: draftCount > 0 ? `${t.blue}1f` : `${t.green}1a`,
              color: draftCount > 0 ? t.blue : t.green,
            }}
          >
            <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" />
            {draftCount > 0 ? (
              <span>
                {draftCount} review comment{draftCount === 1 ? '' : 's'} across {draftFileCount}{' '}
                file{draftFileCount === 1 ? '' : 's'}
              </span>
            ) : (
              <span>
                {sentCount} sent comment{sentCount === 1 ? '' : 's'}
              </span>
            )}
          </span>

          {draftCount > 0 && (
            <button
              type="button"
              onClick={() => setNoteOpen((v) => !v)}
              className="px-2 py-1 rounded-md text-[11px] flex items-center gap-1 niu-hover-surface"
              style={{
                backgroundColor: noteOpen || overallNote.trim() ? t.bgElevated : 'transparent',
                color: overallNote.trim() ? t.blue : t.textSecondary,
                border: `1px solid ${t.borderSubtle}`,
              }}
              title="Add an overall note for the batch review"
            >
              <StickyNote className="w-3 h-3" />
              <span>Overall note (optional)</span>
              {noteOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
            </button>
          )}

          {/* Lead Status Pill */}
          <div
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md font-mono text-[10.5px] max-w-full"
            style={{
              backgroundColor: t.bgElevated,
              border: `1px solid ${t.borderSubtle}`,
              color: t.textSecondary,
            }}
            title={
              leadAgent
                ? `${leadAgent.herdr_id} · ${leadAgent.provider}/${leadAgent.model} (${leadStatusLabel})`
                : `Lead ${leadStatusLabel}`
            }
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${leadState === 'working' ? 'animate-pulse' : ''}`}
              style={{ backgroundColor: leadDotColor }}
            />
            {leadAgent ? (
              <span className="truncate">
                <strong style={{ color: t.textPrimary }}>{leadAgent.herdr_id}</strong>
                {!isMobile && (
                  <span style={{ color: t.textMuted }}>
                    {' '}
                    · {leadAgent.provider}/{leadAgent.model}
                  </span>
                )}
              </span>
            ) : (
              <span>{leadState === 'starting' ? 'Starting Lead...' : 'Lead Offline'}</span>
            )}
          </div>
        </div>

        {/* Right: Review Drafts, Attach to Chat, Clear Sent, Primary Send CTA */}
        <div className="flex items-center gap-1.5 flex-wrap ml-auto">
          {draftCount > 0 && (
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className="px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1 niu-hover-surface"
              style={{
                backgroundColor: drawerOpen ? t.bgElevated : 'transparent',
                color: t.textSecondary,
                border: `1px solid ${t.borderSubtle}`,
              }}
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Review drafts</span>
              {drawerOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
            </button>
          )}

          {sentCount > 0 && (
            <button
              type="button"
              onClick={onClearSent}
              className="px-2.5 py-1.5 rounded-md text-[11px] font-medium niu-hover-surface"
              style={{
                color: t.textSecondary,
                border: `1px solid ${t.borderSubtle}`,
              }}
              title="Remove all sent comments from this session"
            >
              Clear sent ({sentCount})
            </button>
          )}

          {draftCount > 0 && onAttachToChat && (
            <button
              type="button"
              onClick={onAttachToChat}
              className="px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1 niu-hover-surface"
              style={{
                backgroundColor: t.bgElevated,
                color: t.textPrimary,
                border: `1px solid ${t.border}`,
              }}
              title="Insert formatted diff review into the Chat prompt composer"
            >
              <Paperclip className="w-3.5 h-3.5" />
              <span>Attach to Chat</span>
            </button>
          )}

          {/* State-aware Primary Send CTA */}
          {leadState === 'blocked' ? (
            <>
              <button
                type="button"
                disabled
                className="px-3 py-1.5 rounded-md text-[11px] font-semibold opacity-55 cursor-not-allowed"
                style={{
                  backgroundColor: `${t.yellow}24`,
                  color: t.yellow,
                  border: `1px solid ${t.yellow}55`,
                }}
                title="Lead is blocked on a permission prompt in the terminal"
              >
                Lead Waiting on Prompt
              </button>
              {onJumpToLead && (
                <button
                  type="button"
                  onClick={onJumpToLead}
                  className="px-2.5 py-1.5 rounded-md text-[11px] font-semibold flex items-center gap-1"
                  style={{
                    backgroundColor: t.blue,
                    color: primaryTextColor,
                  }}
                >
                  <span>Jump to Lead</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </>
          ) : leadState === 'offline' || leadState === 'starting' ? (
            <>
              <button
                type="button"
                disabled
                className="px-3 py-1.5 rounded-md text-[11px] font-semibold opacity-55 cursor-not-allowed"
                style={{
                  backgroundColor: t.bgElevated,
                  color: t.textMuted,
                  border: `1px solid ${t.border}`,
                }}
              >
                {leadState === 'starting' ? 'Starting Lead...' : 'Lead Offline'}
              </button>
              {onJumpToLead && (
                <button
                  type="button"
                  onClick={onJumpToLead}
                  className="px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1 niu-hover-surface"
                  style={{
                    backgroundColor: t.bgElevated,
                    color: t.textPrimary,
                    border: `1px solid ${t.border}`,
                  }}
                >
                  <span>Open Chat</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </>
          ) : (
            draftCount > 0 && (
              <button
                type="button"
                disabled={!canSend}
                onClick={() => {
                  if (canSend && onSendBatch) {
                    void onSendBatch();
                  }
                }}
                className="px-3 py-1.5 rounded-md text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: leadState === 'working' ? t.purple : t.blue,
                  color: primaryTextColor,
                }}
                title={
                  leadState === 'working'
                    ? 'Queue feedback as /btw without interrupting Lead'
                    : 'Send all draft comments to Lead'
                }
              >
                {sending ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>
                  {sending
                    ? 'Sending...'
                    : leadState === 'working'
                    ? `Send as /btw (${draftCount})`
                    : `Send to Lead (${draftCount})`}
                </span>
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
