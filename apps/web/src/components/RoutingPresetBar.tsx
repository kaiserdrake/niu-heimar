import { useState } from 'react';
import { Check, Copy, Pencil, Trash2, X } from 'lucide-react';
import { copyPreset, deletePreset, renamePreset, switchPreset } from '../lib/routingPresets';
import type { ThemeTokens } from '../theme';
import type { RoutingConfig } from '../types';
import { RoutingPresetSelect } from './RoutingPresetSelect';

export interface RoutingPresetBarProps {
  /** The live config, not the viewed preset. */
  routing: RoutingConfig;
  viewId?: string;
  onView: (id: string) => void;
  onChange: (next: RoutingConfig) => void;
  t: ThemeTokens;
}

export function RoutingPresetBar({ routing, viewId, onView, onChange, t }: RoutingPresetBarProps) {
  const [mode, setMode] = useState<'idle' | 'copy' | 'rename' | 'delete'>('idle');
  const [name, setName] = useState('');
  const presets = routing.presets ?? [];
  const active = presets.find((p) => p.id === viewId) ?? presets.find((p) => p.id === routing.activePresetId);
  const isLive = active?.id === routing.activePresetId;

  const trimmed = name.trim();
  const duplicate = presets.some(
    (p) => p.name.toLowerCase() === trimmed.toLowerCase() && !(mode === 'rename' && p.id === active?.id)
  ) || (mode === 'copy' && presets.length === 0 && trimmed.toLowerCase() === 'default');
  const canSubmit = trimmed.length > 0 && !duplicate;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    if (mode === 'copy') {
      const copy = copyPreset(routing, active?.id, trimmed);
      onChange(copy.routing);
      onView(copy.id);
    }
    else if (mode === 'rename' && active) onChange(renamePreset(routing, active.id, trimmed));
    setMode('idle');
  };

  const buttonClass =
    'px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 niu-hover-surface disabled:opacity-45';
  const buttonStyle = { color: t.textSecondary, border: `1px solid ${t.border}` };
  const fieldStyle = { backgroundColor: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` };

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
        Routing preset
      </span>

      {mode === 'copy' || mode === 'rename' ? (
        <form onSubmit={submit} className="flex items-center gap-2 flex-wrap">
          <input
            autoFocus
            aria-label={mode === 'copy' ? 'New preset name' : 'Preset name'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setMode('idle');
            }}
            placeholder="Preset name"
            maxLength={40}
            className="px-2.5 py-1.5 rounded-lg text-xs outline-none"
            style={fieldStyle}
          />
          <button type="submit" disabled={!canSubmit} className={buttonClass} style={buttonStyle}>
            <Check className="w-3.5 h-3.5" /> {mode === 'copy' ? 'Create' : 'Rename'}
          </button>
          <button type="button" onClick={() => setMode('idle')} className={buttonClass} style={buttonStyle}>
            <X className="w-3.5 h-3.5" /> Cancel
          </button>
          {duplicate && (
            <span role="alert" className="text-xs" style={{ color: t.red }}>
              Name already used
            </span>
          )}
        </form>
      ) : (
        <>
          <RoutingPresetSelect
            presets={presets}
            viewId={active?.id}
            activeId={routing.activePresetId}
            onView={(id) => {
              setMode('idle');
              onView(id);
            }}
            t={t}
          />
          {active && (
            <button
              type="button"
              onClick={() => onChange(switchPreset(routing, active.id))}
              disabled={isLive}
              title={isLive ? 'This preset is already active' : `Use "${active.name}" for new delegations`}
              className={`${buttonClass} font-semibold`}
              style={
                isLive
                  ? { color: t.green, border: `1px solid ${t.green}55` }
                  : { backgroundColor: `${t.green}22`, color: t.green, border: `1px solid ${t.green}` }
              }
            >
              <Check className="w-3.5 h-3.5" /> {isLive ? 'Active' : 'Activate'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setName('');
              setMode('copy');
            }}
            className={buttonClass}
            style={buttonStyle}
          >
            <Copy className="w-3.5 h-3.5" /> Copy to new preset
          </button>
          {active && (
            <button
              type="button"
              onClick={() => {
                setName(active.name);
                setMode('rename');
              }}
              className={buttonClass}
              style={buttonStyle}
            >
              <Pencil className="w-3.5 h-3.5" /> Rename
            </button>
          )}
          {active && presets.length > 1 && (
            <button
              type="button"
              onClick={() => {
                if (mode !== 'delete') return setMode('delete');
                const rest = presets.find((p) => p.id !== active.id);
                onChange(deletePreset(routing, active.id));
                if (rest) onView(isLive ? rest.id : routing.activePresetId ?? rest.id);
                setMode('idle');
              }}
              onBlur={() => setMode('idle')}
              className={buttonClass}
              style={mode === 'delete' ? { color: t.red, border: `1px solid ${t.red}55` } : buttonStyle}
            >
              <Trash2 className="w-3.5 h-3.5" /> {mode === 'delete' ? `Confirm delete "${active.name}"${isLive ? ' (active)' : ''}` : 'Delete'}
            </button>
          )}
        </>
      )}
    </div>
  );
}
