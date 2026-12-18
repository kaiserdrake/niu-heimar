export const MAX_HISTORY_STEPS = 50;

export interface HistoryState<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
}

export function createHistory<T>(initial: T): HistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushHistory<T>(
  state: HistoryState<T>,
  next: T,
  maxSteps = MAX_HISTORY_STEPS,
): HistoryState<T> {
  const past = [...state.past, state.present];
  const trimmed = past.length > maxSteps ? past.slice(past.length - maxSteps) : past;
  return {
    past: trimmed,
    present: next,
    future: [],
  };
}

export function undoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  const past = state.past.slice(0, -1);
  return {
    past,
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function redoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.future.length === 0) return state;
  const [next, ...future] = state.future;
  return {
    past: [...state.past, state.present],
    present: next,
    future,
  };
}

export function canUndo<T>(state: HistoryState<T>): boolean {
  return state.past.length > 0;
}

export function canRedo<T>(state: HistoryState<T>): boolean {
  return state.future.length > 0;
}
