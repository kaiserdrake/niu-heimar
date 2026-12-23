/** Client for the session-scoped file endpoints. Unlike `hubFetch`, errors keep their status and body. */
import { readFileAsBase64 } from '../api';
import type { FileEntry, FileStatusEntry } from '../types';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Decoded bytes per request. A little under the hub's 48 MB so the JSON stays below its body limit. */
const MAX_BATCH_BYTES = 45 * 1024 * 1024;

export type ConflictChoice = 'replace' | 'rename' | 'skip';

export class FilesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly conflicts: string[] = []
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    // Only declare JSON when there is a body: Fastify rejects an empty JSON body (DELETE).
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      reason?: string;
      message?: string;
      conflicts?: string[];
    };
    throw new FilesApiError(
      res.status,
      data.reason || data.error || data.message || `HTTP ${res.status}`,
      data.conflicts
    );
  }
  return res.json() as Promise<T>;
}

const base = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/files`;

export const listDir = (sessionId: string, path: string) =>
  request<{ root: string; path: string; entries: FileEntry[]; truncated: boolean }>(
    `${base(sessionId)}?path=${encodeURIComponent(path)}`
  );

/** Saves one file through the browser; a refusal is thrown instead of being saved as the file. */
export async function downloadFile(sessionId: string, path: string, name: string): Promise<void> {
  const res = await fetch(`${base(sessionId)}/download?path=${encodeURIComponent(path)}`);
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers read the blob only after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const fileStatus = (sessionId: string) =>
  request<{ isRepo: boolean; repoRoot?: string; entries: FileStatusEntry[] }>(`${base(sessionId)}/status`);

export const makeDir = (sessionId: string, path: string) =>
  request<{ path: string }>(`${base(sessionId)}/mkdir`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });

export const renamePath = (sessionId: string, path: string, name: string) =>
  request<{ path: string; from: string }>(`${base(sessionId)}/rename`, {
    method: 'POST',
    body: JSON.stringify({ path, name }),
  });

export const deletePath = (sessionId: string, path: string) =>
  request<{ deleted: string; count: number }>(
    `${base(sessionId)}?path=${encodeURIComponent(path)}&recursive=1`,
    { method: 'DELETE' }
  );

/**
 * Uploads in size-capped batches. `resolveConflicts` is asked at most once; returning null cancels
 * what is left. Returns the number of files written.
 */
export async function uploadFiles(
  sessionId: string,
  dir: string,
  files: File[],
  knownNames: Set<string>,
  resolveConflicts: (names: string[]) => Promise<ConflictChoice | null>
): Promise<number> {
  let choice: ConflictChoice | null = null;
  const known = files.map((f) => f.name).filter((n) => knownNames.has(n));
  if (known.length > 0) {
    choice = await resolveConflicts(known);
    if (!choice) return 0;
  }

  const batches: File[][] = [];
  let size = 0;
  for (const file of files) {
    if (choice === 'skip' && knownNames.has(file.name)) continue;
    if (batches.length === 0 || size + file.size > MAX_BATCH_BYTES) {
      batches.push([]);
      size = 0;
    }
    batches[batches.length - 1].push(file);
    size += file.size;
  }

  let written = 0;
  for (const batch of batches) {
    let payload = await Promise.all(
      batch.map(async (f) => ({ name: f.name, dataBase64: await readFileAsBase64(f) }))
    );
    for (let attempt = 0; payload.length > 0; attempt++) {
      try {
        const res = await request<{ written: unknown[] }>(`${base(sessionId)}/upload`, {
          method: 'POST',
          body: JSON.stringify({
            dir,
            files: payload,
            onConflict: choice === 'replace' || choice === 'rename' ? choice : 'fail',
          }),
        });
        written += res.written.length;
        break;
      } catch (err) {
        // A name appeared that the listing didn't show.
        if (!(err instanceof FilesApiError) || err.conflicts.length === 0 || attempt > 1) throw err;
        choice ??= await resolveConflicts(err.conflicts);
        if (!choice) return written;
        if (choice === 'skip') {
          const names = new Set(err.conflicts);
          payload = payload.filter((f) => !names.has(f.name));
        }
      }
    }
  }
  return written;
}
