// The life of one plugin frame: create, hand over the private channel, watch, remove.

import {
  connectMessage, createHostEndpoint, isReadyMessage, TIMEOUTS,
  type HostEndpoint, type HostEndpointOptions,
} from '@9hub/plugin-sdk/v2';

/** Why a frame was removed, other than 9hub closing it. */
export type StopReason = 'reloaded' | 'navigated' | 'unresponsive' | 'timeout' | 'keyboard';

export interface FrameOptions {
  window: Window;
  container: HTMLElement;
  src: string;
  title: string;
  /** Read when the frame connects, so that `init` carries what is current then. */
  endpoint: () => Omit<HostEndpointOptions, 'port' | 'onUnresponsive'>;
  onStopped?: (reason: StopReason) => void;
  startMs?: number;
}

export interface PluginFrame {
  readonly element: HTMLIFrameElement;
  readonly closed: boolean;
  /** Resolves once the plugin has registered its handlers; rejects if the frame goes first. */
  readonly ready: Promise<HostEndpoint>;
  endpoint(): HostEndpoint | undefined;
  close(): void;
}

export function openFrame(options: FrameOptions): PluginFrame {
  const { window: host, container } = options;
  const element = container.ownerDocument.createElement('iframe');
  let endpoint: HostEndpoint | undefined;
  let closed = false;
  let loads = 0;
  let resolve!: (value: HostEndpoint) => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<HostEndpoint>((ok, fail) => { resolve = ok; reject = fail; });
  ready.catch(() => {});

  function close(reason?: StopReason) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    host.removeEventListener('message', receive);
    element.removeEventListener('load', loaded);
    endpoint?.close();
    element.remove();
    reject(new Error(reason === 'timeout' ? 'The plugin did not start' : 'The plugin frame was closed'));
    if (reason) options.onStopped?.(reason);
  }

  function receive(event: MessageEvent) {
    // A sandboxed frame has the origin "null"; the window reference says which one it is.
    if (event.source !== element.contentWindow || event.origin !== 'null' || !isReadyMessage(event.data)) return;
    // A second "ready" means the frame reloaded.
    if (endpoint) return close('reloaded');
    clearTimeout(timer);
    const channel = new MessageChannel();
    element.contentWindow!.postMessage(connectMessage, '*', [channel.port2]);
    const created = createHostEndpoint({
      ...options.endpoint(), port: channel.port1, onUnresponsive: () => close('unresponsive'),
    });
    endpoint = created;
    // `started` also rejects when we close the frame ourselves, which `close` already handles.
    created.started.then(() => resolve(created), () => close('timeout'));
  }

  // A second load means the frame went somewhere else. This does not see a location.replace made
  // before the first load: that one load is then the new page's. What limits it: 9hub's frame-src
  // keeps the frame on plugin files, the private port dies with the old page, and a frame that stops
  // answering pings or never says "ready" is removed.
  function loaded() { if (++loads > 1) close('navigated'); }

  const timer = setTimeout(() => close('timeout'), options.startMs ?? TIMEOUTS.startMs);
  // Both before the frame is in the page, so that it never runs without them.
  element.setAttribute('sandbox', 'allow-scripts');
  element.setAttribute('referrerpolicy', 'no-referrer');
  element.setAttribute('data-plugin-frame', '');
  element.title = options.title;
  element.style.cssText = 'display:block;width:100%;height:100%;border:0';
  element.src = options.src;
  host.addEventListener('message', receive);
  element.addEventListener('load', loaded);
  container.appendChild(element);

  return {
    element,
    get closed() { return closed; },
    ready,
    endpoint: () => endpoint,
    close: () => close(),
  };
}
