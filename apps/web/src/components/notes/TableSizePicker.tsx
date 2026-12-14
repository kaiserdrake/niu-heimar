import React, { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ThemeTokens } from '../../theme';

const MAX_COLS = 6;
const MAX_ROWS = 6;

export interface TableSizePickerProps {
  t: ThemeTokens;
  onSelect: (cols: number, bodyRows: number) => void;
  onClose: (reason: 'outside' | 'escape') => void;
}

/** 6×6 hover/keyboard grid picker for inserting a blank GFM table with a header row. */
export function TableSizePicker({ t, onSelect, onClose }: TableSizePickerProps) {
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target && (rootRef.current?.contains(target) || target.closest('[data-table-picker-trigger]'))) return;
      onClose('outside');
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [onClose]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    let handled = true;
    if (e.key === 'ArrowRight') setCols((c) => Math.min(MAX_COLS, c + 1));
    else if (e.key === 'ArrowLeft') setCols((c) => Math.max(1, c - 1));
    else if (e.key === 'ArrowDown') setRows((r) => Math.min(MAX_ROWS, r + 1));
    else if (e.key === 'ArrowUp') setRows((r) => Math.max(1, r - 1));
    else if (e.key === 'Enter' || e.key === ' ') onSelect(cols, rows);
    else if (e.key === 'Escape') onClose('escape');
    else handled = false;

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Insert table size"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.stopPropagation()}
      className="absolute left-0 top-full mt-1 z-20 rounded-md p-2 shadow-xl outline-none select-none font-mono"
      style={{
        backgroundColor: t.bgElevated,
        border: `1px solid ${t.border}`,
        color: t.textPrimary,
      }}
    >
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${MAX_COLS}, 16px)` }}
        role="grid"
        aria-label="Table dimensions"
      >
        {Array.from({ length: MAX_ROWS }, (_, rIdx) => {
          const r = rIdx + 1;
          return Array.from({ length: MAX_COLS }, (__, cIdx) => {
            const c = cIdx + 1;
            const active = c <= cols && r <= rows;
            return (
              <button
                key={`${r}-${c}`}
                type="button"
                tabIndex={-1}
                aria-label={`${c} columns by ${r} rows`}
                onMouseEnter={() => {
                  setCols(c);
                  setRows(r);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(c, r)}
                className="w-4 h-4 rounded-[2px] transition-colors"
                style={{
                  backgroundColor: active ? `${t.blue}45` : t.bgChrome,
                  border: `1px solid ${active ? t.blue : t.border}`,
                }}
              />
            );
          });
        })}
      </div>
      <div className="mt-1.5 text-center text-[10px]" style={{ color: t.textSecondary }}>
        {cols} × {rows} <span style={{ color: t.textMuted }}>(+ header)</span>
      </div>
    </div>
  );
}
