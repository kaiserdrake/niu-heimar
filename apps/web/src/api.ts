import type { RoutingConfig, RoutingProblem } from './types';
import { notifyPairingRequired } from './lib/pairing';

// Keep validation with the exact routing snapshot that the hub returned.
let routingProblems = new WeakMap<RoutingConfig, RoutingProblem[]>();

export function getRoutingProblems(routing: RoutingConfig): RoutingProblem[] | undefined {
  return routingProblems.get(routing);
}

/** Reads a File as raw base64 (no data: prefix), as expected by POST /api/attachments. */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export class HubHttpError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly conflictWith?: string,
    readonly status?: number,
    readonly missing?: string[],
    readonly requestIds?: string[]
  ) {
    super(message);
  }
}

export async function hubFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const body = (await res.text()).trim();
    if (body) {
      let code: string | undefined;
      let conflictWith: string | undefined;
      let missing: string[] | undefined;
      let requestIds: string[] | undefined;
      if (res.status === 401) {
        try {
          const parsed = JSON.parse(body) as { code?: unknown };
          if (parsed?.code === 'pairing_required') {
            code = 'pairing_required';
            notifyPairingRequired();
          }
        } catch {
          // Some endpoints return plain text.
        }
      } else if (res.status === 400 || res.status === 409) {
        try {
          const conflict = JSON.parse(body);
          const value = conflict?.code ?? conflict?.error;
          if (typeof value === 'string') code = value;
          if (typeof conflict?.with === 'string') conflictWith = conflict.with;
          if (Array.isArray(conflict?.missing)) {
            missing = conflict.missing.filter((v: unknown): v is string => typeof v === 'string');
          }
          if (Array.isArray(conflict?.requestIds)) {
            requestIds = conflict.requestIds.filter((v: unknown): v is string => typeof v === 'string');
          }
        } catch {
          // Some endpoints return plain text.
        }
      }
      throw new HubHttpError(extractErrorText(body), code, conflictWith, res.status, missing, requestIds);
    }
    if (res.status >= 500) {
      throw new Error(`HTTP ${res.status} (Hub restarted or dropped the connection mid-request)`);
    }
    throw new Error(`HTTP ${res.status}`);
  }
  const result = await res.json() as T;
  const pathname = url.split('?')[0];
  if (pathname === '/api/routing') {
    const response = result as { routing?: RoutingConfig; problems?: RoutingProblem[] } | null;
    if (response?.routing && Array.isArray(response.problems)) {
      routingProblems.set(response.routing, response.problems);
    }
  } else if ((pathname === '/api/providers' || pathname.startsWith('/api/providers/'))
    && init?.method && init.method !== 'GET') {
    routingProblems = new WeakMap();
  }
  return result;
}

/** Hub error bodies are usually JSON (`{"error": "..."}` or `{"message": "..."}`); surface just the text. */
function extractErrorText(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown; output?: unknown };
    // Fastify's own error bodies put only the status text in `error`; the reason is in `message`.
    const fields =
      'statusCode' in parsed
        ? [parsed.message, parsed.error, parsed.output]
        : [parsed.error, parsed.message, parsed.output];
    for (const v of fields) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  } catch {
    // not JSON
  }
  return body;
}

/** Human-readable message for anything thrown. */
export function errorMessage(err: unknown): string {
  if (err instanceof HubHttpError && err.message === 'invalid-default-model') {
    return 'Choose a known, enabled model as the provider default.';
  }
  return err instanceof Error ? err.message : String(err);
}
