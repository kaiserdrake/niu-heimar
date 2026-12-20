import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileDiff,
  FileMinus2,
  FilePenLine,
  FilePlus2,
  Filter,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  buildAnchorFromSelection,
  buildFileAnchor,
  formatDiffFeedbackMessage,
  loadSessionDiffComments,
  reanchorComments,
  saveSessionDiffComments,
  subscribeToSessionDiffComments,
  type DiffComment,
  type DiffLineAnchor,
  type ResolvedDiffComment,
} from '../lib/diffComments';
import { parseWorkingTreeDiffFiles, type ParsedDiffFile } from '../lib/diffParser';
import { DiffCommentEditor } from '../components/diff/DiffCommentEditor';
import { DiffCommentThread } from '../components/diff/DiffCommentThread';
import { deriveDiffLeadState, DiffReviewBar } from '../components/diff/DiffReviewBar';
import type { LeadLoadState } from '../HerdrPtyGrid';
import type { ThemeTokens } from '../theme';
import type { AgentNode } from '../types';

export interface DiffViewProps {
  sessionId: string;
  diffText: string;
  onRefresh: () => void | Promise<void>;
  loading?: boolean;
  error?: string | null;
  hasWorktree?: boolean;
  worktreeBranch?: string | null;
  revealPath?: string | null;
  onRevealed?: () => void;
  leadAgent?: AgentNode | null;
  leadBusy?: boolean;
  leadLoadState?: LeadLoadState;
  diffStaleHint?: boolean;
  feedbackPending?: boolean;
  onSendFeedback?: (message: string, sessionId: string) => Promise<boolean>;
  onAttachToPrompt?: (text: string) => void;
  onJumpToLead?: () => void;
  isMobile?: boolean;
  t: ThemeTokens;
}

interface ActiveComposer {
  filePath: string;
  /** -1 for file-level comment; >= 0 for line index in file.lines beneath which editor renders */
  renderLineIndex: number;
  startIdx: number;
  endIdx: number;
  anchor: DiffLineAnchor;
}

interface DragSelection {
  filePath: string;
  anchorIdx: number;
  currentIdx: number;
}

interface FlashHighlight {
  filePath: string;
  startIdx: number;
  endIdx: number;
}

