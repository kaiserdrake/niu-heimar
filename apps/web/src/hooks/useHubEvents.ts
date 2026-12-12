import { useEffect, useRef, useState } from 'react';

export type HubConnectionStatus = 'connecting' | 'open' | 'reconnecting';

export type HubEventHandler = (event: string, payload: Record<string, unknown>) => void;

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 10000;

/**
 * Persistent subscription to the Hub's /ws/events stream.
 *
 * - Reconnects with exponential backoff (1s → 10s).
 * - `onReconnect` fires after every successful reconnect (not the first connect), so callers can
 *   refetch state that changed while events were missed.
 * - Handlers are read through refs, so they always see the latest render's state (no stale closures).
 */
export function useHubEvents(onEvent: HubEventHandler, onReconnect?: () => void): HubConnectionStatus {
  const [status, setStatus] = useState<HubConnectionStatus>('connecting');
  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);
  onEventRef.current = onEvent;
  onReconnectRef.current = onReconnect;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let disposed = false;
    let hasConnected = false;
    let retryMs = MIN_RETRY_MS;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);

      ws.onopen = () => {
        retryMs = MIN_RETRY_MS;
        setStatus('open');
        if (hasConnected) onReconnectRef.current?.();
        hasConnected = true;
      };

      ws.onmessage = (ev) => {
        let msg: { event?: string; payload?: Record<string, unknown> };
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return; // ignore malformed frames
        }
        if (msg.event) onEventRef.current(msg.event, msg.payload || {});
      };

      ws.onclose = () => {
        if (disposed) return;
        setStatus('reconnecting');
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  return status;
}
