import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { RoutingPreset } from '../types';

/** From this many presets the list gets a filter box. */
const FILTER_THRESHOLD = 8;

export interface RoutingPresetSelectProps {
  presets: RoutingPreset[];
  /** The preset whose tables are shown. */
  viewId?: string;
  /** The preset the hub is using for new delegations. */
  activeId?: string;
  onView: (id: string) => void;
  t: ThemeTokens;
}

/** Dropdown choosing which routing preset is shown. It never changes the active preset. */
export function RoutingPresetSelect({ presets, viewId, activeId, onView, t }: RoutingPresetSelectProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();

  const viewed = presets.find((p) => p.id === viewId);
  const filterable = presets.length >= FILTER_THRESHOLD;
  const wanted = filter.trim().toLowerCase();
  const shown = wanted ? presets.filter((p) => p.name.toLowerCase().includes(wanted)) : presets;
  const current = shown[Math.min(highlight, shown.length - 1)];
  const optionId = (id: string) => `${listId}-${id}`;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open && current) document.getElementById(optionId(current.id))?.scrollIntoView({ block: 'nearest' });
  }, [open, current?.id]);

  const show = () => {
    setFilter('');
    setHighlight(Math.max(0, presets.findIndex((p) => p.id === viewId)));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const choose = (id: string) => {
    close();
    if (id !== viewId) onView(id);
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    const step = (delta: number) => {
      if (shown.length) setHighlight((i) => (Math.min(i, shown.length - 1) + delta + shown.length) % shown.length);
    };
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (e.key === 'Home') setHighlight(0);
    else if (e.key === 'End') setHighlight(shown.length - 1);
    else if (e.key === 'Enter' || (e.key === ' ' && !filterable)) {
      if (current) choose(current.id);
    } else if (e.key === 'Escape') close();
    else {
      // Tab moves on from the trigger.
      if (e.key === 'Tab') close();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="relative" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={presets.length === 0}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            show();
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Viewed routing preset: ${viewed?.name ?? 'none'}`}
        title={presets.length === 0 ? 'Copy to a new preset to start switching' : 'Choose which preset to view. Use Activate to start using it.'}
        className="min-w-[14rem] max-w-[20rem] px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 niu-hover-surface disabled:opacity-45"
        style={{ backgroundColor: t.bgChrome, color: t.textPrimary, border: `1px solid ${t.border}` }}
      >
        {viewed && viewed.id === activeId && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: t.green }} />}
        <span className="truncate flex-1 text-left">
          {viewed?.name ?? (presets.length ? 'Select a preset' : 'No presets yet')}
        </span>
        {viewed && viewed.id === activeId && (
          <span
            className="px-1.5 rounded text-[9.5px] uppercase tracking-wider"
            style={{ backgroundColor: `${t.green}18`, color: t.green }}
          >
            Active
          </span>
        )}
        <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full mt-1.5 w-72 rounded-xl overflow-hidden shadow-2xl z-50"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        >
          <div className="px-3 pt-2 pb-1 text-[9.5px] uppercase tracking-wider" style={{ color: t.textMuted }}>
            View preset ({presets.length})
          </div>
          {filterable && (
            <div className="px-2 pb-1.5">
              <input
                autoFocus
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={current ? optionId(current.id) : undefined}
                aria-label="Filter presets"
                placeholder="Filter presets…"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setHighlight(0);
                }}
                onKeyDown={onListKeyDown}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs outline-none"
                style={{ backgroundColor: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` }}
              />
            </div>
          )}
          <div
            id={listId}
            role="listbox"
            aria-label="Routing presets"
            tabIndex={-1}
            ref={(el) => {
              if (el && !filterable && !el.contains(document.activeElement)) el.focus();
            }}
            aria-activedescendant={!filterable && current ? optionId(current.id) : undefined}
            onKeyDown={filterable ? undefined : onListKeyDown}
            className="max-h-60 overflow-y-auto p-1.5 space-y-0.5 outline-none"
          >
            {shown.map((p, i) => {
              const isActive = p.id === activeId;
              const isViewed = p.id === viewId;
              const highlighted = p.id === current?.id;
              return (
                <div
                  key={p.id}
                  id={optionId(p.id)}
                  role="option"
                  aria-selected={isViewed}
                  onMouseEnter={() => setHighlight(i)}
                  // Keeps focus on the list or filter box while clicking.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(p.id)}
                  className="px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 cursor-pointer"
                  style={{
                    backgroundColor: highlighted ? t.bgElevated : isViewed ? `${t.blue}12` : 'transparent',
                    color: t.textPrimary,
                  }}
                >
                  <Check className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue, opacity: isViewed ? 1 : 0 }} />
                  <span className="truncate flex-1">{p.name}</span>
                  {isActive ? (
                    <span className="text-[9.5px] uppercase tracking-wider" style={{ color: t.green }}>
                      Active
                    </span>
                  ) : null}
                </div>
              );
            })}
            {shown.length === 0 && (
              <div className="px-2.5 py-3 text-center text-xs" style={{ color: t.textMuted }}>
                No matching presets
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
