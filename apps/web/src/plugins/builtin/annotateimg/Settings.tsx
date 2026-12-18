import React, { useState } from 'react';
import type { PluginContext } from '@9hub/plugin-sdk';
import { COLOR_SWATCHES, STROKE_PRESETS } from './shapes';
import { preferences, presets } from './presets';

export default function Settings({ host }: PluginContext) {
  const initial = preferences(host);
  const [colour, setColour] = useState(initial.colour);
  const [strokeWidth, setStrokeWidth] = useState(initial.strokeWidth);
  const [preset, setPreset] = useState(initial.preset);
  const [remember, setRemember] = useState(initial.remember);
  const t = host.theme.tokens;
  const borderSubtle = t.borderSubtle ?? t.border;

  function saveColour(next: string) {
    setColour(next);
    host.storage.set('colour', next);
  }

  function saveStrokeWidth(next: number) {
    setStrokeWidth(next);
    host.storage.set('strokeWidth', next);
  }

  function savePreset(next: string) {
    setPreset(next);
    host.storage.set('preset', next);
  }

  function saveRemember(next: boolean) {
    setRemember(next);
    host.storage.set('remember', next);
    if (!next) host.storage.set('keep', false);
  }

  return (
    <div
      className="space-y-4 text-xs"
      style={{
        color: t.textPrimary,
        fontFamily: host.theme.fontFamily,
      }}
    >
      {/* Default Color */}
      <div className="space-y-1.5">
        <div className="font-medium" style={{ color: t.textSecondary }}>
          Default mark color
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {COLOR_SWATCHES.map(swatch => {
            const active = colour.toLowerCase() === swatch.hex.toLowerCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                title={swatch.label}
                aria-label={swatch.label}
                onClick={() => saveColour(swatch.hex)}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '9999px',
                  backgroundColor: swatch.hex,
                  border: active ? `2px solid ${t.blue}` : `1px solid ${t.border}`,
                  cursor: 'pointer',
                }}
              />
            );
          })}
          <input
            type="color"
            aria-label="Custom default color"
            value={colour}
            onChange={e => saveColour(e.target.value)}
            style={{
              width: 28,
              height: 22,
              padding: 0,
              border: `1px solid ${borderSubtle}`,
              borderRadius: 4,
              backgroundColor: 'transparent',
              cursor: 'pointer',
            }}
          />
          <span className="font-mono text-[11px]" style={{ color: t.textMuted }}>
            {colour}
          </span>
        </div>
      </div>

      {/* Default Stroke Thickness */}
      <div className="space-y-1.5">
        <div className="font-medium" style={{ color: t.textSecondary }}>
          Default line thickness
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {STROKE_PRESETS.map(p => {
            const active = Math.abs(strokeWidth - p.width) < 0.01;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => saveStrokeWidth(p.width)}
                className="px-2.5 py-1 rounded-md font-mono text-[11px]"
                style={{
                  backgroundColor: active ? `${t.blue}22` : t.bgMain,
                  color: active ? t.blue : t.textPrimary,
                  border: `1px solid ${active ? t.blue : borderSubtle}`,
                  cursor: 'pointer',
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Default Preset */}
      <div className="space-y-1.5">
        <label className="block font-medium" style={{ color: t.textSecondary }}>
          Default prompt preset
        </label>
        <select
          value={preset}
          onChange={e => savePreset(e.target.value)}
          className="w-full rounded-md px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: t.bgMain,
            color: t.textPrimary,
            border: `1px solid ${borderSubtle}`,
          }}
        >
          <option value="">None (blank)</option>
          {presets.map(p => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      </div>

      {/* Remember keep-open */}
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={remember}
          onChange={e => saveRemember(e.target.checked)}
        />
        <span>Remember &ldquo;Keep open after send&rdquo; toggle</span>
      </label>
    </div>
  );
}
