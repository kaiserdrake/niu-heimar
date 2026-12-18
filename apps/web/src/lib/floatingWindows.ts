import { useSyncExternalStore } from 'react';

// ---------------------------------------------------------------------------
// Namespaced window keys
// ---------------------------------------------------------------------------

export const noteWindowKey = (id: string) => `note:${id}`;
export const pluginWindowKey = (pluginId: string, windowId: string) => `plugin:${pluginId}:${windowId}`;

// ---------------------------------------------------------------------------
// Unified Z-Stack Allocator
// ---------------------------------------------------------------------------

let stack: string[] = [];
const stackListeners = new Set<() => void>();

function emitStack(): void {
  for (const l of stackListeners) l();
}

export function raiseFloatingWindow(key: string): void {
  if (stack[stack.length - 1] === key) return;
  stack = [...stack.filter((x) => x !== key), key];
  emitStack();
}

export function removeFloatingWindow(key: string): void {
  if (!stack.includes(key)) return;
  stack = stack.filter((x) => x !== key);
  emitStack();
}

export function getWindowZOffset(key: string): number {
  return stack.indexOf(key) + 1;
}

export function getFloatingWindowStack(): readonly string[] {
  return stack;
}

export function useFloatingWindowStack(): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      stackListeners.add(l);
      return () => stackListeners.delete(l);
    },
    () => stack
  );
}

// ---------------------------------------------------------------------------
// Shared Collapsed Dock Portal Host & Chronological Order
// ---------------------------------------------------------------------------

let dockElement: HTMLElement | null = null;
const dockElListeners = new Set<() => void>();

export function registerDockElement(el: HTMLElement | null): void {
  if (dockElement === el) return;
  dockElement = el;
  for (const l of dockElListeners) l();
}

export function useFloatingDock(): HTMLElement | null {
  return useSyncExternalStore(
    (l) => {
      dockElListeners.add(l);
      return () => dockElListeners.delete(l);
    },
    () => dockElement
  );
}

let dockOrder: string[] = [];
const dockOrderListeners = new Set<() => void>();

function emitDockOrder(): void {
  for (const l of dockOrderListeners) l();
}

export function registerDockEntry(key: string): void {
  if (dockOrder.includes(key)) return;
  dockOrder = [...dockOrder, key];
  emitDockOrder();
}

export function unregisterDockEntry(key: string): void {
  if (!dockOrder.includes(key)) return;
  dockOrder = dockOrder.filter((x) => x !== key);
  emitDockOrder();
}

export function getDockOrder(key: string): number {
  const idx = dockOrder.indexOf(key);
  return idx >= 0 ? idx : dockOrder.length;
}

export function useFloatingDockOrder(): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      dockOrderListeners.add(l);
      return () => dockOrderListeners.delete(l);
    },
    () => dockOrder
  );
}

// ---------------------------------------------------------------------------
// Unified Focus-Return Memory
// ---------------------------------------------------------------------------

const outsideFocus: HTMLElement[] = [];
let focusTrackingCount = 0;

export function inFloatingWindow(el: Element | null): boolean {
  return Boolean(el?.closest('[data-floating-window], [data-note-window]'));
}

export function rememberOutsideFocus(el: EventTarget | null): void {
  if (typeof HTMLElement === 'undefined' || typeof document === 'undefined') return;
  if (!(el instanceof HTMLElement) || el === document.body || inFloatingWindow(el)) return;
  const at = outsideFocus.indexOf(el);
  if (at >= 0) outsideFocus.splice(at, 1);
  outsideFocus.push(el);
  if (outsideFocus.length > 8) outsideFocus.shift();
}

export function restoreOutsideFocus(): void {
  if (typeof document === 'undefined') return;
  for (let i = outsideFocus.length - 1; i >= 0; i--) {
    const el = outsideFocus[i];
    if (el.isConnected && el.getClientRects().length > 0) {
      el.focus({ preventScroll: true });
      if (document.activeElement === el) return;
    }
  }
  (document.activeElement as HTMLElement | null)?.blur();
}

function handleFocusIn(e: FocusEvent): void {
  rememberOutsideFocus(e.target);
}

/** Ref-counted global focusin tracker so floating layers share one listener. */
export function ensureFocusTracking(): () => void {
  if (typeof document === 'undefined') return () => {};
  if (focusTrackingCount === 0) {
    rememberOutsideFocus(document.activeElement);
    document.addEventListener('focusin', handleFocusIn);
  }
  focusTrackingCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    focusTrackingCount = Math.max(0, focusTrackingCount - 1);
    if (focusTrackingCount === 0) {
      document.removeEventListener('focusin', handleFocusIn);
    }
  };
}

// ---------------------------------------------------------------------------
// Unified Double-Escape Minimizer Registry
// ---------------------------------------------------------------------------

const minimizeAllHandlers = new Map<string, () => boolean>();

export function registerMinimizeAllHandler(id: string, handler: () => boolean): () => void {
  minimizeAllHandlers.set(id, handler);
  return () => {
    if (minimizeAllHandlers.get(id) === handler) {
      minimizeAllHandlers.delete(id);
    }
  };
}

/** Minimizes all visible floating windows across all registered layers. Returns true if any minimized. */
export function requestMinimizeVisibleWindows(): boolean {
  let minimizedAny = false;
  for (const handler of minimizeAllHandlers.values()) {
    if (handler()) minimizedAny = true;
  }
  return minimizedAny;
}
