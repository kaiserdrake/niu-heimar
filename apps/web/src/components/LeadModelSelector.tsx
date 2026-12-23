import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  MoreHorizontal,
  Star,
} from 'lucide-react';
import { LEAD_PROVIDER_PRESETS, allowedLeadProviders, displayModelName, mergeProviderModels } from '../lib/providers';
import { getProviderColor, type ThemeTokens } from '../theme';
import type { DomainName, ProviderEntry, ProviderId, RouteTarget } from '../types';

export interface LeadModelSelectorProps {
  domain: DomainName | undefined;
  currentProvider: ProviderId;
  currentModel: string;
  herdrId?: string;
  primaryLead: RouteTarget;
  secondaryLead: RouteTarget;
  providers: ProviderEntry[];
  remoteDirectory?: boolean;
  onSelect: (provider: ProviderId, model: string) => void;
  /** Which side of the trigger the menu opens on. */
  placement?: 'top' | 'bottom';
  /** Anchor the menu to the full-width mobile footer when the controls wrap. */
  isMobile?: boolean;
  disabled?: boolean;
  t: ThemeTokens;
}

export function LeadModelSelector({
  domain,
  currentProvider,
  currentModel,
  herdrId,
  primaryLead,
  secondaryLead,
  providers,
  remoteDirectory,
  onSelect,
  placement = 'top',
  isMobile = false,
  disabled = false,
  t,
}: LeadModelSelectorProps) {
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

  const allowed = useMemo(() => allowedLeadProviders(providers, domain), [providers, domain]);
  const canSelect = (id: ProviderId) => !(remoteDirectory && id === 'codex') &&
    (domain !== 'WORK' || allowed.some(p => p.id === id));
  const isPrimary =
    currentProvider === primaryLead.provider && currentModel === primaryLead.model;
  const isSecondary =
    currentProvider === secondaryLead.provider && currentModel === secondaryLead.model;

  const providerColor = getProviderColor(currentProvider, t);

  const otherGroups = useMemo(() => {
    const enabled = allowed.filter((p) => p.enabled);
    const source: Array<{ id: ProviderId; name: string; models: Array<{ value: string; label: string }> }> =
      enabled.length > 0 || domain === 'WORK'
        ? enabled.map((p) => ({
            id: p.id as ProviderId,
            name: p.name,
            models: mergeProviderModels(p),
          }))
        : LEAD_PROVIDER_PRESETS.map((p) => ({
            id: p.provider,
            name: p.label,
            models: p.models.length > 0 ? p.models : [{ value: 'default', label: 'Default' }],
          }));

    return source
      .filter(g => !remoteDirectory || g.id !== 'codex')
      .map((g) => ({
        ...g,
        models: g.models.filter(
          (m) =>
            !(g.id === primaryLead.provider && m.value === primaryLead.model) &&
            !(g.id === secondaryLead.provider && m.value === secondaryLead.model) &&
            !(!isPrimary && !isSecondary && g.id === currentProvider && m.value === currentModel)
        ),
      }))
      .filter((g) => g.models.length > 0);
  }, [allowed, domain, remoteDirectory, primaryLead, secondaryLead, currentProvider, currentModel, isPrimary, isSecondary]);

  const pick = (provider: ProviderId, model: string) => {
    setOpen(false);
    setShowOthers(false);
    onSelect(provider, model);
  };

  return (
    <div ref={rootRef} className={`${isMobile ? 'static' : 'relative'} inline-flex items-center shrink-0`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((prev) => {
            if (prev) setShowOthers(false);
            return !prev;
          });
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Select Lead model"
        title={`${herdrId ? `${herdrId} · ` : ''}${currentModel} (${currentProvider}) — click to switch Lead model`}
        className="h-6 inline-flex items-center gap-1.5 rounded-md px-2 text-[11px] font-medium font-mono leading-none cursor-pointer transition-colors hover:opacity-90 max-w-[200px] disabled:opacity-50"
        style={{
          backgroundColor: `${providerColor}22`,
          color: providerColor,
        }}
      >
        {isPrimary && <Star className="w-2.5 h-2.5 shrink-0" style={{ color: t.yellow }} />}
        {isSecondary && !isPrimary && <Layers className="w-2.5 h-2.5 shrink-0" style={{ color: t.cyan }} />}
        <span className="truncate">{displayModelName(currentModel)}</span>
        <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute ${isMobile ? 'right-3' : 'right-0'} ${placement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'} ${isMobile ? 'w-[min(16rem,calc(100vw-24px))]' : 'w-64 max-w-[calc(100vw-24px)]'} rounded-xl shadow-2xl py-1.5 z-50 font-mono text-[11px]`}
          style={{
            backgroundColor: t.bgChrome,
            border: `1px solid ${t.border}`,
          }}
        >
          {/* Top 1: Primary */}
          {canSelect(primaryLead.provider) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => pick(primaryLead.provider, primaryLead.model)}
              title={`${primaryLead.model} (${primaryLead.provider})`}
              className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
              style={{ color: t.textPrimary }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Star className="w-3.5 h-3.5 shrink-0" style={{ color: t.yellow }} />
                <span className="truncate">{displayModelName(primaryLead.model)}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span
                  className="px-1.5 py-0.5 rounded text-[9.5px]"
                  style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
                >
                  Primary
                </span>
                {isPrimary && <Check className="w-3 h-3" style={{ color: t.green }} />}
              </span>
            </button>
          )}

          {/* Top 2: Secondary */}
          {canSelect(secondaryLead.provider) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => pick(secondaryLead.provider, secondaryLead.model)}
              title={`${secondaryLead.model} (${secondaryLead.provider})`}
              className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
              style={{ color: t.textPrimary }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
                <span className="truncate">{displayModelName(secondaryLead.model)}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span
                  className="px-1.5 py-0.5 rounded text-[9.5px]"
                  style={{ backgroundColor: `${t.cyan}1e`, color: t.cyan }}
                >
                  Secondary
                </span>
                {isSecondary && !isPrimary && <Check className="w-3 h-3" style={{ color: t.green }} />}
              </span>
            </button>
          )}

          {/* Current: shown only when it is neither Primary nor Secondary */}
          {canSelect(currentProvider) && !isPrimary && !isSecondary && (
            <button
              type="button"
              role="menuitem"
              onClick={() => pick(currentProvider, currentModel)}
              title={`${currentModel} (${currentProvider})`}
              className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 niu-hover-surface transition-colors"
              style={{ color: t.textPrimary }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="w-3.5 h-3.5 shrink-0 rounded-full"
                  style={{ backgroundColor: `${providerColor}55`, border: `1px solid ${providerColor}` }}
                />
                <span className="truncate">{displayModelName(currentModel)}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span
                  className="px-1.5 py-0.5 rounded text-[9.5px]"
                  style={{ backgroundColor: `${providerColor}22`, color: providerColor }}
                >
                  Current
                </span>
                <Check className="w-3 h-3" style={{ color: t.green }} />
              </span>
            </button>
          )}

          <div className="my-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }} />

          {/* Item 3: Others... */}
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
