import React, { type MouseEvent as ReactMouseEvent } from 'react';
import { Bold, Code, Image, Italic, Link, ListChecks, Table } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import { TableSizePicker, type TableSizePickerProps } from './TableSizePicker';

export interface EditorToolbarProps {
  t: ThemeTokens;
  tablePickerOpen: boolean;
  onToggleTablePicker: () => void;
  onCloseTablePicker: TableSizePickerProps['onClose'];
  onBold: () => void;
  onItalic: () => void;
  onCode: () => void;
  onLink: () => void;
  onInsertTable: (cols: number, bodyRows: number) => void;
  onTaskList: () => void;
  onImage: () => void;
  autosave: boolean;
  blocked: string | null;
  onAutosave: (enabled: boolean) => void;
}

/** Single 24 px formatting row below the floating editor title bar. */
export function EditorToolbar({
  t,
  tablePickerOpen,
  onToggleTablePicker,
  onCloseTablePicker,
  onBold,
  onItalic,
  onCode,
  onLink,
  onInsertTable,
  onTaskList,
  onImage,
  autosave, blocked, onAutosave,
}: EditorToolbarProps) {
  const btnClass = 'p-1 rounded niu-hover-surface shrink-0 inline-flex items-center justify-center';
  const keepEditorFocus = (e: ReactMouseEvent) => e.preventDefault();
  const divider = <span className="h-3.5 w-px mx-1 shrink-0" style={{ backgroundColor: t.border }} aria-hidden />;

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex items-center gap-0.5 px-2 h-6 shrink-0 select-none"
      style={{
        backgroundColor: t.bgChrome,
        borderBottom: `1px solid ${t.borderSubtle}`,
        color: t.textSecondary,
      }}
    >
      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Bold"
        title="Bold (Alt+Shift+B)"
        onMouseDown={keepEditorFocus}
        onClick={onBold}
      >
        <Bold className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Italic"
        title="Italic (Alt+Shift+I)"
        onMouseDown={keepEditorFocus}
        onClick={onItalic}
      >
        <Italic className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Code"
        title="Code (Alt+Shift+C)"
        onMouseDown={keepEditorFocus}
        onClick={onCode}
      >
        <Code className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Link"
        title="Link (Alt+Shift+K)"
        onMouseDown={keepEditorFocus}
        onClick={onLink}
      >
        <Link className="w-3.5 h-3.5" />
      </button>

      {divider}

      <div className="relative inline-flex items-center">
        <button
          type="button"
          data-table-picker-trigger=""
          className={btnClass}
          style={{ color: tablePickerOpen ? t.blue : t.textSecondary }}
          aria-label="Insert table"
          aria-haspopup="dialog"
          aria-expanded={tablePickerOpen}
          title="Table (Alt+Shift+T)"
          onMouseDown={keepEditorFocus}
          onClick={onToggleTablePicker}
        >
          <Table className="w-3.5 h-3.5" />
        </button>
        {tablePickerOpen && (
          <TableSizePicker t={t} onSelect={onInsertTable} onClose={onCloseTablePicker} />
        )}
      </div>

      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Insert image"
        title="Image (Alt+Shift+G)"
        onMouseDown={keepEditorFocus}
        onClick={onImage}
      >
        <Image className="w-3.5 h-3.5" />
      </button>

      {divider}

      <button
        type="button"
        className={btnClass}
        style={{ color: t.textSecondary }}
        aria-label="Task list"
        title="Task list (Alt+Shift+X)"
        onMouseDown={keepEditorFocus}
        onClick={onTaskList}
      >
        <ListChecks className="w-3.5 h-3.5" />
      </button>
      <label className="ml-auto flex items-center gap-1 text-[11px] min-w-0" title={blocked ?? 'Save after a second of inactivity'}>
        <input type="checkbox" checked={autosave && !blocked} disabled={!!blocked}
          onChange={(e) => onAutosave(e.target.checked)} />
        Autosave
        {blocked && <span className="truncate">({blocked})</span>}
      </label>
    </div>
  );
}