interface FileCommentBucket {
  fileLevel: ResolvedDiffComment[];
  byLineIndex: Map<number, ResolvedDiffComment[]>;
  outdated: ResolvedDiffComment[];
  draftCount: number;
  sentCount: number;
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function getLineSpanForResolved(
  file: ParsedDiffFile,
  resolved: ResolvedDiffComment,
): { startIdx: number; endIdx: number } | null {
  if (resolved.renderLineIndex < 0) return null;
  const end = resolved.renderLineIndex;
  let start = end;
  let remaining = Math.max(1, resolved.comment.anchor.snippetLines.length);
  while (start > 0 && remaining > 1) {
    start--;
    if (file.lines[start]?.kind !== 'hunk') remaining--;
  }
  return { startIdx: start, endIdx: end };
}

interface DiffFileSectionProps {
  file: ParsedDiffFile;
  isCollapsed: boolean;
  bucket?: FileCommentBucket;
  activeComposer: ActiveComposer | null;
  dragSelection: DragSelection | null;
  flashHighlight: FlashHighlight | null;
  mobileTappedIdx: number | null;
  mobileRangeStartIdx: number | null;
  editingCommentId: string | null;
  sendingCommentId: string | null;
  sendDisabled: boolean;
  sendDisabledReason?: string;
  isMobile: boolean;
  t: ThemeTokens;
  registerSection: (filePath: string, el: HTMLElement | null) => void;
  onToggleCollapse: (filePath: string) => void;
  onOpenFileComment: (file: ParsedDiffFile) => void;
  onGutterMouseDown: (e: MouseEvent, file: ParsedDiffFile, lineIdx: number) => void;
  onLineNumberClick: (e: MouseEvent, file: ParsedDiffFile, lineIdx: number) => void;
  onRowMouseEnter: (filePath: string, lineIdx: number) => void;
  onMobileTapLine: (file: ParsedDiffFile, lineIdx: number) => void;
  onMobileCommentTapped: (file: ParsedDiffFile, lineIdx: number) => void;
  onMobileStartRange: (filePath: string, lineIdx: number) => void;
  onMobileCancelTap: () => void;
  onSaveNewComment: (anchor: DiffLineAnchor, body: string) => void;
  onSendNewCommentNow?: (anchor: DiffLineAnchor, body: string) => void | Promise<void>;
  onCancelComposer: () => void;
  onStartEdit: (commentId: string) => void;
  onSaveEdit: (commentId: string, body: string) => void;
  onCancelEdit: () => void;
  onDeleteComment: (commentId: string) => void;
  onSendSingleComment?: (commentId: string) => void | Promise<void>;
  onHighlightRange: (resolved: ResolvedDiffComment) => void;
}

const DiffFileSection = memo(function DiffFileSection({
  file,
  isCollapsed,
  bucket,
  activeComposer,
  dragSelection,
  flashHighlight,
  mobileTappedIdx,
  mobileRangeStartIdx,
  editingCommentId,
  sendingCommentId,
  sendDisabled,
  sendDisabledReason,
  isMobile,
  t,
  registerSection,
  onToggleCollapse,
  onOpenFileComment,
  onGutterMouseDown,
  onLineNumberClick,
  onRowMouseEnter,
  onMobileTapLine,
  onMobileCommentTapped,
  onMobileStartRange,
  onMobileCancelTap,
  onSaveNewComment,
  onSendNewCommentNow,
  onCancelComposer,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteComment,
  onSendSingleComment,
  onHighlightRange,
}: DiffFileSectionProps) {
  const outdatedCount = bucket?.outdated.length ?? 0;
  const hasOutdatedDrafts = Boolean(bucket?.outdated.some((r) => r.comment.status === 'draft'));
  const [outdatedOpen, setOutdatedOpen] = useState(hasOutdatedDrafts);

  useEffect(() => {
    if (hasOutdatedDrafts) setOutdatedOpen(true);
  }, [hasOutdatedDrafts]);

  const fileKind = file.isBinary ? 'binary' : file.status;
  const StatusIcon =
    fileKind === 'added'
      ? FilePlus2
      : fileKind === 'deleted'
      ? FileMinus2
      : fileKind === 'binary'
      ? FileCode2
      : fileKind === 'renamed'
      ? FileDiff
      : FilePenLine;
  const statusAccent =
    fileKind === 'added'
      ? t.green
      : fileKind === 'deleted'
      ? t.red
      : fileKind === 'binary'
      ? t.yellow
      : fileKind === 'renamed'
      ? t.purple
      : t.blue;

  const dragMin = dragSelection ? Math.min(dragSelection.anchorIdx, dragSelection.currentIdx) : -1;
  const dragMax = dragSelection ? Math.max(dragSelection.anchorIdx, dragSelection.currentIdx) : -1;
  const composerMin =
    activeComposer && activeComposer.renderLineIndex >= 0
      ? Math.min(activeComposer.startIdx, activeComposer.endIdx)
      : -1;
  const composerMax =
    activeComposer && activeComposer.renderLineIndex >= 0
      ? Math.max(activeComposer.startIdx, activeComposer.endIdx)
      : -1;

  const draftCount = bucket?.draftCount ?? 0;
  const sentCount = bucket?.sentCount ?? 0;

  return (
    <section
      ref={(el) => registerSection(file.filePath, el)}
      className="rounded-xl overflow-hidden"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
    >
      {/* File Header */}
      <div
        className="w-full px-3 py-2 flex items-center justify-between gap-2"
        style={{
          borderBottom: isCollapsed ? 'none' : `1px solid ${t.borderSubtle}`,
        }}
      >
        <button
          type="button"
          onClick={() => onToggleCollapse(file.filePath)}
          aria-expanded={!isCollapsed}
          className="flex items-center gap-2 min-w-0 flex-1 text-left niu-hover-surface rounded px-1 py-0.5 -mx-1"
        >
          {isCollapsed ? (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
          )}
          <StatusIcon className="w-3.5 h-3.5 shrink-0" style={{ color: statusAccent }} />
          <span
            className="font-semibold truncate"
            style={{ color: t.textPrimary }}
            title={file.oldPath ? `${file.oldPath} -> ${file.filePath}` : file.filePath}
          >
            {file.oldPath ? `${file.oldPath} → ${file.filePath}` : file.filePath}
          </span>
          <span
            className="text-[10px] px-1.5 py-0.5 rounded uppercase shrink-0"
            style={{ backgroundColor: `${statusAccent}1c`, color: statusAccent }}
          >
            {fileKind}
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          {draftCount > 0 && (
            <span
              className="px-1.5 py-0.5 rounded font-sans text-[10px] font-semibold"
              style={{ backgroundColor: `${t.blue}20`, color: t.blue }}
            >
              {draftCount} draft{draftCount === 1 ? '' : 's'}
            </span>
          )}
          {sentCount > 0 && (
            <span
              className="px-1.5 py-0.5 rounded font-sans text-[10px] font-semibold"
              style={{ backgroundColor: `${t.green}20`, color: t.green }}
            >
              {sentCount} sent
            </span>
          )}
          {file.additions > 0 && <span style={{ color: t.green }}>+{file.additions}</span>}
          {file.removals > 0 && <span style={{ color: t.red }}>-{file.removals}</span>}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenFileComment(file);
            }}
            className="p-1 rounded-md niu-hover-surface"
            style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
            title="Add file-level comment"
            aria-label={`Add file-level comment on ${file.filePath}`}
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!isCollapsed && (
        <div className="overflow-x-auto py-1" style={{ backgroundColor: t.bgMain }}>
          {/* File-level comments */}
          {bucket && bucket.fileLevel.length > 0 && (
            <DiffCommentThread
              comments={bucket.fileLevel}
              editingCommentId={editingCommentId}
              sendingCommentId={sendingCommentId}
              sendDisabled={sendDisabled}
              sendDisabledReason={sendDisabledReason}
              onStartEdit={onStartEdit}
              onSaveEdit={onSaveEdit}
              onCancelEdit={onCancelEdit}
              onDelete={onDeleteComment}
              onSendSingle={onSendSingleComment}
              onHighlightRange={onHighlightRange}
              t={t}
            />
          )}

          {/* File-level composer */}
          {activeComposer && activeComposer.renderLineIndex === -1 && (
            <DiffCommentEditor
              anchor={activeComposer.anchor}
              mode="create"
              onSave={(body) => onSaveNewComment(activeComposer.anchor, body)}
              onSendNow={
                onSendNewCommentNow
                  ? (body) => onSendNewCommentNow(activeComposer.anchor, body)
                  : undefined
              }
              sendNowDisabled={sendDisabled}
              sendNowDisabledReason={sendDisabledReason}
              onCancel={onCancelComposer}
              t={t}
            />
          )}

          {/* Per-file Outdated Comments Tray */}
          {outdatedCount > 0 && bucket && (
            <div className="sticky left-0 w-full max-w-full px-3 py-1 font-sans">
              <div
                className="rounded-lg overflow-hidden"
                style={{
                  backgroundColor: `${t.yellow}12`,
                  border: `1px solid ${t.yellow}44`,
                }}
              >
                <button
                  type="button"
                  onClick={() => setOutdatedOpen((v) => !v)}
                  className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-medium"
                  style={{ color: t.yellow }}
                >
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Outdated comments on this file ({outdatedCount})
                  </span>
                  {outdatedOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
                {outdatedOpen && (
                  <div className="pb-1">
                    <DiffCommentThread
                      comments={bucket.outdated}
                      editingCommentId={editingCommentId}
                      sendingCommentId={sendingCommentId}
                      sendDisabled={sendDisabled}
                      sendDisabledReason={sendDisabledReason}
                      showSnippet
                      sticky={false}
                      onStartEdit={onStartEdit}
                      onSaveEdit={onSaveEdit}
                      onCancelEdit={onCancelEdit}
                      onDelete={onDeleteComment}
                      onSendSingle={onSendSingleComment}
                      t={t}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Mobile two-tap range hint */}
          {isMobile && mobileRangeStartIdx !== null && (
            <div
              className="sticky left-0 w-full max-w-full px-3 py-2 flex items-center justify-between gap-2 font-sans text-xs"
              style={{
                backgroundColor: `${t.blue}1f`,
                borderBottom: `1px solid ${t.blue}44`,
                color: t.blue,
              }}
            >
              <span>Tap another line in this file to finish range selection</span>
              <button
                type="button"
                onClick={onMobileCancelTap}
                className="px-2 py-1 rounded text-[11px] font-medium"
                style={{ border: `1px solid ${t.blue}55`, color: t.blue }}
              >
                Cancel
              </button>
            </div>
          )}

          {/* Binary / Empty File Cards */}
          {file.isBinary ? (
            <div className="sticky left-0 w-full max-w-full px-4 py-4 font-sans flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
                <FileCode2 className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
                <span>Binary file changed — line diff is not available.</span>
              </div>
              <button
                type="button"
                onClick={() => onOpenFileComment(file)}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 niu-hover-surface"
                style={{
                  backgroundColor: t.bgElevated,
                  color: t.textPrimary,
                  border: `1px solid ${t.border}`,
                }}
              >
                <MessageSquarePlus className="w-3.5 h-3.5" style={{ color: t.blue }} />
                Add file comment
              </button>
            </div>
          ) : file.lines.length === 0 ? (
            <div className="sticky left-0 w-full max-w-full px-4 py-3 font-sans text-xs" style={{ color: t.textMuted }}>
              {file.status === 'renamed'
                ? 'File renamed with no content changes.'
                : file.status === 'added'
                ? 'Empty file added.'
                : file.status === 'deleted'
                ? 'Empty file deleted.'
                : 'No line changes in this file.'}
            </div>
          ) : (
            file.lines.map((line, i) => {
              const isAdd = line.kind === 'add';
              const isDel = line.kind === 'del';
              const isHunk = line.kind === 'hunk';
              const prefix = isAdd ? '+' : isDel ? '-' : isHunk ? '' : ' ';

              const isDragged = !isHunk && dragMin !== -1 && i >= dragMin && i <= dragMax;
              const isComposerSelected =
                !isHunk && composerMin !== -1 && i >= composerMin && i <= composerMax;
              const isFlashed =
                !isHunk &&
                flashHighlight !== null &&
                i >= flashHighlight.startIdx &&
                i <= flashHighlight.endIdx;
              const isMobileSelected =
                !isHunk && (mobileTappedIdx === i || mobileRangeStartIdx === i);
              const isHighlighted =
                isDragged || isComposerSelected || isFlashed || isMobileSelected;

              const rowBg = isFlashed
                ? `${t.yellow}2e`
                : isHighlighted
                ? `${t.blue}22`
                : isAdd
                ? t.diffAddBg
                : isDel
                ? t.diffDelBg
                : isHunk
                ? `${t.blue}14`
                : undefined;

              const rowColor = isAdd
                ? t.green
                : isDel
                ? t.red
                : isHunk
                ? t.blue
                : t.textSecondary;

              const lineComments = bucket?.byLineIndex.get(i);
              const showEditorHere = activeComposer?.renderLineIndex === i;
              const showMobileBar = isMobile && mobileTappedIdx === i && mobileRangeStartIdx === null && !showEditorHere;
              const tapLineLabel =
                line.newLine != null
                  ? `L${line.newLine}`
                  : line.oldLine != null
                  ? `L${line.oldLine} deleted`
                  : '';

              return (
                <div key={i}>
                  <div
                    onMouseEnter={() => {
                      if (!isHunk) onRowMouseEnter(file.filePath, i);
                    }}
                    onClick={() => {
                      if (isMobile && !isHunk) onMobileTapLine(file, i);
                    }}
                    className={`group flex w-max min-w-full items-stretch font-mono text-[11.5px] leading-5 ${
                      isMobile && !isHunk ? 'cursor-pointer' : ''
                    }`}
                    style={{
                      backgroundColor: rowBg,
                      color: rowColor,
                      boxShadow: isHighlighted ? `inset 2px 0 0 ${isFlashed ? t.yellow : t.blue}` : undefined,
                    }}
                  >
                    {/* Desktop "+" Gutter Column */}
                    {!isMobile && (
                      <span
                        className="w-6 shrink-0 flex items-center justify-center select-none"
                        style={{ borderRight: `1px solid ${t.borderSubtle}` }}
                      >
                        {!isHunk && (
                          <button
                            type="button"
                            onMouseDown={(e) => onGutterMouseDown(e, file, i)}
                            onClick={(e) => {
                              if (e.detail === 0) onMobileCommentTapped(file, i);
                            }}
                            className="w-4 h-4 rounded flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                            style={{
                              backgroundColor: t.blue,
                              color: t.isLight ? '#ffffff' : t.bgPty,
                            }}
                            title="Add comment (drag or Shift+Click for multi-line range)"
                            aria-label={`Comment on ${tapLineLabel || 'line'}`}
                          >
                            <Plus className="w-3 h-3" strokeWidth={2.5} />
                          </button>
                        )}
                      </span>
                    )}

                    {/* Old Line Number */}
                    <span
                      onClick={(e) => {
                        if (!isMobile && !isHunk) onLineNumberClick(e, file, i);
                      }}
                      className={`w-10 px-1.5 text-right select-none shrink-0 text-[10px] ${
                        !isMobile && !isHunk ? 'cursor-pointer' : ''
                      }`}
                      style={{ color: t.textMuted, borderRight: `1px solid ${t.borderSubtle}` }}
                    >
                      {isHunk ? '' : (line.oldLine ?? '')}
                    </span>

                    {/* New Line Number */}
                    <span
                      onClick={(e) => {
                        if (!isMobile && !isHunk) onLineNumberClick(e, file, i);
                      }}
                      className={`w-10 px-1.5 text-right select-none shrink-0 text-[10px] ${
                        !isMobile && !isHunk ? 'cursor-pointer' : ''
                      }`}
                      style={{ color: t.textMuted, borderRight: `1px solid ${t.borderSubtle}` }}
                    >
                      {isHunk ? '' : (line.newLine ?? '')}
                    </span>

                    {/* Code Content */}
                    <span className="px-2.5 whitespace-pre flex-1">
                      {prefix}
                      {line.text}
                    </span>
                  </div>

                  {/* Mobile Touch Tap Bar */}
                  {showMobileBar && (
                    <div
                      className="sticky left-0 w-full max-w-full px-3 py-1.5 flex items-center gap-2 font-sans"
                      style={{
                        backgroundColor: t.bgElevated,
                        borderTop: `1px solid ${t.borderSubtle}`,
                        borderBottom: `1px solid ${t.borderSubtle}`,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onMobileCommentTapped(file, i)}
                        className="min-h-[40px] px-3 rounded-md text-xs font-semibold flex items-center gap-1.5"
                        style={{
                          backgroundColor: t.blue,
                          color: t.isLight ? '#ffffff' : t.bgPty,
                        }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Comment {tapLineLabel}
                      </button>
                      <button
                        type="button"
                        onClick={() => onMobileStartRange(file.filePath, i)}
                        className="min-h-[40px] px-3 rounded-md text-xs font-medium"
                        style={{
                          backgroundColor: t.bgChrome,
                          color: t.textPrimary,
                          border: `1px solid ${t.border}`,
                        }}
                      >
                        Select range…
                      </button>
                      <button
                        type="button"
                        onClick={onMobileCancelTap}
                        className="min-h-[40px] px-2.5 rounded-md text-xs ml-auto"
                        style={{ color: t.textMuted }}
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {/* Anchored Comments Thread */}
                  {lineComments && lineComments.length > 0 && (
                    <DiffCommentThread
                      comments={lineComments}
                      editingCommentId={editingCommentId}
                      sendingCommentId={sendingCommentId}
                      sendDisabled={sendDisabled}
                      sendDisabledReason={sendDisabledReason}
                      onStartEdit={onStartEdit}
                      onSaveEdit={onSaveEdit}
                      onCancelEdit={onCancelEdit}
                      onDelete={onDeleteComment}
                      onSendSingle={onSendSingleComment}
                      onHighlightRange={onHighlightRange}
                      t={t}
                    />
                  )}

                  {/* Inline Composer */}
                  {showEditorHere && activeComposer && (
                    <DiffCommentEditor
                      anchor={activeComposer.anchor}
                      mode="create"
                      onSave={(body) => onSaveNewComment(activeComposer.anchor, body)}
                      onSendNow={
                        onSendNewCommentNow
                          ? (body) => onSendNewCommentNow(activeComposer.anchor, body)
                          : undefined
                      }
                      sendNowDisabled={sendDisabled}
                      sendNowDisabledReason={sendDisabledReason}
                      onCancel={onCancelComposer}
                      t={t}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
});

export function DiffView({
  sessionId,
  diffText,
  onRefresh,
  loading = false,
  error = null,
  hasWorktree = false,
  worktreeBranch = null,
  revealPath = null,
  onRevealed,
  leadAgent = null,
  leadBusy = false,
  leadLoadState,
  diffStaleHint = false,
  feedbackPending = false,
  onSendFeedback,
  onAttachToPrompt,
  onJumpToLead,
  isMobile = false,
  t,
}: DiffViewProps) {
  const [composerDiff, setComposerDiff] = useState<string | null>(null);
  const displayedDiff = composerDiff ?? diffText;
  const files = useMemo(() => parseWorkingTreeDiffFiles(displayedDiff), [displayedDiff]);
  const filesByPath = useMemo(() => new Map(files.map((f) => [f.filePath, f])), [files]);
  const isClean = !displayedDiff.trim() || displayedDiff.trim() === '(working tree clean)';

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [commentedOnly, setCommentedOnly] = useState(false);
  const [comments, setComments] = useState<DiffComment[]>(() =>
    loadSessionDiffComments(sessionId),
  );
  const [overallNote, setOverallNote] = useState('');
  const [activeComposer, setActiveComposer] = useState<ActiveComposer | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [dragSelection, setDragSelection] = useState<DragSelection | null>(null);
  const [lastAnchor, setLastAnchor] = useState<{ filePath: string; lineIdx: number } | null>(null);
  const [mobileTapped, setMobileTapped] = useState<{ filePath: string; lineIdx: number } | null>(null);
  const [mobileRangeStart, setMobileRangeStart] = useState<{ filePath: string; lineIdx: number } | null>(null);
  const [flashHighlight, setFlashHighlight] = useState<FlashHighlight | null>(null);
  const [sendingBatch, setSendingBatch] = useState(false);
  const [sendingCommentId, setSendingCommentId] = useState<string | null>(null);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [navIndex, setNavIndex] = useState(-1);

  const sections = useRef(new Map<string, HTMLElement>());
  const flashTimerRef = useRef<number | null>(null);
  const dragRef = useRef<DragSelection | null>(null);
  dragRef.current = dragSelection;

  useEffect(() => subscribeToSessionDiffComments(sessionId, setComments), [sessionId]);

  // Clear flash timer on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  const updateSessionComments = useCallback(
    (updater: (prev: DiffComment[]) => DiffComment[]) => {
      if (!sessionId) return;
      const next = updater(loadSessionDiffComments(sessionId));
      saveSessionDiffComments(sessionId, next);
    },
    [sessionId],
  );

  // Reveal requested file from sidepanel
  useEffect(() => {
    if (!revealPath || loading) return;
    const target =
      files.find((f) => f.filePath === revealPath) ??
      files.find((f) => f.filePath.endsWith(`/${revealPath}`));
    if (target) {
      setCollapsed((prev) => ({ ...prev, [target.filePath]: false }));
      sections.current.get(target.filePath)?.scrollIntoView({ block: 'start' });
    }
    onRevealed?.();
  }, [revealPath, loading, files, onRevealed]);

  // Re-anchor comments against current parsed files
  const resolvedComments = useMemo(
    () => reanchorComments(comments, files),
    [comments, files],
  );
  const resolvedMap = useMemo(
    () => new Map(resolvedComments.map((r) => [r.comment.id, r])),
    [resolvedComments],
  );

  const {
    bucketsByFile,
    unanchoredDrafts,
    resolvedMissingSent,
    allDrafts,
    sentCount,
    navigableComments,
  } = useMemo(() => {
    const buckets = new Map<string, FileCommentBucket>();
    const unanchored: ResolvedDiffComment[] = [];
    const resolvedSent: ResolvedDiffComment[] = [];
    const drafts: ResolvedDiffComment[] = [];
    let sent = 0;

    for (const r of resolvedComments) {
      if (r.comment.status === 'draft') drafts.push(r);
      else sent++;

      const fileExists = filesByPath.has(r.comment.anchor.filePath);
      if (!fileExists) {
        if (r.comment.status === 'draft') unanchored.push(r);
        else resolvedSent.push(r);
        continue;
      }

      const fp = r.comment.anchor.filePath;
      let bucket = buckets.get(fp);
      if (!bucket) {
        bucket = {
          fileLevel: [],
          byLineIndex: new Map(),
          outdated: [],
          draftCount: 0,
          sentCount: 0,
        };
        buckets.set(fp, bucket);
      }
      if (r.comment.status === 'draft') bucket.draftCount++;
      else bucket.sentCount++;

      if (r.anchorState === 'outdated') {
        bucket.outdated.push(r);
      } else if (r.comment.anchor.side === 'file' || r.renderLineIndex < 0) {
        bucket.fileLevel.push(r);
      } else {
        const list = bucket.byLineIndex.get(r.renderLineIndex);
        if (list) list.push(r);
        else bucket.byLineIndex.set(r.renderLineIndex, [r]);
      }
    }

    // Order navigable comments by file order then line index
    const nav: ResolvedDiffComment[] = [...unanchored];
    for (const file of files) {
      const b = buckets.get(file.filePath);
      if (!b) continue;
      nav.push(...b.fileLevel);
      nav.push(...b.outdated);
      const lineKeys = Array.from(b.byLineIndex.keys()).sort((a, c) => a - c);
      for (const k of lineKeys) {
        nav.push(...(b.byLineIndex.get(k) ?? []));
      }
    }

    return {
      bucketsByFile: buckets,
      unanchoredDrafts: unanchored,
      resolvedMissingSent: resolvedSent,
      allDrafts: drafts,
      sentCount: sent,
      navigableComments: nav,
    };
  }, [resolvedComments, files, filesByPath]);

  const commentedFileCount = bucketsByFile.size;
  const visibleFiles = useMemo(() => {
    if (!commentedOnly) return files;
    return files.filter((f) => bucketsByFile.has(f.filePath));
  }, [files, commentedOnly, bucketsByFile]);

  // Auto-disable commentedOnly if all comments are removed
  useEffect(() => {
    if (commentedOnly && commentedFileCount === 0) setCommentedOnly(false);
  }, [commentedOnly, commentedFileCount]);

  // Lead availability
  const leadState = deriveDiffLeadState(leadAgent, leadBusy, leadLoadState);
  const sendingFeedback = feedbackPending || sendingBatch || sendingCommentId !== null;
  const sendDisabled = !sessionId || sendingFeedback || !onSendFeedback
    || (leadState !== 'ready' && leadState !== 'working');
  const sendDisabledReason = sendingFeedback
    ? 'Sending feedback'
    : !sessionId || !onSendFeedback
    ? 'Sending feedback is unavailable'
    : leadState === 'blocked'
    ? 'Lead is waiting for your input in the terminal'
    : leadState === 'starting'
    ? 'Lead is starting up'
    : leadState === 'offline'
    ? 'No active Lead in this session'
    : undefined;

  // Open line range composer
  const openLineComposer = useCallback(
    (file: ParsedDiffFile, startIdx: number, endIdx: number) => {
      const lo = Math.min(startIdx, endIdx);
      let hi = Math.min(file.lines.length - 1, Math.max(startIdx, endIdx));
      while (hi >= lo && file.lines[hi]?.kind === 'hunk') hi--;
      const anchor = buildAnchorFromSelection(file, lo, hi);
      setEditingCommentId(null);
      setMobileTapped(null);
      setMobileRangeStart(null);
      setComposerDiff(displayedDiff);
      setActiveComposer({
        filePath: file.filePath,
        renderLineIndex: anchor.side === 'file' ? -1 : hi,
        startIdx: lo,
        endIdx: hi,
        anchor,
      });
    },
    [displayedDiff],
  );

  // Global mouseup to finalize drag selection
  useEffect(() => {
    if (!dragSelection) return;
    const handleMouseUp = () => {
      const current = dragRef.current;
      setDragSelection(null);
      if (!current) return;
      const file = filesByPath.get(current.filePath);
      if (!file) return;
      setLastAnchor({ filePath: current.filePath, lineIdx: current.anchorIdx });
      openLineComposer(file, current.anchorIdx, current.currentIdx);
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, [dragSelection, filesByPath, openLineComposer]);

  const registerSection = useCallback((filePath: string, el: HTMLElement | null) => {
    if (el) sections.current.set(filePath, el);
    else sections.current.delete(filePath);
  }, []);

  const handleToggleCollapse = useCallback((filePath: string) => {
    setCollapsed((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
  }, []);

  const handleOpenFileComment = useCallback((file: ParsedDiffFile) => {
    setCollapsed((prev) => ({ ...prev, [file.filePath]: false }));
    setEditingCommentId(null);
    setComposerDiff(displayedDiff);
    setActiveComposer({
      filePath: file.filePath,
      renderLineIndex: -1,
      startIdx: -1,
      endIdx: -1,
      anchor: buildFileAnchor(file),
    });
  }, [displayedDiff]);

  const handleGutterMouseDown = useCallback(
    (e: MouseEvent, file: ParsedDiffFile, lineIdx: number) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey && lastAnchor && lastAnchor.filePath === file.filePath) {
        openLineComposer(file, lastAnchor.lineIdx, lineIdx);
        return;
      }
      setDragSelection({ filePath: file.filePath, anchorIdx: lineIdx, currentIdx: lineIdx });
    },
    [lastAnchor, openLineComposer],
  );

  const handleLineNumberClick = useCallback(
    (e: MouseEvent, file: ParsedDiffFile, lineIdx: number) => {
      if (e.shiftKey && lastAnchor && lastAnchor.filePath === file.filePath) {
        e.preventDefault();
        openLineComposer(file, lastAnchor.lineIdx, lineIdx);
        return;
      }
      setLastAnchor({ filePath: file.filePath, lineIdx });
    },
    [lastAnchor, openLineComposer],
  );

  const handleRowMouseEnter = useCallback((filePath: string, lineIdx: number) => {
    setDragSelection((prev) => {
      if (!prev || prev.filePath !== filePath || prev.currentIdx === lineIdx) return prev;
      return { ...prev, currentIdx: lineIdx };
    });
  }, []);

  const handleMobileTapLine = useCallback(
    (file: ParsedDiffFile, lineIdx: number) => {
      if (mobileRangeStart && mobileRangeStart.filePath === file.filePath) {
        openLineComposer(file, mobileRangeStart.lineIdx, lineIdx);
        return;
      }
      setMobileRangeStart(null);
      setMobileTapped((prev) =>
        prev && prev.filePath === file.filePath && prev.lineIdx === lineIdx
          ? null
          : { filePath: file.filePath, lineIdx },
      );
    },
    [mobileRangeStart, openLineComposer],
  );

  const handleMobileCommentTapped = useCallback(
    (file: ParsedDiffFile, lineIdx: number) => {
      openLineComposer(file, lineIdx, lineIdx);
    },
    [openLineComposer],
  );

  const handleMobileStartRange = useCallback((filePath: string, lineIdx: number) => {
    setMobileTapped(null);
    setMobileRangeStart({ filePath, lineIdx });
  }, []);

  const handleMobileCancelTap = useCallback(() => {
    setMobileTapped(null);
    setMobileRangeStart(null);
  }, []);

  const triggerFlash = useCallback(
    (resolved: ResolvedDiffComment) => {
      const file = filesByPath.get(resolved.comment.anchor.filePath);
      if (!file) return;
      const span = getLineSpanForResolved(file, resolved);
      if (!span) return;
      setFlashHighlight({ filePath: file.filePath, ...span });
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        setFlashHighlight(null);
      }, 1600);
    },
    [filesByPath],
  );

  const jumpToResolvedComment = useCallback(
    (resolved: ResolvedDiffComment) => {
      const fp = resolved.comment.anchor.filePath;
      if (filesByPath.has(fp)) {
        setCollapsed((prev) => (prev[fp] ? { ...prev, [fp]: false } : prev));
      }
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-comment-id="${CSS.escape(resolved.comment.id)}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          sections.current.get(fp)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        triggerFlash(resolved);
      });
    },
    [filesByPath, triggerFlash],
  );

  const handleStepComment = useCallback(
    (delta: 1 | -1) => {
      if (navigableComments.length === 0) return;
      const nextIdx =
        navIndex < 0
          ? delta === 1
            ? 0
            : navigableComments.length - 1
          : (navIndex + delta + navigableComments.length) % navigableComments.length;
      setNavIndex(nextIdx);
      jumpToResolvedComment(navigableComments[nextIdx]);
    },
    [navigableComments, navIndex, jumpToResolvedComment],
  );

  // Comment CRUD
  const handleCancelComposer = useCallback(() => {
    setActiveComposer(null);
    setComposerDiff(null);
  }, []);
  const handleStartEdit = useCallback((commentId: string) => {
    setActiveComposer(null);
    setComposerDiff(displayedDiff);
    setEditingCommentId(commentId);
  }, [displayedDiff]);
  const handleCancelEdit = useCallback(() => {
    setEditingCommentId(null);
    setComposerDiff(null);
  }, []);

  const handleSaveNewComment = useCallback(
    (anchor: DiffLineAnchor, body: string) => {
      const now = Date.now();
      const comment: DiffComment = {
        id: makeId('dc'),
        sessionId,
        anchor,
        body,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      };
      updateSessionComments((prev) => [...prev, comment]);
      handleCancelComposer();
    },
    [sessionId, updateSessionComments, handleCancelComposer],
  );

  const handleSaveEdit = useCallback(
    (commentId: string, body: string) => {
      const now = Date.now();
      updateSessionComments((prev) =>
        prev.map((c) => (c.id === commentId ? { ...c, body, updatedAt: now } : c)),
      );
      handleCancelEdit();
    },
    [handleCancelEdit, updateSessionComments],
  );

  const handleDeleteComment = useCallback(
    (commentId: string) => {
      updateSessionComments((prev) => prev.filter((c) => c.id !== commentId));
      if (editingCommentId === commentId) handleCancelEdit();
    },
    [editingCommentId, handleCancelEdit, updateSessionComments],
  );

  const handleClearSent = useCallback(() => {
    updateSessionComments((prev) => prev.filter((c) => c.status !== 'sent'));
  }, [updateSessionComments]);

  const dispatchComments = useCallback(
    async (
      targets: DiffComment[],
      summary?: string,
    ): Promise<boolean> => {
      if (!sessionId || !onSendFeedback || targets.length === 0) return false;
      const { message } = formatDiffFeedbackMessage(targets, files, {
        summary,
        worktreeBranch,
        resolvedMap,
      });

      const ok = await onSendFeedback(message, sessionId);
      if (!ok) return false;

      const sentAt = Date.now();
      const sentBatchId = makeId('batch');
      const sentBodies = new Map(targets.map((c) => [c.id, c.body]));
      const markSent = (list: DiffComment[]) =>
        list.map((c) =>
          sentBodies.get(c.id) === c.body
            ? { ...c, status: 'sent' as const, sentAt, sentBatchId, updatedAt: sentAt }
            : c,
        );

      saveSessionDiffComments(sessionId, markSent(loadSessionDiffComments(sessionId)));
      return true;
    },
    [onSendFeedback, files, worktreeBranch, resolvedMap, sessionId],
  );

  const handleSendBatch = useCallback(
    async () => {
      const targets = allDrafts.map((r) => r.comment);
      if (sendDisabled || targets.length === 0) return;
      setSendingBatch(true);
      try {
        if (await dispatchComments(targets, overallNote)) {
          setOverallNote((current) => current === overallNote ? '' : current);
        }
      } finally {
        setSendingBatch(false);
      }
    },
    [allDrafts, dispatchComments, overallNote, sendDisabled],
  );

  const handleSendSingle = useCallback(
    async (commentId: string) => {
      const target = comments.find((c) => c.id === commentId);
      if (sendDisabled || !target) return;
      setSendingCommentId(commentId);
      try {
        await dispatchComments([target]);
      } finally {
        setSendingCommentId(null);
      }
    },
    [comments, dispatchComments, sendDisabled],
  );

  const handleSendNewCommentNow = useCallback(
    async (anchor: DiffLineAnchor, body: string) => {
      if (sendDisabled) return;
      const now = Date.now();
      const comment: DiffComment = {
        id: makeId('dc'),
        sessionId,
        anchor,
        body,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      };
      // Save draft first so feedback is never lost if send fails
      updateSessionComments((prev) => [...prev, comment]);
      handleCancelComposer();
      setSendingCommentId(comment.id);
      try {
        await dispatchComments([comment]);
      } finally {
        setSendingCommentId(null);
      }
    },
    [updateSessionComments, dispatchComments, sendDisabled, sessionId, handleCancelComposer],
  );

  const handleAttachToChat = useCallback(() => {
    if (!onAttachToPrompt || allDrafts.length === 0) return;
    const targets = allDrafts.map((r) => r.comment);
    const { message } = formatDiffFeedbackMessage(targets, files, {
      summary: overallNote,
      worktreeBranch,
      resolvedMap,
    });
    onAttachToPrompt(message);
  }, [onAttachToPrompt, allDrafts, files, overallNote, worktreeBranch, resolvedMap]);

  const totals = useMemo(
    () => ({
      additions: files.reduce((s, f) => s + f.additions, 0),
      removals: files.reduce((s, f) => s + f.removals, 0),
    }),
    [files],
  );

  const allCollapsed = visibleFiles.length > 0 && visibleFiles.every((f) => collapsed[f.filePath]);

  const toggleAll = () => {
    if (allCollapsed) {
      setCollapsed({});
    } else {
      const next: Record<string, boolean> = {};
      for (const f of visibleFiles) next[f.filePath] = true;
      setCollapsed(next);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      {/* Top Diff Summary Bar */}
      <div
        className="px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0 font-mono text-xs"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        <div className="flex items-center gap-2.5 flex-wrap">
          <FileDiff className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />
          <span className="font-semibold" style={{ color: t.textPrimary }}>
            Working Tree Diff
          </span>
          {files.length > 0 && (
            <span className="text-[11px] flex items-center gap-2" style={{ color: t.textSecondary }}>
              <span>
                {files.length} file{files.length === 1 ? '' : 's'}
              </span>
              <span style={{ color: t.green }}>+{totals.additions}</span>
              <span style={{ color: t.red }}>-{totals.removals}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Commented Only Filter */}
          {commentedFileCount > 0 && (
            <button
              type="button"
              onClick={() => setCommentedOnly((v) => !v)}
              className="px-2 py-1 rounded-md text-[11px] flex items-center gap-1 niu-hover-surface"
              style={{
                backgroundColor: commentedOnly ? `${t.blue}22` : 'transparent',
                color: commentedOnly ? t.blue : t.textSecondary,
                border: `1px solid ${commentedOnly ? `${t.blue}66` : t.borderSubtle}`,
              }}
              title="Show only files with comments"
            >
              <Filter className="w-3 h-3" />
              <span>Commented only ({commentedFileCount})</span>
            </button>
          )}

          {/* Prev / Next Comment Jump */}
          {navigableComments.length > 0 && (
            <div
              className="inline-flex items-center rounded-md overflow-hidden"
              style={{ border: `1px solid ${t.borderSubtle}` }}
            >
              <button
                type="button"
                onClick={() => handleStepComment(-1)}
                className="px-1.5 py-1 niu-hover-surface"
                style={{ color: t.textSecondary }}
                title="Previous comment"
                aria-label="Previous comment"
              >
                <ArrowUp className="w-3 h-3" />
              </button>
              <span
                className="px-1.5 text-[10px] select-none"
                style={{
                  color: t.textMuted,
                  borderLeft: `1px solid ${t.borderSubtle}`,
                  borderRight: `1px solid ${t.borderSubtle}`,
                }}
              >
                {navIndex >= 0 ? `${navIndex + 1}/${navigableComments.length}` : navigableComments.length}
              </span>
              <button
                type="button"
                onClick={() => handleStepComment(1)}
                className="px-1.5 py-1 niu-hover-surface"
                style={{ color: t.textSecondary }}
                title="Next comment"
                aria-label="Next comment"
              >
                <ArrowDown className="w-3 h-3" />
              </button>
            </div>
          )}

          {visibleFiles.length > 1 && (
            <button
              type="button"
              onClick={toggleAll}
              className="px-2 py-1 rounded-md text-[11px] niu-hover-surface"
              style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
            >
              {allCollapsed ? 'Expand All' : 'Collapse All'}
            </button>
          )}

          {/* Subtle Stale Hint Pill */}
          {diffStaleHint && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void onRefresh()}
              className="px-2.5 py-1 rounded-md flex items-center gap-1.5 text-[11px] font-sans font-medium niu-hover-surface disabled:opacity-50"
              style={{
                backgroundColor: `${t.blue}1e`,
                border: `1px solid ${t.blue}66`,
                color: t.blue,
              }}
              title="Lead finished a run — click to refresh the diff"
            >
              <Sparkles className="w-3 h-3" />
              <span>Lead finished — Refresh Diff</span>
            </button>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="px-2.5 py-1 rounded-md flex items-center gap-1.5 text-[11px] niu-hover-surface disabled:opacity-50"
            style={{
              backgroundColor: t.bgElevated,
              border: `1px solid ${diffStaleHint ? t.blue : t.border}`,
              color: diffStaleHint ? t.blue : t.cyan,
            }}
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh Diff'}
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 font-mono text-xs">
        {error && (
          <div
            role="alert"
            className="rounded-xl p-3 flex items-start gap-2"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {/* Unanchored Drafts (file no longer in diff) */}
        {unanchoredDrafts.length > 0 && (
          <div
            className="rounded-xl overflow-hidden font-sans"
            style={{
              backgroundColor: `${t.yellow}12`,
              border: `1px solid ${t.yellow}55`,
            }}
          >
            <div
              className="px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold"
              style={{
                color: t.yellow,
                borderBottom: `1px solid ${t.yellow}33`,
              }}
            >
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Unanchored Drafts ({unanchoredDrafts.length})
              </span>
              <span className="text-[11px] font-normal" style={{ color: t.textSecondary }}>
                Original file is no longer in the working tree diff
              </span>
            </div>
            <div className="py-1">
              <DiffCommentThread
                comments={unanchoredDrafts}
                editingCommentId={editingCommentId}
                sendingCommentId={sendingCommentId}
                sendDisabled={sendDisabled}
                sendDisabledReason={sendDisabledReason}
                showFilePath
                showSnippet
                sticky={false}
                onStartEdit={handleStartEdit}
                onSaveEdit={handleSaveEdit}
                onCancelEdit={handleCancelEdit}
                onDelete={handleDeleteComment}
                onSendSingle={onSendFeedback ? handleSendSingle : undefined}
                t={t}
              />
            </div>
          </div>
        )}

        {/* Diff File List or Empty State */}
        {files.length === 0 && loading ? (
          <p style={{ color: t.textSecondary }}>Loading diff…</p>
        ) : files.length === 0 && !error ? (
          !isClean ? (
            <div
              className="rounded-xl overflow-hidden"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              {diffText.split('\n').map((line, i) => (
                <div
                  key={i}
                  className="px-3 py-0.5 whitespace-pre-wrap break-all"
                  style={
                    line.startsWith('+') && !line.startsWith('+++')
                      ? { backgroundColor: t.diffAddBg, color: t.green }
                      : line.startsWith('-') && !line.startsWith('---')
                      ? { backgroundColor: t.diffDelBg, color: t.red }
                      : { color: line.startsWith('diff ') || line.startsWith('@@') ? t.blue : t.textSecondary }
                  }
                >
                  {line}
                </div>
              ))}
            </div>
          ) : (
            <div
              className="rounded-xl p-3 space-y-1.5"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div className="flex items-start gap-2.5">
                <span
                  className="shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide"
                  style={{ backgroundColor: `${t.cyan}22`, color: t.cyan }}
                >
                  INFO
                </span>
                <span className="font-semibold text-[12px] leading-5" style={{ color: t.textPrimary }}>
                  {hasWorktree
                    ? 'Working tree is clean. No outstanding changes from working tree.'
                    : 'No outstanding changes on the current branch.'}
                </span>
              </div>
              <div className="text-[11px] pl-[3.25rem]" style={{ color: t.textSecondary }}>
                Both staged and unstaged files are checked.
              </div>
            </div>
          )
        ) : (
          visibleFiles.map((file) => (
            <DiffFileSection
              key={file.filePath}
              file={file}
              isCollapsed={Boolean(collapsed[file.filePath])}
              bucket={bucketsByFile.get(file.filePath)}
              activeComposer={
                activeComposer && activeComposer.filePath === file.filePath ? activeComposer : null
              }
              dragSelection={
                dragSelection && dragSelection.filePath === file.filePath ? dragSelection : null
              }
              flashHighlight={
                flashHighlight && flashHighlight.filePath === file.filePath ? flashHighlight : null
              }
              mobileTappedIdx={
                mobileTapped && mobileTapped.filePath === file.filePath ? mobileTapped.lineIdx : null
              }
              mobileRangeStartIdx={
                mobileRangeStart && mobileRangeStart.filePath === file.filePath
                  ? mobileRangeStart.lineIdx
                  : null
              }
              editingCommentId={editingCommentId}
              sendingCommentId={sendingCommentId}
              sendDisabled={sendDisabled}
              sendDisabledReason={sendDisabledReason}
              isMobile={isMobile}
              t={t}
              registerSection={registerSection}
              onToggleCollapse={handleToggleCollapse}
              onOpenFileComment={handleOpenFileComment}
              onGutterMouseDown={handleGutterMouseDown}
              onLineNumberClick={handleLineNumberClick}
              onRowMouseEnter={handleRowMouseEnter}
              onMobileTapLine={handleMobileTapLine}
              onMobileCommentTapped={handleMobileCommentTapped}
              onMobileStartRange={handleMobileStartRange}
              onMobileCancelTap={handleMobileCancelTap}
              onSaveNewComment={handleSaveNewComment}
              onSendNewCommentNow={onSendFeedback ? handleSendNewCommentNow : undefined}
              onCancelComposer={handleCancelComposer}
              onStartEdit={handleStartEdit}
              onSaveEdit={handleSaveEdit}
              onCancelEdit={handleCancelEdit}
              onDeleteComment={handleDeleteComment}
              onSendSingleComment={onSendFeedback ? handleSendSingle : undefined}
              onHighlightRange={triggerFlash}
            />
          ))
        )}

        {/* Resolved Sent Comments (file no longer in diff) */}
        {resolvedMissingSent.length > 0 && (
          <div
            className="rounded-xl overflow-hidden font-sans"
            style={{
              backgroundColor: t.bgChrome,
              border: `1px solid ${t.borderSubtle}`,
            }}
          >
            <button
              type="button"
              onClick={() => setResolvedOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs"
              style={{ color: t.textSecondary }}
            >
              <span className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: t.green }} />
                Resolved from diff ({resolvedMissingSent.length})
              </span>
              {resolvedOpen ? (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              )}
            </button>
            {resolvedOpen && (
              <div className="pb-1">
                <DiffCommentThread
                  comments={resolvedMissingSent}
                  editingCommentId={editingCommentId}
                  sendingCommentId={sendingCommentId}
                  sendDisabled={sendDisabled}
                  sendDisabledReason={sendDisabledReason}
                  showFilePath
                  sticky={false}
                  onStartEdit={handleStartEdit}
                  onSaveEdit={handleSaveEdit}
                  onCancelEdit={handleCancelEdit}
                  onDelete={handleDeleteComment}
                  onSendSingle={onSendFeedback ? handleSendSingle : undefined}
                  t={t}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sticky Bottom Review Bar */}
      <DiffReviewBar
        drafts={allDrafts}
        sentCount={sentCount}
        overallNote={overallNote}
        onOverallNoteChange={setOverallNote}
        leadAgent={leadAgent}
        leadBusy={leadBusy}
        leadLoadState={leadLoadState}
        sending={sendingFeedback}
        isMobile={isMobile}
        onSendBatch={onSendFeedback ? handleSendBatch : undefined}
        onAttachToChat={onAttachToPrompt ? handleAttachToChat : undefined}
        onClearSent={handleClearSent}
        onJumpToComment={jumpToResolvedComment}
        onDeleteDraft={handleDeleteComment}
        onJumpToLead={onJumpToLead}
        t={t}
      />
    </div>
  );
}
