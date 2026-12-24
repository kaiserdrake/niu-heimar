import { shortcutKey } from '../shared.js';
import type { ShortcutPress } from './types.js';

/** These reach 9hub even if the plugin has already handled the key. */
export const LOCK_SHORTCUTS: readonly string[] = ['ctrl+shift+l', 'meta+shift+l'];

/**
 * 9hub's own global shortcuts. A plugin cannot claim them, and the host puts them (plus enabled
 * plugin command shortcuts) in `forwardShortcuts` so they keep working while a frame has focus.
 */
export const APP_SHORTCUTS: readonly string[] = [
  'ctrl+space',
  'ctrl+shift+space',
  'ctrl+shift+f',
  ...LOCK_SHORTCUTS,
  'ctrl+backslash',
  'ctrl+intlyen',
  'ctrl+¥',
  'alt+j',
  'escape',
];

/** Matches the same way as 9hub: against both `key` and `code` (without its "Key" prefix). */
export function pressMatches(press: ShortcutPress, shortcut: string): boolean {
  const modifiers = [
    press.altKey && 'alt', press.ctrlKey && 'ctrl', press.metaKey && 'meta', press.shiftKey && 'shift',
  ].filter(Boolean);
  const wanted = shortcutKey(shortcut);
  return [press.key, press.code.replace(/^Key/, '')].some(key => shortcutKey([...modifiers, key].join('+')) === wanted);
}

/** Keys whose `key` and `code` differ from the shortcut's own word for them. */
const KEYS: Record<string, [key: string, code: string]> = {
  space: [' ', 'Space'],
  escape: ['Escape', 'Escape'],
  enter: ['Enter', 'Enter'],
  tab: ['Tab', 'Tab'],
  backslash: ['\\', 'Backslash'],
  intlyen: ['¥', 'IntlYen'],
  '¥': ['¥', 'IntlYen'],
};

/**
 * The key press a shortcut stands for. 9hub acts on this, never on the values a frame sent: a
 * shortcut matches on `key` or `code`, so the other one could name any key.
 */
export function shortcutPress(shortcut: string): ShortcutPress {
  const parts = shortcut.toLowerCase().split('+').map(part => part.trim());
  const name = parts.pop()!;
  const shiftKey = parts.includes('shift');
  const [key, code] = Object.hasOwn(KEYS, name) ? KEYS[name]
    : /^[a-z]$/.test(name) ? [shiftKey ? name.toUpperCase() : name, 'Key' + name.toUpperCase()]
      : /^[0-9]$/.test(name) ? [name, 'Digit' + name]
        : [name, name];
  return {
    key, code, shiftKey,
    altKey: parts.includes('alt'), ctrlKey: parts.includes('ctrl'), metaKey: parts.includes('meta'),
  };
}
