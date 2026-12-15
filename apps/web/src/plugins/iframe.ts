import type { Capability } from '@9hub/plugin-sdk';

export function panelSite(raw: string, hub: string, storage = false) {
  try {
    const url = new URL(raw);
    const hostname = (u: URL) => u.hostname.replace(/\.+$/, '');
    if (!/^https?:\/\//i.test(raw) || !hostname(url) || url.username || url.password ||
        hostname(url) === hostname(new URL(hub))) return null;
    // Without allow-same-origin the frame has an opaque origin, which messages report as 'null'.
    // The window identity check in panelAlert is what ties a message to this frame.
    return { url: url.href, origin: url.origin, eventOrigin: storage ? url.origin : 'null',
      sandbox: 'allow-scripts allow-forms allow-popups' + (storage ? ' allow-same-origin' : '') };
  } catch { return null; }
}

export function panelAlert(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, frame: Window | null,
  origin: string, capabilities: readonly Capability[]): string | null | undefined {
  if (!frame || event.source !== frame || event.origin !== origin || !capabilities.includes('panels:alert')) return;
  const data = event.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  if (data.type === 'niu:clear-alert' && Object.keys(data).length === 1) return null;
  if (data.type === 'niu:title-alert' && Object.keys(data).length === 2 &&
      typeof data.title === 'string' && data.title.trim()) return data.title.trim();
}
