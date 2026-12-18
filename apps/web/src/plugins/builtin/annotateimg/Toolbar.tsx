import React from 'react';
import type { ThemeTokens } from '@9hub/plugin-sdk';
import {
  ArrowUpRight,
  Circle,
  Eraser,
  ImagePlus,
  MapPin,
  Maximize,
  MousePointer2,
  Palette,
  PanelRight,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { COLOR_SWATCHES, STROKE_PRESETS, type DrawTool } from './shapes';

export interface ToolbarProps {
  tokens: ThemeTokens;
  tool: DrawTool;
  onToolChange(tool: DrawTool): void;
  color: string;
  onColorChange(color: string): void;
  strokeWidth: number;
  onStrokeWidthChange(width: number): void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  hasSelection: boolean;
  onDeleteSelected(): void;
  hasMarks: boolean;
  onClearAll(): void;
  onReplaceImage(): void;
  hasImage: boolean;
  zoom: number;
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomFit(): void;
  inspectorOpen: boolean;
  onToggleInspector(): void;
}

const TOOLS: readonly { id: DrawTool; label: string; key: string; Icon: LucideIcon }[] = [
  { id: 'select', label: 'Select / Move', key: 'V', Icon: MousePointer2 },
  { id: 'pin', label: 'Pin', key: 'P', Icon: MapPin },
  { id: 'box', label: 'Box', key: 'B', Icon: Square },
  { id: 'arrow', label: 'Arrow', key: 'A', Icon: ArrowUpRight },
  { id: 'ellipse', label: 'Ellipse', key: 'O', Icon: Circle },
  { id: 'freehand', label: 'Freehand', key: 'F', Icon: Pencil },
];

export default function Toolbar({
  tokens: t,
  tool,
  onToolChange,
  color,
  onColorChange,
  strokeWidth,
  onStrokeWidthChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hasSelection,
  onDeleteSelected,
  hasMarks,
  onClearAll,
  onReplaceImage,
  hasImage,
  zoom,
  onZoomIn,
  onZoomOut,
  onZoomFit,
  inspectorOpen,
  onToggleInspector,
}: ToolbarProps) {
  const borderSubtle = t.borderSubtle ?? t.border;
  const dividerStyle: React.CSSProperties = {
    width: 1,
    height: 18,
    backgroundColor: borderSubtle,
    margin: '0 2px',
    flexShrink: 0,
  };

  const iconBtnStyle = (active = false, disabled = false): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 26,
    minWidth: 26,
    padding: '0 6px',
    borderRadius: 6,
    border: `1px solid ${active ? t.blue : 'transparent'}`,
    backgroundColor: active ? `${t.blue}22` : 'transparent',
    color: disabled ? t.textMuted : active ? t.blue : t.textPrimary,
    opacity: disabled ? 0.4 : 1,
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontSize: 11,
    gap: 3,
  });

  return (
    <div
      className="flex flex-wrap items-center gap-1 px-2 py-1.5 shrink-0 select-none"
      style={{
        backgroundColor: t.bgElevated,
        borderBottom: `1px solid ${borderSubtle}`,
        color: t.textPrimary,
      }}
    >
      {/* Drawing tools */}
      <div
        className="flex items-center gap-0.5 p-0.5 rounded-lg"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${borderSubtle}` }}
      >
        {TOOLS.map(({ id, label, key, Icon }) => (
          <button
            key={id}
            type="button"
            title={`${label} (${key})`}
            aria-label={`${label} (${key})`}
            aria-pressed={tool === id}
            onClick={() => onToolChange(id)}
            style={iconBtnStyle(tool === id)}
          >
            <Icon size={14} />
          </button>
        ))}
      </div>

      <div style={dividerStyle} />

      {/* Color swatches + custom color picker */}
      <div className="flex items-center gap-1 px-1">
        {COLOR_SWATCHES.map(swatch => {
          const active = color.toLowerCase() === swatch.hex.toLowerCase();
          return (
            <button
              key={swatch.hex}
              type="button"
              title={swatch.label}
              aria-label={`Color ${swatch.label}`}
              aria-pressed={active}
              onClick={() => onColorChange(swatch.hex)}
              style={{
                width: 16,
                height: 16,
                borderRadius: '9999px',
                backgroundColor: swatch.hex,
                border: active ? `2px solid ${t.blue}` : `1px solid ${t.border}`,
                boxShadow: active ? `0 0 0 1px ${t.bgElevated}` : undefined,
                cursor: 'pointer',
                padding: 0,
                flexShrink: 0,
              }}
            />
          );
        })}
        <label
          title="Custom color"
          style={{
            ...iconBtnStyle(false),
            position: 'relative',
            overflow: 'hidden',
            padding: '0 4px',
          }}
        >
          <Palette size={13} style={{ color }} />
          <input
            type="color"
            aria-label="Custom color"
            value={color}
            onChange={e => onColorChange(e.target.value)}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: 0,
              cursor: 'pointer',
              width: '100%',
              height: '100%',
            }}
          />
        </label>
      </div>

      <div style={dividerStyle} />

      {/* Line thickness presets */}
      <div
        className="flex items-center gap-0.5 p-0.5 rounded-lg"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${borderSubtle}` }}
      >
        {STROKE_PRESETS.map(preset => {
          const active = Math.abs(strokeWidth - preset.width) < 0.01;
          const barHeight = Math.max(1, Math.min(4.5, preset.width * 1.4));
          return (
            <button
              key={preset.id}
              type="button"
              title={preset.label}
              aria-label={preset.label}
              aria-pressed={active}
              onClick={() => onStrokeWidthChange(preset.width)}
              style={iconBtnStyle(active)}
            >
              <span
                style={{
                  display: 'block',
                  width: 14,
                  height: barHeight,
                  borderRadius: 99,
                  backgroundColor: active ? t.blue : t.textPrimary,
                }}
              />
            </button>
          );
        })}
      </div>

      <div style={dividerStyle} />

      {/* History & edit actions */}
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          disabled={!canUndo}
          onClick={onUndo}
          style={iconBtnStyle(false, !canUndo)}
        >
          <Undo2 size={14} />
        </button>
        <button
          type="button"
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
          disabled={!canRedo}
          onClick={onRedo}
          style={iconBtnStyle(false, !canRedo)}
        >
          <Redo2 size={14} />
        </button>
        <button
          type="button"
          title="Delete selected (Del)"
          aria-label="Delete selected"
          disabled={!hasSelection}
          onClick={onDeleteSelected}
          style={iconBtnStyle(false, !hasSelection)}
        >
          <Trash2 size={14} />
        </button>
        <button
          type="button"
          title="Clear all marks (undoable)"
          aria-label="Clear all marks"
          disabled={!hasMarks}
          onClick={onClearAll}
          style={iconBtnStyle(false, !hasMarks)}
        >
          <Eraser size={14} />
        </button>
        <button
          type="button"
          title="Open / Replace image"
          aria-label="Open or replace image"
          onClick={onReplaceImage}
          style={iconBtnStyle(false)}
        >
          <ImagePlus size={14} />
        </button>
      </div>

      <div className="flex-1" />

      {/* Zoom + Inspector toggle */}
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          title="Zoom out"
          aria-label="Zoom out"
          disabled={!hasImage}
          onClick={onZoomOut}
          style={iconBtnStyle(false, !hasImage)}
        >
          <ZoomOut size={14} />
        </button>
        <span
          className="font-mono text-[11px] px-1 text-center"
          style={{ color: t.textSecondary, minWidth: 38 }}
        >
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom in"
          disabled={!hasImage}
          onClick={onZoomIn}
          style={iconBtnStyle(false, !hasImage)}
        >
          <ZoomIn size={14} />
        </button>
        <button
          type="button"
          title="Fit to view"
          aria-label="Fit to view"
          disabled={!hasImage}
          onClick={onZoomFit}
          style={iconBtnStyle(false, !hasImage)}
        >
          <Maximize size={13} />
        </button>
        <div style={dividerStyle} />
        <button
          type="button"
          title={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          aria-label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
          style={iconBtnStyle(inspectorOpen)}
        >
          <PanelRight size={14} />
        </button>
      </div>
    </div>
  );
}
