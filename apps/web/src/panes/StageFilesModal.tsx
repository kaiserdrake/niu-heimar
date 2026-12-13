import { useEffect, useState } from 'react';
import { CheckSquare, Loader2, Square, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';

export interface UnstagedFile {
  status: string;
  path: string;
  /** Set when the hub refuses to stage this file (e.g. `.env`). */
  blocked?: string;
}

/** Lets the user pick which unstaged files to stage. Everything allowed starts selected. */
export function StageFilesModal({
  files,
  busy,
  onStage,
  onClose,
  t,
}: {
  files: UnstagedFile[];
  busy: boolean;
  onStage: (paths: string[]) => void;
  onClose: () => void;
  t: ThemeTokens;
}) {
  // Tracking exclusions keeps the choice intact when the file list reloads.
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const selected = files.filter((f) => !f.blocked && !excluded.has(f.path)).map((f) => f.path);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const toggle = (path: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="stage-title"
        className="w-full max-w-xl max-h-[80vh] flex flex-col rounded-xl p-5 gap-3 shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h3 id="stage-title" className="text-sm font-semibold">
            Stage files
          </h3>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close" style={{ color: t.textMuted }}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-[11px]" style={{ color: t.textSecondary }}>
          Click a file to exclude it. This stages directly, without the /git-stage security audit.
        </div>

        <ul
          className="flex-1 min-h-0 overflow-y-auto rounded-lg py-1"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
        >
          {files.map((f) => {
            const on = !f.blocked && !excluded.has(f.path);
            return (
              <li key={f.path}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={busy || Boolean(f.blocked)}
                  onClick={() => toggle(f.path)}
                  title={f.blocked || f.path}
                  className="w-full flex items-center gap-2 px-2.5 py-1 text-left text-[11.5px] niu-hover-surface disabled:opacity-50"
                >
                  {on ? (
                    <CheckSquare className="w-3.5 h-3.5 shrink-0" style={{ color: t.green }} />
                  ) : (
                    <Square className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  )}
                  <span className="w-5 shrink-0" style={{ color: t.yellow }}>
                    {f.status}
                  </span>
                  <span className="break-all" style={{ color: on ? t.textPrimary : t.textMuted }}>
                    {f.path}
                    {f.blocked && <span style={{ color: t.red }}> · blocked</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs"
            style={{ border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || selected.length === 0}
            onClick={() => onStage(selected)}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Stage {selected.length} file{selected.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}
