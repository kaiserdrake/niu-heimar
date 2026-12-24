// Stand-ins for what the frame manager touches of the browser. Shared by the frame tests.

import { readyMessage } from '@9hub/plugin-sdk/v2';

export function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    key: (i: number) => [...values.keys()][i] ?? null,
    get length() { return values.size; },
  };
}

export function page() {
  const frames: any[] = [];
  const listeners = new Map<string, Set<(event: any) => void>>();
  const window = {
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: (element: any) => ({ overflowX: 'visible', overflowY: 'visible', position: 'static', ...element.style }),
    addEventListener: (type: string, fn: any) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: any) => void listeners.get(type)?.delete(fn),
  };
  const document: any = { activeElement: null, visibilityState: 'visible' };
  function createElement(tag: string) {
    const element: any = {
      tag, tagName: tag.toUpperCase(), ownerDocument: document, style: {}, attributes: {}, isConnected: true,
      listeners: {} as Record<string, () => void>, children: [] as any[], rect: { left: 0, top: 0, right: 300, bottom: 120 },
      getBoundingClientRect: () => element.rect,
      // As the page's own call; a frame taking the keyboard only changes `activeElement`.
      focus: () => { document.activeElement = element; },
      setAttribute: (name: string, value: string) => { element.attributes[name] = value; },
      addEventListener: (type: string, fn: () => void) => { element.listeners[type] = fn; }, removeEventListener() {},
      appendChild: (child: any) => { child.container = element; element.children.push(child); },
      remove: () => { element.isConnected = false; },
      contentWindow: { postMessage: (_: unknown, __: string, ports: MessagePort[]) => { element.port = ports[0]; } },
    };
    if (tag === 'iframe') frames.push(element);
    return element;
  }
  document.createElement = createElement;
  document.body = createElement('body');
  const send = (type: string, event: any) => listeners.get(type)?.forEach(fn => fn(event));
  /** 9hub's cover over a frame. */
  const cover = (element: any) => element.container.children.find((child: any) => child.isConnected
    && child.attributes['data-plugin-cover'] !== undefined);
  /** The user presses the mouse in a frame: all the page sees is the pointer reaching its cover. */
  const enter = (element: any) => {
    send('pointerover', { target: cover(element), pointerType: 'mouse' });
    document.activeElement = element;
    send('blur', { target: window });
  };
  const ready = (element: any) => send('message', { source: element.contentWindow, origin: 'null', data: readyMessage });
  return { window, document, frames, ready, send, enter, cover, container: () => createElement('div') };
}
