import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  MoreHorizontal,
  Star,
} from 'lucide-react';
import { displayModelName, mergeProviderModels } from '../lib/providers';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { ProviderEntry, ResearchDefaultConfig, ResearchRouteTarget } from '../types';

interface ResearchModelSelectorProps {
  isMobile?: boolean;
  current: ResearchRouteTarget;
  defaults?: ResearchDefaultConfig;
  providers: ProviderEntry[];
  onSelect: (provider: string, model: string) => void;
  disabled: boolean;
  t: ThemeTokens;
}

export function ResearchModelSelector({
  isMobile = false,
  current,
  defaults,
  providers,
  onSelect,
  disabled,
  t,
}: ResearchModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setShowOthers(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setShowOthers(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const { provider: currentProvider, model: currentModel } = current;
  const matches = (target: ResearchRouteTarget, provider: string, model: string) =>
    target.provider === provider && target.model === model;
  const primary = defaults ?? current;
  const fallback = defaults?.fallback;
  const isPrimary = matches(primary, currentProvider, currentModel);
  const isFallback = fallback && matches(fallback, currentProvider, currentModel);
  const providerColor = getProviderColor(currentProvider, t);
  const pinned = [{ target: primary, label: 'Primary', icon: Star, color: t.yellow }];
  if (fallback && !matches(primary, fallback.provider, fallback.model)) {
    pinned.push({ target: fallback, label: 'Fallback', icon: Layers, color: t.cyan });
  }

  const otherGroups = showOthers
    ? providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        models: mergeProviderModels(provider).filter(
          (model) => !pinned.some(({ target }) => matches(target, provider.id, model.value))
        ),
      })).filter((group) => group.models.length > 0)
    : [];

  const pick = (provider: string, model: string) => {
    setOpen(false);
    setShowOthers(false);
    onSelect(provider, model);
  };

  return (
    <div ref={rootRef} className={`inline-flex items-center ${isMobile ? 'min-w-0 max-w-full' : 'relative shrink-0'}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setShowOthers(false);
          setOpen(!open);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Select research model"
        title={`${currentModel} (${currentProvider}) — click to switch research model`}
        className="h-6 inline-flex items-center gap-1.5 rounded-md px-2 text-[11px] font-medium font-mono leading-none cursor-pointer transition-colors hover:opacity-90 max-w-[200px] disabled:opacity-50"
        style={{
          backgroundColor: `${providerColor}22`,
          color: providerColor,
        }}
      >
        {isPrimary && <Star className="w-2.5 h-2.5 shrink-0" style={{ color: t.yellow }} />}
        {isFallback && !isPrimary && <Layers className="w-2.5 h-2.5 shrink-0" style={{ color: t.cyan }} />}
        <span className="truncate">{displayModelName(currentModel) || currentProvider}</span>
        <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute bottom-full mb-1.5 w-64 rounded-xl shadow-2xl py-1.5 z-50 font-mono text-[11px] ${
            isMobile ? 'right-3 max-w-[calc(100%-24px)] max-h-[55dvh] overflow-y-auto [overflow-wrap:anywhere]' : 'right-0'
          }`}
          style={{
            backgroundColor: t.bgChrome,
            border: `1px solid ${t.border}`,
          }}
        >
          {pinned.map(({ target, label, icon: Icon, color }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => pick(target.provider, target.model)}
              title={`${target.model} (${target.provider})`}
              className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
              style={{ color: t.textPrimary }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Icon className="w-3.5 h-3.5 shrink-0" style={{ color }} />
                <span className="truncate">{displayModelName(target.model) || target.provider}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="px-1.5 py-0.5 rounded text-[9.5px]" style={{ backgroundColor: `${color}20`, color }}>
                  {label}
                </span>
                {matches(target, currentProvider, currentModel) && (
                  <Check className="w-3 h-3" style={{ color: t.green }} />
                )}
              </span>
            </button>
          ))}

          <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />

          <button
            type="button"
            role="menuitem"
            aria-expanded={showOthers}
            onClick={() => setShowOthers((s) => !s)}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
            style={{ color: showOthers ? t.textPrimary : t.textSecondary }}
          >
            <span className="flex items-center gap-2">
              <MoreHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
              <span>Others...</span>
            </span>
            {showOthers ? (
              <ChevronDown className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
            ) : (
              <ChevronRight className="w-3 h-3 shrink-0" style={{ color: t.textMuted }} />
            )}
          </button>

          {showOthers && (
            <div
              className="mt-1 pt-1 max-h-56 overflow-y-auto space-y-1.5"
              style={{ borderTop: `1px solid ${t.borderSubtle}` }}
            >
              {otherGroups.length === 0 ? (
                <div className="px-3 py-2 text-[10.5px]" style={{ color: t.textMuted }}>
                  No other models available.
                </div>
              ) : (
                otherGroups.map((group) => {
                  const gColor = getProviderColor(group.id, t);
                  return (
                    <div key={group.id}>
                      <div
                        className="px-3 py-0.5 text-[9.5px] uppercase tracking-wider font-semibold"
                        style={{ color: gColor }}
                      >
                        {group.name}
                      </div>
                      {group.models.map((m) => {
                        const active = currentProvider === group.id && currentModel === m.value;
                        return (
                          <button
                            key={`${group.id}:${m.value}`}
                            type="button"
                            role="menuitem"
                            onClick={() => pick(group.id, m.value)}
                            className="w-full px-3 py-1 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
                            style={{ color: active ? t.textPrimary : t.textSecondary }}
                            title={m.label && m.label !== m.value ? `${m.label} (${m.value})` : m.value}
                          >
                            <span className="truncate">{displayModelName(m.value)}</span>
                            {active && <Check className="w-3 h-3 shrink-0" style={{ color: t.green }} />}
                          </button>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
