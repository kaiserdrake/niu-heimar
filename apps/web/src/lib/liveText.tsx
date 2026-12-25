/**
 * Ages and elapsed times. A component that shows one re-renders only when the shown text changes,
 * so the clock never redraws its parents.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

/** One shared one-second timer, running only while something is shown. */
export function subscribeClock(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}

export function useLiveText(read: () => string): string {
  return useSyncExternalStore(subscribeClock, read, read);
}

export function LiveText({ read }: { read: () => string }) {
  return <>{useLiveText(read)}</>;
}

/** Time until the next of `stamps` becomes `lifetimeMs` old, if any still has to. */
export function msUntilExpiry(stamps: number[], lifetimeMs: number, now: number): number | undefined {
  const waits = stamps.map((at) => at + lifetimeMs - now).filter((wait) => wait > 0);
  return waits.length ? Math.min(...waits) : undefined;
}

/** Re-renders the caller once as each of the stamps expires. */
export function useRerenderOnExpiry(stamps: Record<string, number>, lifetimeMs: number): void {
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    const wait = msUntilExpiry(Object.values(stamps), lifetimeMs, Date.now());
    if (wait === undefined) return;
    const id = setTimeout(() => setExpired((n) => n + 1), wait);
    return () => clearTimeout(id);
  }, [stamps, lifetimeMs, expired]);
}
