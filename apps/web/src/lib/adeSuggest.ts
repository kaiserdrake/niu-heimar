/** Anti-nagging policy for the "Switch to ADE?" suggestion (see docs/ADE_VIEW_SUGGESTION.md §7). */

const STATE_KEY = 'niu:adeSuggestState';
const MUTE_KEY = 'niu:adeSuggestMuted';
const COOLDOWN_MS = 10 * 60_000;
const BACKOFF_MS = 30 * 60_000;
const IGNORE_LIMIT = 3;

interface AdeSuggestState {
  consecutiveIgnores: number;
  suppressUntil: number;
  dismissals: number;
}

const cooldowns = new Map<string, number>();
let state: AdeSuggestState = { consecutiveIgnores: 0, suppressUntil: 0, dismissals: 0 };
try {
  state = { ...state, ...JSON.parse(sessionStorage.getItem(STATE_KEY) || '{}') };
} catch {
  // storage unavailable: keep the in-memory defaults
}

function save(next: Partial<AdeSuggestState>) {
  state = { ...state, ...next };
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function loadAdeMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveAdeMuted(muted: boolean) {
  try {
    if (muted) localStorage.setItem(MUTE_KEY, '1');
    else localStorage.removeItem(MUTE_KEY);
  } catch {
    // ignore
  }
}

/** Session-switch suggestions only: true (and starts the cooldown) if this one may be shown. */
export function claimSwitchSuggestion(key: string): boolean {
  const now = Date.now();
  if (now < state.suppressUntil) return false;
  if (now - (cooldowns.get(key) ?? -COOLDOWN_MS) < COOLDOWN_MS) return false;
  cooldowns.set(key, now);
  return true;
}

/** A session-switch suggestion was dismissed or timed out. */
export function recordAdeIgnore() {
  const ignores = state.consecutiveIgnores + 1;
  if (ignores >= IGNORE_LIMIT) save({ consecutiveIgnores: 0, suppressUntil: Date.now() + BACKOFF_MS });
  else save({ consecutiveIgnores: ignores });
}

export function recordAdeAccept() {
  save({ consecutiveIgnores: 0, suppressUntil: 0 });
}

export function recordAdeDismissal() {
  save({ dismissals: state.dismissals + 1 });
}

/** "Don't ask" is offered once the user has closed the pill a couple of times. */
export function canOfferAdeMute(): boolean {
  return state.dismissals >= 2;
}
