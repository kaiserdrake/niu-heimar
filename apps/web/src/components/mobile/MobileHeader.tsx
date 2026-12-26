import React from 'react';
import { Menu } from 'lucide-react';
import type { ThemeTokens } from '../../theme';

export interface MobileHeaderProps {
  title: string;
  subtitle?: string | null;
  statusDotColor?: string | null;
  statusPulse?: boolean;
  onMenuClick?: () => void;
  menuAriaLabel?: string;
  /** Replaces the menu icon, e.g. with a back arrow. */
  menuIcon?: React.ReactNode;
  menuAttentionDot?: string | null;
  onTitleClick?: () => void;
  rightActions?: React.ReactNode;
  t: ThemeTokens;
}

export function MobileHeader({
  title,
  subtitle,
  statusDotColor,
  statusPulse = false,
  onMenuClick,
  menuAriaLabel = 'Open menu',
  menuIcon,
  menuAttentionDot,
  onTitleClick,
  rightActions,
  t,
}: MobileHeaderProps) {
  const titleContent = (
    <div className="min-w-0 flex flex-col justify-center text-left">
      <div className="flex items-center gap-1.5 min-w-0">
        {statusDotColor && (
          <span
            aria-hidden="true"
            className={`inline-block w-2 h-2 rounded-full shrink-0 ${statusPulse ? 'animate-pulse' : ''}`}
            style={{ backgroundColor: statusDotColor }}
          />
        )}
        <span
          className="truncate text-[13px] font-semibold leading-tight"
          style={{ color: t.textPrimary }}
        >
          {title}
        </span>
      </div>
      {subtitle && (
        <span
          className="truncate text-[11px] leading-tight mt-0.5"
          style={{ color: t.textSecondary }}
        >
          {subtitle}
        </span>
      )}
    </div>
  );

  // iOS 26+ blurs the top of a Home Screen app unless an opaque, full-width fixed bar sits there.
  // The spacer keeps the header's place in the layout.
  return (
    <>
    <div aria-hidden="true" className="niu-safe-top shrink-0 border-b border-transparent">
      <div className="h-12" />
    </div>
    <header
      className="niu-safe-top fixed top-0 inset-x-0 z-20 border-b select-none"
      style={{
        backgroundColor: t.bgChrome,
        borderColor: t.border,
      }}
    >
      <div className="h-12 px-2 flex items-center gap-1.5">
        {onMenuClick && (
          <button
            type="button"
            onClick={onMenuClick}
            aria-label={menuAriaLabel}
            className="relative w-10 h-10 shrink-0 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80 transition-opacity"
            style={{ color: t.textPrimary }}
          >
            {menuIcon ?? <Menu size={20} strokeWidth={1.8} />}
            {menuAttentionDot && (
              <span
                aria-hidden="true"
                className="absolute top-2 right-2 w-2 h-2 rounded-full ring-2"
                style={{
                  backgroundColor: menuAttentionDot,
                  ['--tw-ring-color' as string]: t.bgChrome,
                }}
              />
            )}
          </button>
        )}

        {onTitleClick ? (
          <button
            type="button"
            onClick={onTitleClick}
            className="min-w-0 flex-1 h-10 px-1.5 rounded-md flex items-center niu-hover-surface active:opacity-80 transition-opacity"
          >
            {titleContent}
          </button>
        ) : (
          <div className="min-w-0 flex-1 px-1.5 flex items-center">{titleContent}</div>
        )}

        {rightActions && (
          <div className="shrink-0 flex items-center gap-1">{rightActions}</div>
        )}
      </div>
    </header>
    </>
  );
}
