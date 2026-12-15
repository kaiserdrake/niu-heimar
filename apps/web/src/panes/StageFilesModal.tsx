import { useEffect, useState } from 'react';
import { CheckSquare, Loader2, Square, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';

export interface UnstagedFile {
  status: string;
  path: string;
  /** Shown instead of `path`, which identifies the row. */
  label?: string;
  /** Set when the hub refuses to stage this file (e.g. `.env`). */
  blocked?: string;
}

/**
 * Lets the user pick which files to stage or unstage. Staging starts with every allowed file
 * selected; unstaging starts with none.
 */
export function StageFilesModal({
  mode,
  files,
  busy,
  onConfirm,
  onClose,
  t,
}: {
  mode: 'stage' | 'unstage';
  files: UnstagedFile[];
  busy: boolean;
  onConfirm: (paths: string[]) => void;
  onClose: () => void;
  t: ThemeTokens;
}) {
  // Tracking clicks, not the selection, keeps the choice intact when the file list reloads.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const isPicked = (f: UnstagedFile) => !f.blocked && toggled.has(f.path) !== (mode === 'stage');
  const selected = files.filter(isPicked).map((f) => f.path);
  const verb = mode === 'stage' ? 'Stage' : 'Unstage';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const toggle = (path: string) =>
    setToggled((prev) => {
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
            {verb} files
          </h3>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close" style={{ color: t.textMuted }}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-[11px]" style={{ color: t.textSecondary }}>
          {mode === 'stage'
            ? 'Click a file to exclude it. This stages directly, without the /git-stage security audit.'
            : 'Click the files to unstage. Your changes to them are kept.'}
        </div>

        <ul
          className="flex-1 min-h-0 overflow-y-auto rounded-lg py-1"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
        >
          {files.map((f) => {
            const on = isPicked(f);
            return (
              <li key={f.path}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={busy || Boolean(f.blocked)}
                  onClick={() => toggle(f.path)}
                  title={f.blocked || f.label || f.path}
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
                    {f.label ?? f.path}
                    {f.blocked && <span style={{ color: t.red }}> · {mode === 'stage' ? 'blocked' : f.blocked}</span>}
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
            onClick={() => onConfirm(selected)}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {verb} {selected.length} file{selected.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}
