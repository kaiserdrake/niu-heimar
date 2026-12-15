import type { PluginHost } from '@9hub/plugin-sdk';

export const presets = [
  'Explain this', 'Fix this UI bug', 'Build this design', 'Find the cause of this error',
];
export function preferences({ storage }: PluginHost) {
  const preset = storage.get('preset');
  const colour = storage.get('colour');
  const remember = storage.get('remember') === true;
  return {
    preset: typeof preset === 'string' && presets.includes(preset) ? preset : '',
    colour: typeof colour === 'string' && /^#[a-f0-9]{6}$/i.test(colour) ? colour : '#dc0047',
    remember, keep: remember && storage.get('keep') === true,
  };
}
