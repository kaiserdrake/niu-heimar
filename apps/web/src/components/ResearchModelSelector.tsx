import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Layers, Star } from 'lucide-react';
import { displayModelName } from '../lib/providers';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { ResearchDefaultConfig, ResearchModelSlot, ResearchRouteTarget } from '../types';

interface ResearchModelSelectorProps {
  isMobile?: boolean;
  current: ResearchModelSlot;
  defaults?: ResearchDefaultConfig;
  onSelect: (slot: ResearchModelSlot) => void;
  disabled: boolean;
  t: ThemeTokens;
}

const describe = (target?: ResearchRouteTarget) =>
  target ? displayModelName(target.model) || target.provider : 'Not set in Agent Routing';

export function ResearchModelSelector({
  isMobile = false,
  current,
  defaults,
  onSelect,
  disabled,
  t,
}: ResearchModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const primary = { slot: 'primary' as const, label: 'Primary', target: defaults, Icon: Star, color: t.yellow };
  const secondary = { slot: 'secondary' as const, label: 'Secondary', target: defaults?.fallback, Icon: Layers, color: t.cyan };
  const active = current === 'secondary' ? secondary : primary;
  const providerColor = getProviderColor(active.target?.provider ?? '', t);

  return (
    <div ref={rootRef} className={`inline-flex items-center ${isMobile ? 'min-w-0 max-w-full' : 'relative shrink-0'}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Select research model"
        title={`${active.label}: ${describe(active.target)} — click to switch research model`}
        className="h-6 inline-flex items-center gap-1.5 rounded-md px-2 text-[11px] font-medium font-mono leading-none cursor-pointer transition-colors hover:opacity-90 max-w-[200px] disabled:opacity-50"
        style={{ backgroundColor: `${providerColor}22`, color: providerColor }}
      >
        <active.Icon className="w-2.5 h-2.5 shrink-0" style={{ color: active.color }} />
        <span className="truncate">{active.label}</span>
        <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute bottom-full mb-1.5 w-64 rounded-xl shadow-2xl py-1.5 z-50 font-mono text-[11px] ${
            isMobile ? 'right-3 max-w-[calc(100%-24px)] [overflow-wrap:anywhere]' : 'right-0'
          }`}
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          {[primary, secondary].map(({ slot, label, target, Icon, color }) => (
            <button
              key={slot}
              type="button"
              role="menuitem"
              disabled={!target}
              onClick={() => {
                setOpen(false);
                onSelect(slot);
              }}
              title={target ? `${target.model} (${target.provider})` : undefined}
              className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors disabled:opacity-50"
              style={{ color: t.textPrimary }}
            >
              <span className="flex items-center gap-2 shrink-0">
                <Icon className="w-3.5 h-3.5 shrink-0" style={{ color }} />
                <span>{label}</span>
              </span>
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="truncate text-[10px]" style={{ color: t.textMuted }}>
                  {describe(target)}
                </span>
                {slot === current && <Check className="w-3 h-3 shrink-0" style={{ color: t.green }} />}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
