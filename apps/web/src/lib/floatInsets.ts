import { useSyncExternalStore, type RefCallback } from 'react';

/**
 * Widths of the app's side bars, so a maximized floating window can fit between them.
 * A bar joins by taking `floatInsetRef.left` or `floatInsetRef.right` as its ref.
 */
type Side = 'left' | 'right';

const widths: Record<Side, number> = { left: 0, right: 0 };
const listeners = new Set<() => void>();

function set(side: Side, width: number) {
  if (widths[side] === width) return;
  widths[side] = width;
  listeners.forEach(listener => listener());
}

function inset(side: Side): RefCallback<HTMLElement> {
  let observer: ResizeObserver | undefined;
  return element => {
    observer?.disconnect();
    if (!element) return set(side, 0);
    // offsetWidth is already in the zoom-independent pixels that window geometry uses.
    observer = new ResizeObserver(() => set(side, element.offsetWidth));
    observer.observe(element);
    set(side, element.offsetWidth);
  };
}

export const floatInsetRef = { left: inset('left'), right: inset('right') };

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useFloatInsets(): Record<Side, number> {
  const left = useSyncExternalStore(subscribe, () => widths.left);
  const right = useSyncExternalStore(subscribe, () => widths.right);
  return { left, right };
}
