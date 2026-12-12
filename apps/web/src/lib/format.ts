export function parseJsonArray<T>(raw: string, fallback: T[] = []): T[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

export function extractWikilinks(md = ''): string[] {
  const matches = Array.from(md.matchAll(/\[\[([^\]]+)\]\]/g));
  return Array.from(new Set(matches.map((m) => m[1].trim())));
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeShort(ts?: string | null, nowMs = Date.now()): string {
  if (!ts) return '';
  // SQLite datetime('now') returns UTC "YYYY-MM-DD HH:MM:SS" without a trailing Z
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ts.trim())
    ? `${ts.trim().replace(' ', 'T')}Z`
    : ts.trim();
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  try {
    return new Date(parsed).toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return `${diffDay}d`;
  }
}
