export const PTY_KEY_BINDINGS = [
  'new-tab', 'split-right', 'split-down', 'next-tab', 'previous-tab', 'tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6', 'tab-7', 'tab-8', 'tab-9',
  'previous-tab-direct', 'next-tab-direct', 'focus-left', 'focus-right', 'focus-up', 'focus-down',
  'resize-left', 'resize-down', 'resize-up', 'resize-right', 'choose-session', 'end-terminal', 'end-tab', 'zoom', 'next-layout', 'rename-tab', 'rename-session', 'search', 'leave', 'help',
  'focus-1', 'focus-2', 'focus-3', 'focus-4', 'zoom-direct', 'cycle-layout', 'cycle-layout-reverse',
] as const;
export type PtyBinding = typeof PTY_KEY_BINDINGS[number];
export type PtyKeyState = { prefixAt: number | null };
export type PtyKeyResult = { state: PtyKeyState; binding?: PtyBinding; consumed: boolean; prefix: boolean };
export const initialPtyKeyState: PtyKeyState = { prefixAt: null };

const direct: Record<string, PtyBinding> = {
  'Shift+ArrowLeft': 'previous-tab-direct', 'Shift+ArrowRight': 'next-tab-direct',
  'Alt+ArrowLeft': 'focus-left', 'Alt+ArrowRight': 'focus-right', 'Alt+ArrowUp': 'focus-up', 'Alt+ArrowDown': 'focus-down',
  'Alt+1': 'focus-1', 'Alt+2': 'focus-2', 'Alt+3': 'focus-3', 'Alt+4': 'focus-4', 'Alt+z': 'zoom-direct', 'Alt+[': 'cycle-layout-reverse', 'Alt+]': 'cycle-layout',
};
const prefixed: Record<string, PtyBinding> = {
  c: 'new-tab', v: 'split-right', s: 'split-down', n: 'next-tab', p: 'previous-tab',
  '1':'tab-1','2':'tab-2','3':'tab-3','4':'tab-4','5':'tab-5','6':'tab-6','7':'tab-7','8':'tab-8','9':'tab-9',
  H:'resize-left', J:'resize-down', K:'resize-up', L:'resize-right', x:'choose-session', X:'end-terminal', '&':'end-tab', z:'zoom', ' ':'next-layout', ',':'rename-tab', '$':'rename-session', '[':'search', d:'leave', '?':'help',
};
const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

/** The key name stepPtyKeys expects, or null for events that must not touch the prefix state. */
export function ptyKeyName(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing'>): string | null {
  if (event.isComposing || modifierKeys.has(event.key)) return null;
  const key = event.key.length === 1 && (event.ctrlKey || event.altKey) ? event.key.toLowerCase() : event.key;
  // Shift is already reflected in printable keys ('H', '&'), so it is only named for arrows.
  const shift = event.shiftKey && key.startsWith('Arrow') ? 'Shift+' : '';
  return `${event.metaKey ? 'Meta+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${shift}${key}`;
}

export function stepPtyKeys(state: PtyKeyState, key: string, now: number, enabled: Partial<Record<PtyBinding, boolean>> = {}): PtyKeyResult {
  if (state.prefixAt !== null && now - state.prefixAt > 2000) state = initialPtyKeyState;
  if (state.prefixAt !== null) {
    // A second Ctrl+B is left unconsumed so the terminal sends one literal Ctrl+B.
    if (key === 'Ctrl+b') return { state: initialPtyKeyState, consumed: false, prefix: false };
    if (key === 'Escape') return { state: initialPtyKeyState, consumed: true, prefix: false };
    const binding = prefixed[key];
    return { state: initialPtyKeyState, ...(binding ? { binding } : {}), consumed: true, prefix: false };
  }
  if (key === 'Ctrl+b') return { state: { prefixAt: now }, consumed: true, prefix: true };
  const binding = direct[key];
  if (binding && enabled[binding] !== false) return { state, binding, consumed: true, prefix: false };
  return { state, consumed: false, prefix: false };
}
export function readPtyKeySwitches(storage: Pick<Storage, 'getItem'>): Partial<Record<PtyBinding, boolean>> {
  try { const parsed = JSON.parse(storage.getItem('niu:ptyKeys') ?? '{}'); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; }
}
