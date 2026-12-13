import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TerminalContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  disabled?: boolean;
  accentColor?: string;
  dot?: boolean;
  onSelect: () => void;
}

export interface TerminalContextMenuGroup {
  id: string;
  items: TerminalContextMenuItem[];
}

export interface TerminalContextMenuProps {
  x: number;
  y: number;
  groups: TerminalContextMenuGroup[];
  onClose: () => void;
  ariaLabel?: string;
  bgElevated?: string;
  border?: string;
  borderSubtle?: string;
  textPrimary?: string;
  textSecondary?: string;
  textMuted?: string;
  accentBlue?: string;
}

function getZoomScale(): number {
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

export function TerminalContextMenu({
  x,
  y,
  groups,
  onClose,
  ariaLabel = 'Terminal context menu',
  bgElevated = 'var(--niu-bg-elevated, #2c313a)',
  border = 'var(--niu-border, #3e4451)',
  borderSubtle = 'var(--niu-border-subtle, #2b303b)',
  textPrimary = 'var(--niu-text-primary, #abb2bf)',
  textSecondary = 'var(--niu-text-secondary, #828997)',
  textMuted = 'var(--niu-text-muted, #5c6370)',
  accentBlue = 'var(--niu-blue, #61afef)',
}: TerminalContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const scale = getZoomScale();
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.max(8, x / scale),
    top: Math.max(8, y / scale),
  }));

  const flatEnabled = groups.flatMap((g) => g.items).filter((item) => !item.disabled);
  const [activeId, setActiveId] = useState<string | null>(() => flatEnabled[0]?.id ?? null);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const s = getZoomScale();
    const rawX = x / s;
    const rawY = y / s;
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s;
    const rect = el.getBoundingClientRect();
    const menuW = rect.width / s;
    const menuH = rect.height / s;
    const left = rawX + menuW > vw - 8 ? Math.max(8, rawX - menuW) : Math.max(8, rawX);
    const top = rawY + menuH > vh - 8 ? Math.max(8, rawY - menuH) : Math.max(8, rawY);
    setPos({ left, top });
  }, [x, y, groups]);

  useEffect(() => {
    const onMouseDown = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        onClose();
      }
    };
    const onBlur = () => onClose();
    const onResize = () => onClose();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }
      if (flatEnabled.length === 0) return;
      const idx = flatEnabled.findIndex((item) => item.id === activeId);
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        ev.stopPropagation();
        const next = flatEnabled[(idx + 1 + flatEnabled.length) % flatEnabled.length];
        setActiveId(next.id);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopPropagation();
        const prev = flatEnabled[(idx - 1 + flatEnabled.length) % flatEnabled.length];
        setActiveId(prev.id);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveId(flatEnabled[0].id);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveId(flatEnabled[flatEnabled.length - 1].id);
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        const target = flatEnabled.find((item) => item.id === activeId);
        if (target) {
          onClose();
          target.onSelect();
        }
      }
    };

    document.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [activeId, flatEnabled, onClose]);

  const visibleGroups = groups.filter((g) => g.items.length > 0);
  if (visibleGroups.length === 0) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[60] min-w-[228px] max-w-[280px] py-1.5 rounded-lg shadow-2xl select-none font-mono text-[11.5px]"
      style={{
        left: pos.left,
        top: pos.top,
        backgroundColor: bgElevated,
        border: `1px solid ${border}`,
        boxShadow: '0 14px 36px rgba(0,0,0,0.52), 0 2px 8px rgba(0,0,0,0.32)',
      }}
    >
      {visibleGroups.map((group, gIdx) => (
        <div key={group.id}>
          {gIdx > 0 && (
            <div className="my-1 h-px" style={{ backgroundColor: borderSubtle }} />
          )}
          {group.items.map((item) => {
            const isActive = !item.disabled && activeId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onMouseEnter={() => {
                  if (!item.disabled) setActiveId(item.id);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (item.disabled) return;
                  onClose();
                  item.onSelect();
                }}
                className={`px-2.5 py-1.5 flex items-center justify-between gap-3 text-left rounded-[5px] mx-1 transition-colors ${
                  item.disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                }`}
                style={{
                  width: 'calc(100% - 8px)',
                  backgroundColor: isActive ? 'rgba(97, 175, 239, 0.14)' : 'transparent',
                  color: item.accentColor || textPrimary,
                }}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {item.icon && (
                    <span
                      className="shrink-0 inline-flex items-center"
                      style={{ color: item.accentColor || (isActive ? accentBlue : textSecondary) }}
                    >
                      {item.icon}
                    </span>
                  )}
                  <span className="truncate">{item.label}</span>
                  {item.dot && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: accentBlue }}
                    />
                  )}
                </span>
                {item.shortcut && (
                  <span className="text-[10px] shrink-0" style={{ color: textMuted }}>
                    {item.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>,
    document.body
  );
}
