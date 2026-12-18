import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';

export interface MobileDrawerProps {
  open: boolean;
  title: string;
  onClose: () => void;
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
  t: ThemeTokens;
}

export function MobileDrawer({
  open,
  title,
  onClose,
  headerExtra,
  children,
  t,
}: MobileDrawerProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Dark scrim backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Left slide-over drawer panel */}
      <aside
        className="relative z-10 w-[85vw] max-w-[320px] h-full flex flex-col border-r shadow-2xl"
        style={{
          backgroundColor: t.bgChrome,
          borderColor: t.border,
          color: t.textPrimary,
        }}
      >
        <div
          className="niu-safe-top shrink-0 border-b"
          style={{ borderColor: t.border }}
        >
          <div className="h-12 px-3 flex items-center justify-between gap-2">
            <h2
              className="min-w-0 flex-1 truncate text-[13px] font-semibold"
              style={{ color: t.textPrimary }}
            >
              {title}
            </h2>
            {headerExtra && (
              <div className="shrink-0 flex items-center gap-1">{headerExtra}</div>
            )}
            <button
              autoFocus
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="w-10 h-10 -mr-1.5 shrink-0 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80 transition-opacity"
              style={{ color: t.textSecondary }}
            >
              <X size={19} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain niu-safe-bottom">
          {children}
        </div>
      </aside>
    </div>
  );
}
