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
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export async function hubFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  if (!res.ok) {
    const body = (await res.text()).trim();
    if (body) {
      let code: string | undefined;
      if (res.status === 409) {
        try {
          const value = JSON.parse(body)?.code;
          if (typeof value === 'string') code = value;
        } catch {
          // Some endpoints return a plain-text conflict.
        }
      }
      throw new HubHttpError(extractErrorText(body), code);
    }
    if (res.status >= 500) {
      throw new Error(`HTTP ${res.status} (Hub restarted or dropped the connection mid-request)`);
    }
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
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
  return err instanceof Error ? err.message : String(err);
}
