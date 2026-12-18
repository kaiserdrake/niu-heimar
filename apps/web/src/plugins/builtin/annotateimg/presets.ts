import type { PluginHost } from '@9hub/plugin-sdk';
import { STROKE_PRESETS } from './shapes';

export const DEFAULT_COLOR = '#ef4444';
export const DEFAULT_STROKE_WIDTH = 1.25;

export const presets = [
  'Explain this',
  'Fix this UI bug',
  'Build this design',
  'Find the cause of this error',
];

const validStrokeWidths = new Set(STROKE_PRESETS.map(p => p.width));

export function preferences({ storage }: PluginHost) {
  const preset = storage.get('preset');
  const colour = storage.get('colour');
  const strokeWidth = storage.get('strokeWidth');
  const remember = storage.get('remember') === true;
  return {
    preset: typeof preset === 'string' && presets.includes(preset) ? preset : '',
    colour: typeof colour === 'string' && /^#[a-f0-9]{6}$/i.test(colour) ? colour : DEFAULT_COLOR,
    strokeWidth: typeof strokeWidth === 'number' && validStrokeWidths.has(strokeWidth)
      ? strokeWidth
      : DEFAULT_STROKE_WIDTH,
    remember,
    keep: remember && storage.get('keep') === true,
  };
}
