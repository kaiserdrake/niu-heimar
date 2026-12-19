import { useSyncExternalStore } from 'react';

export type PairingStatus = 'loading' | 'required' | 'paired' | 'error';

export interface PairingState {
  status: PairingStatus;
  error: string | null;
  retryAfter: number | null;
}

export interface RedeemResult {
  ok: boolean;
  error?: string;
  retryAfter?: number;
}

let snapshot: PairingState = {
  status: 'loading',
  error: null,
  retryAfter: null,
};

const listeners = new Set<() => void>();

function setState(next: PairingState): void {
  snapshot = next;
  listeners.forEach((l) => l());
}

export function getPairingState(): PairingState {
  return snapshot;
}

export function usePairing(): PairingState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot
  );
}

function parseRetryAfter(value: unknown, header: string | null): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.ceil(value);
  }
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds);
    }
  }
  return undefined;
}

export async function refreshPairing(): Promise<void> {
  if (snapshot.status !== 'loading') {
    setState({ status: 'loading', error: null, retryAfter: null });
  }
  try {
    const res = await fetch('/api/pair/status', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { required?: boolean; paired?: boolean };
    if (data.required && !data.paired) {
      setState({ status: 'required', error: null, retryAfter: null });
    } else {
      setState({ status: 'paired', error: null, retryAfter: null });
    }
  } catch (err) {
    setState({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      retryAfter: null,
    });
  }
}

export async function redeemPairingCode(code: string, label?: string): Promise<RedeemResult> {
  const trimmedLabel = label?.trim();
  const payload = trimmedLabel ? { code, label: trimmedLabel } : { code };
  try {
    const res = await fetch('/api/pair/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setState({ status: 'paired', error: null, retryAfter: null });
      return { ok: true };
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      retryAfter?: number;
    };
    const error = data.error || data.message || `HTTP ${res.status}`;
    const retryAfter = parseRetryAfter(data.retryAfter, res.headers.get('Retry-After'));
    setState({
      status: 'required',
      error,
      retryAfter: retryAfter ?? null,
    });
    return retryAfter !== undefined ? { ok: false, error, retryAfter } : { ok: false, error };
  } catch {
    const error = 'Cannot reach the hub';
    setState({ status: 'required', error, retryAfter: null });
    return { ok: false, error };
  }
}

export function notifyPairingRequired(): void {
  if (snapshot.status === 'required') return;
  setState({ status: 'required', error: null, retryAfter: null });
}

void refreshPairing();
