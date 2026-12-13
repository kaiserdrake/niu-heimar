import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FileMinus2,
  FilePenLine,
  FilePlus2,
  RefreshCw,
} from 'lucide-react';
import { parseUnifiedDiffFiles } from '../HerdrChat';
import type { ThemeTokens } from '../theme';

export interface DiffViewProps {
  diffText: string;
  onRefresh: () => void | Promise<void>;
  loading?: boolean;
  error?: string | null;
  hasWorktree?: boolean;
  /** A file to reveal, relative to the session root. */
  revealPath?: string | null;
  /** Called once the request has been handled, found or not. */
  onRevealed?: () => void;
  t: ThemeTokens;
}

export function DiffView({
  diffText,
  onRefresh,
  loading = false,
  error = null,
  hasWorktree = false,
  revealPath = null,
  onRevealed,
  t,
}: DiffViewProps) {
  const files = useMemo(() => parseUnifiedDiffFiles(diffText), [diffText]);
  const isClean = !diffText.trim() || diffText.trim() === '(working tree clean)';
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const sections = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!revealPath || loading) return;
    // Diff paths are relative to the repo root, which may sit above the session root.
    const target =
      files.find((f) => f.filePath === revealPath) ?? files.find((f) => f.filePath.endsWith(`/${revealPath}`));
    if (target) {
      setCollapsed((prev) => ({ ...prev, [target.filePath]: false }));
      sections.current.get(target.filePath)?.scrollIntoView({ block: 'start' });
    }
    onRevealed?.();
  }, [revealPath, loading, files, onRevealed]);

  const totals = useMemo(
    () => ({
      additions: files.reduce((s, f) => s + f.additions, 0),
      removals: files.reduce((s, f) => s + f.removals, 0),
    }),
    [files]
  );

  const allCollapsed = files.length > 0 && files.every((f) => collapsed[f.filePath]);

  const toggleAll = () => {
    if (allCollapsed) {
      setCollapsed({});
    } else {
      const next: Record<string, boolean> = {};
      for (const f of files) next[f.filePath] = true;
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

        <div className="flex items-center gap-2">
          {files.length > 1 && (
            <button
              type="button"
              onClick={toggleAll}
              className="px-2 py-1 rounded-md text-[11px] niu-hover-surface"
              style={{ color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
            >
              {allCollapsed ? 'Expand All' : 'Collapse All'}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="px-2.5 py-1 rounded-md flex items-center gap-1.5 text-[11px] niu-hover-surface disabled:opacity-50"
            style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.cyan }}
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh Diff'}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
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

        {files.length === 0 ? (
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
          files.map((file) => {
            const isCollapsed = Boolean(collapsed[file.filePath]);
            const fileKind =
              file.additions > 0 && file.removals === 0
                ? 'added'
                : file.removals > 0 && file.additions === 0
                ? 'deleted'
                : 'modified';
            const StatusIcon =
              fileKind === 'added' ? FilePlus2 : fileKind === 'deleted' ? FileMinus2 : FilePenLine;
            const statusAccent =
              fileKind === 'added' ? t.green : fileKind === 'deleted' ? t.red : t.blue;

            return (
              <section
                key={file.filePath}
                ref={(el) => {
                  if (el) sections.current.set(file.filePath, el);
                  else sections.current.delete(file.filePath);
                }}
                className="rounded-xl overflow-hidden"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <button
                  type="button"
                  onClick={() => setCollapsed((prev) => ({ ...prev, [file.filePath]: !prev[file.filePath] }))}
                  aria-expanded={!isCollapsed}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left niu-hover-surface"
                  style={{
                    borderBottom: isCollapsed ? 'none' : `1px solid ${t.borderSubtle}`,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                    )}
                    <StatusIcon className="w-3.5 h-3.5 shrink-0" style={{ color: statusAccent }} />
                    <span className="font-semibold truncate" style={{ color: t.textPrimary }} title={file.filePath}>
                      {file.filePath}
                    </span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded uppercase shrink-0"
                      style={{ backgroundColor: `${statusAccent}1c`, color: statusAccent }}
                    >
                      {fileKind}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-[11px]">
                    {file.additions > 0 && <span style={{ color: t.green }}>+{file.additions}</span>}
                    {file.removals > 0 && <span style={{ color: t.red }}>-{file.removals}</span>}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="overflow-x-auto py-1" style={{ backgroundColor: t.bgMain }}>
                    {file.lines.map((line, i) => {
                      const isAdd = line.kind === 'add';
                      const isDel = line.kind === 'del';
                      const isHunk = line.kind === 'hunk';
                      const prefix = isAdd ? '+' : isDel ? '-' : isHunk ? '' : ' ';
                      return (
                        <div
                          key={i}
                          className="flex items-stretch font-mono text-[11.5px] leading-5"
                          style={
                            isAdd
                              ? { backgroundColor: t.diffAddBg, color: t.green }
                              : isDel
                              ? { backgroundColor: t.diffDelBg, color: t.red }
                              : isHunk
                              ? { backgroundColor: `${t.blue}14`, color: t.blue }
                              : { color: t.textSecondary }
                          }
                        >
                          <span
                            className="w-10 px-1.5 text-right select-none shrink-0 text-[10px]"
                            style={{ color: t.textMuted, borderRight: `1px solid ${t.borderSubtle}` }}
                          >
                            {isHunk ? '' : (line.oldLine ?? '')}
                          </span>
                          <span
                            className="w-10 px-1.5 text-right select-none shrink-0 text-[10px]"
                            style={{ color: t.textMuted, borderRight: `1px solid ${t.borderSubtle}` }}
                          >
                            {isHunk ? '' : (line.newLine ?? '')}
                          </span>
                          <span className="px-2.5 whitespace-pre flex-1">
                            {prefix}
                            {line.text}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
