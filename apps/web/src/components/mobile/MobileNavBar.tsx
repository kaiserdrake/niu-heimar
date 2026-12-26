import React from 'react';
import { BarChart3, Code2, FlaskConical, NotebookText, type LucideIcon } from 'lucide-react';
import type { ThemeTokens } from '../../theme';

export type MobileNavId = 'workspace' | 'notes' | 'research' | 'usage';

export interface MobileNavBarProps {
  activeNav: MobileNavId;
  onSelect: (nav: MobileNavId) => void;
  workspaceAttentionDot?: string | null;
  hidden?: boolean;
  t: ThemeTokens;
}

const NAV_ITEMS: Array<{
  id: MobileNavId;
  label: string;
  Icon: LucideIcon;
}> = [
  { id: 'workspace', label: 'Workspace', Icon: Code2 },
  { id: 'notes', label: 'Notes', Icon: NotebookText },
  { id: 'research', label: 'Research', Icon: FlaskConical },
  { id: 'usage', label: 'Usage', Icon: BarChart3 },
];

export function MobileNavBar({
  activeNav,
  onSelect,
  workspaceAttentionDot,
  hidden = false,
  t,
}: MobileNavBarProps) {
  if (hidden) return null;

  return (
    <nav
      aria-label="Primary navigation"
      className="niu-safe-bottom shrink-0 border-t select-none"
      style={{
        backgroundColor: t.bgChrome,
        borderColor: t.border,
      }}
    >
      <div className="h-14 px-2 flex items-stretch justify-around gap-1">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const active = activeNav === id;
          const showDot = id === 'workspace' && Boolean(workspaceAttentionDot);

          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? 'page' : undefined}
              className="flex-1 min-w-0 min-h-[44px] my-1 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors active:opacity-80"
              style={{
                color: active ? t.blue : t.textSecondary,
                backgroundColor: active ? t.bgElevated : 'transparent',
              }}
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon size={19} strokeWidth={active ? 2.1 : 1.75} />
                {showDot && workspaceAttentionDot && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-1.5 w-2 h-2 rounded-full ring-2"
                    style={{
                      backgroundColor: workspaceAttentionDot,
                      ['--tw-ring-color' as string]: active ? t.bgElevated : t.bgChrome,
                    }}
                  />
                )}
              </span>
              <span className="text-[11px] font-medium leading-none truncate max-w-full">
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
