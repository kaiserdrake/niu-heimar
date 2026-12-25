import { useEffect, useRef } from 'react';
import type { ThemeTokens } from '../theme';
import { Modal } from './Modal';

export interface PaletteFrameProps {
  ariaLabel: string;
  listId: string;
  listAriaLabel: string;
  inputAriaLabel: string;
  placeholder: string;
  leading: React.ReactNode;
  trailing?: React.ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  itemCount: number;
  selectedIdx: number;
  onSelectedIdxChange: (idx: number) => void;
  activeDescendantId?: string;
  onConfirm: (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => void;
  onExtraKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onClose: () => void;
  wide?: boolean;
  belowList?: React.ReactNode;
  footerLeft: React.ReactNode;
  footerRight?: React.ReactNode;
  t: ThemeTokens;
  children: React.ReactNode;
}

export function PaletteFrame({
  ariaLabel,
  listId,
  listAriaLabel,
  inputAriaLabel,
  placeholder,
  leading,
  trailing,
  query,
  onQueryChange,
  itemCount,
  selectedIdx,
  onSelectedIdxChange,
  activeDescendantId,
  onConfirm,
  onExtraKeyDown,
  onClose,
  wide = false,
  belowList,
  footerLeft,
  footerRight,
  t,
  children,
}: PaletteFrameProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [listId]);

  useEffect(() => {
    if (!activeDescendantId) return;
    document.getElementById(activeDescendantId)?.scrollIntoView({ block: 'nearest' });
  }, [activeDescendantId]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const isCtrlOnly = e.ctrlKey && !e.altKey && !e.metaKey;
    const lowerKey = e.key.toLowerCase();

    if (e.key === 'ArrowDown' || (isCtrlOnly && (lowerKey === 'j' || lowerKey === 'n'))) {
      e.preventDefault();
      if (itemCount > 0) onSelectedIdxChange((selectedIdx + 1) % itemCount);
      return;
    }
    if (e.key === 'ArrowUp' || (isCtrlOnly && (lowerKey === 'k' || lowerKey === 'p'))) {
      e.preventDefault();
      if (itemCount > 0) onSelectedIdxChange((selectedIdx - 1 + itemCount) % itemCount);
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      onSelectedIdxChange(0);
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      if (itemCount > 0) onSelectedIdxChange(itemCount - 1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (itemCount > 0) onConfirm(selectedIdx, e);
      return;
    }
    onExtraKeyDown?.(e);
  };

  return (
    <Modal onClose={onClose} ariaLabel={ariaLabel} align="lower">
      <div
        className={`w-full ${wide ? 'max-w-3xl' : 'max-w-2xl'} flex flex-col max-h-[calc(100vh_/_var(--niu-view-scale,1)_-_5rem)] sm:max-h-[max(14rem,calc(50vh_/_var(--niu-view-scale,1)_-_9rem))] rounded-xl overflow-hidden shadow-2xl`}
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="p-3 flex items-center gap-2.5" style={{ borderBottom: `1px solid ${t.border}` }}>
          {leading}
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeDescendantId}
            aria-label={inputAriaLabel}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="flex-1 bg-transparent outline-none font-mono text-base niu-composer-textarea"
            style={{ color: t.textPrimary }}
          />
          {trailing}
          <kbd
            className="hidden sm:inline-block px-1.5 py-0.5 rounded text-xs font-mono shrink-0"
            style={{ backgroundColor: t.bgElevated, color: t.textMuted, border: `1px solid ${t.borderSubtle}` }}
          >
            ESC
          </kbd>
        </div>

        <div
          id={listId}
          role="listbox"
          aria-label={listAriaLabel}
          className="flex-auto min-h-0 max-h-[28rem] overflow-y-auto p-1.5 space-y-0.5"
        >
          {children}
        </div>

        {belowList}

        <div
          className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-mono"
          style={{ borderTop: `1px solid ${t.borderSubtle}`, color: t.textMuted, backgroundColor: t.bgMain }}
        >
          <span className="truncate">{footerLeft}</span>
          {footerRight && <span className="shrink-0">{footerRight}</span>}
        </div>
      </div>
    </Modal>
  );
}
