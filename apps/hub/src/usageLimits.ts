import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { codexRequest } from './codexRpc.js';
import { buildHcEnv } from './herdr.js';
import type { ProviderId, ProviderQuotaLimit, ProviderUsageLimitSnapshot } from './types.js';

const execFileAsync = promisify(execFile);

export function estimateTokens(text: string): number {
  const trimmed = (text || '').trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

function severityFromUsedPct(usedPct: number): 'normal' | 'warning' | 'critical' {
  if (usedPct >= 90) return 'critical';
  if (usedPct >= 75) return 'warning';
  return 'normal';
}

async function fetchClaudeUsageLimits(): Promise<ProviderUsageLimitSnapshot> {
  const checkedAt = new Date().toISOString();
  const credPath = path.join(os.homedir(), '.claude', '.credentials.json');
  if (!fs.existsSync(credPath)) {
    return {
      provider: 'claude',
      displayName: 'Claude Code',
      available: false,
      limits: [],
      error: 'Not signed in (~/.claude/.credentials.json not found)',
      checkedAt,
    };
  }

  let accessToken = '';
  let planLabel = 'Claude Code';
  try {
    const raw = JSON.parse(fs.readFileSync(credPath, 'utf8')) as {
      claudeAiOauth?: { accessToken?: string; subscriptionType?: string };
    };
    accessToken = raw.claudeAiOauth?.accessToken || '';
    const sub = raw.claudeAiOauth?.subscriptionType;
    if (sub) {
      planLabel = `Claude ${sub.charAt(0).toUpperCase()}${sub.slice(1)}`;
    }
  } catch {
    return {
      provider: 'claude',
      displayName: 'Claude Code',
      available: false,
      limits: [],
      error: 'Could not read ~/.claude/.credentials.json',
      checkedAt,
    };
  }

  if (!accessToken) {
    return {
      provider: 'claude',
      displayName: 'Claude Code',
      available: false,
      limits: [],
      error: 'No OAuth token found in ~/.claude/.credentials.json',
      checkedAt,
    };
  }

  try {
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
        'User-Agent': 'claude-code/2.1.0',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return {
        provider: 'claude',
        displayName: 'Claude Code',
        planLabel,
        available: false,
        limits: [],
        error: `Anthropic usage endpoint returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    const data = (await res.json()) as {
      five_hour?: { utilization?: number; utilization_precise?: number; resets_at?: string | null } | null;
      seven_day?: { utilization?: number; utilization_precise?: number; resets_at?: string | null } | null;
      seven_day_sonnet?: { utilization?: number; utilization_precise?: number; resets_at?: string | null } | null;
      seven_day_opus?: { utilization?: number; utilization_precise?: number; resets_at?: string | null } | null;
      extra_usage?: {
        is_enabled?: boolean;
        monthly_limit?: number | null;
        used_credits?: number | null;
        utilization?: number | null;
      } | null;
    };

    const limits: ProviderQuotaLimit[] = [];

    if (data.five_hour && typeof data.five_hour.utilization === 'number') {
      const usedPct = Math.round((data.five_hour.utilization_precise ?? data.five_hour.utilization) * 10) / 10;
      limits.push({
        id: 'claude-5h',
        label: '5-Hour Limit',
        window: '5h',
        usedPct,
        remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
        resetsAt: data.five_hour.resets_at || null,
        severity: severityFromUsedPct(usedPct),
      });
    }

    if (data.seven_day && typeof data.seven_day.utilization === 'number') {
      const usedPct = Math.round((data.seven_day.utilization_precise ?? data.seven_day.utilization) * 10) / 10;
      limits.push({
        id: 'claude-7d',
        label: 'Weekly Limit (7-Day)',
        window: 'weekly',
        usedPct,
        remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
        resetsAt: data.seven_day.resets_at || null,
        severity: severityFromUsedPct(usedPct),
      });
    }

    if (data.seven_day_sonnet && typeof data.seven_day_sonnet.utilization === 'number') {
      const usedPct =
        Math.round((data.seven_day_sonnet.utilization_precise ?? data.seven_day_sonnet.utilization) * 10) / 10;
      limits.push({
        id: 'claude-7d-sonnet',
        label: 'Sonnet Weekly Limit',
        window: 'weekly',
        usedPct,
        remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
        resetsAt: data.seven_day_sonnet.resets_at || null,
        severity: severityFromUsedPct(usedPct),
      });
    }

    if (data.seven_day_opus && typeof data.seven_day_opus.utilization === 'number') {
      const usedPct =
        Math.round((data.seven_day_opus.utilization_precise ?? data.seven_day_opus.utilization) * 10) / 10;
      limits.push({
        id: 'claude-7d-opus',
        label: 'Opus Weekly Limit',
        window: 'weekly',
        usedPct,
        remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
        resetsAt: data.seven_day_opus.resets_at || null,
        severity: severityFromUsedPct(usedPct),
      });
    }

    if (data.extra_usage) {
      const hasMonthlyLimit =
        typeof data.extra_usage.monthly_limit === 'number' && data.extra_usage.monthly_limit > 0;
      const usedPct =
        typeof data.extra_usage.utilization === 'number'
          ? Math.round(data.extra_usage.utilization * 10) / 10
          : hasMonthlyLimit && typeof data.extra_usage.used_credits === 'number'
            ? Math.round((data.extra_usage.used_credits / data.extra_usage.monthly_limit!) * 1000) / 10
            : 0;
      limits.push({
        id: 'claude-monthly-extra',
        label: 'Monthly Extra Limit',
        window: 'monthly',
        usedPct,
        remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
        resetsAt: null,
        severity: data.extra_usage.is_enabled ? severityFromUsedPct(usedPct) : 'normal',
        note: data.extra_usage.is_enabled
          ? hasMonthlyLimit
            ? `${data.extra_usage.used_credits ?? 0} / ${data.extra_usage.monthly_limit} credits`
            : 'Enabled'
          : 'Disabled (using included plan limits)',
      });
    }

    return {
      provider: 'claude',
      displayName: 'Claude Code',
      planLabel,
      available: true,
      limits,
      checkedAt,
    };
  } catch (err: unknown) {
    return {
      provider: 'claude',
      displayName: 'Claude Code',
      planLabel,
      available: false,
      limits: [],
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  }
}

async function fetchAgyUsageLimits(): Promise<ProviderUsageLimitSnapshot> {
  const checkedAt = new Date().toISOString();
  try {
    const { stdout } = await execFileAsync('agy', ['usage', '--json'], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      env: buildHcEnv(),
    });
    const parsed = JSON.parse(stdout) as {
      command?: {
        data?: {
          groups?: Array<{
            name?: string;
            buckets?: Array<{
              id?: string;
              name?: string;
              description?: string;
              window?: string;
              remaining_fraction?: number;
              reset_time?: string;
            }>;
          }>;
        };
      };
    };

    const groups = parsed.command?.data?.groups || [];
    const limits: ProviderQuotaLimit[] = [];
    // Match the other providers: the 5-hour window comes before the weekly one inside each group.
    const windowRank = (w?: string) => (w === '5h' ? 0 : w === 'weekly' ? 1 : 2);
    for (const g of groups) {
      const groupPrefix = g.name || 'Gemini';
      const buckets = [...(g.buckets || [])].sort((a, b) => windowRank(a.window) - windowRank(b.window));
      for (const b of buckets) {
        const remFrac = typeof b.remaining_fraction === 'number' ? Math.max(0, Math.min(1, b.remaining_fraction)) : 1;
        const remainingPct = Math.round(remFrac * 1000) / 10;
        const usedPct = Math.max(0, Math.round((100 - remainingPct) * 10) / 10);
        const winLabel = b.window === '5h' ? '5-Hour Limit' : b.window === 'weekly' ? 'Weekly Limit' : b.name || 'Limit';
        limits.push({
          id: b.id || `${groupPrefix}-${b.window || 'limit'}`,
          label: `${groupPrefix} · ${winLabel}`,
          window: b.window === '5h' ? '5h' : b.window === 'weekly' ? 'weekly' : 'other',
          usedPct,
          remainingPct,
          resetsAt: b.reset_time || null,
          severity: severityFromUsedPct(usedPct),
          note: b.description,
        });
      }
    }

    return {
      provider: 'gemini-neon',
      displayName: 'Antigravity / Gemini',
      planLabel: 'Antigravity Quota',
      available: limits.length > 0,
      limits,
      checkedAt,
    };
  } catch (err: unknown) {
    return {
      provider: 'gemini-neon',
      displayName: 'Antigravity / Gemini',
      available: false,
      limits: [],
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  }
}

type CodexRateWindow = { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null } | null;

type CodexRateLimits = {
  rateLimits?: { primary?: CodexRateWindow; secondary?: CodexRateWindow; planType?: string | null };
};

function codexLimit(window: CodexRateWindow | undefined): ProviderQuotaLimit | null {
  if (!window || typeof window.usedPercent !== 'number') return null;
  const usedPct = Math.round(window.usedPercent * 10) / 10;
  const mins = window.windowDurationMins;
  const kind = mins === 300 ? '5h' : mins === 10080 ? 'weekly' : 'other';
  return {
    id: `codex-${mins ?? 'limit'}`,
    label: kind === '5h' ? '5-Hour Limit' : kind === 'weekly' ? 'Weekly Limit (7-Day)' : 'Usage Limit',
    window: kind,
    usedPct,
    remainingPct: Math.max(0, Math.round((100 - usedPct) * 10) / 10),
    resetsAt: window.resetsAt ? new Date(window.resetsAt * 1000).toISOString() : null,
    severity: severityFromUsedPct(usedPct),
  };
}

async function fetchCodexUsageLimits(): Promise<ProviderUsageLimitSnapshot> {
  const checkedAt = new Date().toISOString();
  try {
    const { rateLimits } = await codexRequest<CodexRateLimits>('account/rateLimits/read');
    const limits = [codexLimit(rateLimits?.primary), codexLimit(rateLimits?.secondary)].filter(
      (l): l is ProviderQuotaLimit => l !== null
    );
    const plan = rateLimits?.planType;
    return {
      provider: 'codex',
      displayName: 'Codex CLI',
      planLabel: plan ? `Codex ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : 'Codex CLI',
      available: limits.length > 0,
      limits,
      error: limits.length > 0 ? undefined : 'Codex reported no rate limits',
      checkedAt,
    };
  } catch (err: unknown) {
    return {
      provider: 'codex',
      displayName: 'Codex CLI',
      available: false,
      limits: [],
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  }
}

async function fetchOpenCodeSummary(): Promise<ProviderUsageLimitSnapshot> {
  const checkedAt = new Date().toISOString();
  try {
    const ocCandidate = path.join(os.homedir(), '.opencode/bin/opencode');
    const ocBin = fs.existsSync(ocCandidate) ? ocCandidate : 'opencode';
    const { stdout } = await execFileAsync(ocBin, ['stats', '--days', '30'], {
      timeout: 8_000,
      maxBuffer: 1024 * 1024,
      env: buildHcEnv(),
    });
    const pick = (label: string) => {
      const re = new RegExp(`│\\s*${label}\\s+([^│]+)│`, 'i');
      const m = re.exec(stdout);
      return m ? m[1].trim() : '';
    };
    const sessions = pick('Sessions');
    const messages = pick('Messages');
    const input = pick('Input');
    const output = pick('Output');
    return {
      provider: 'opencode',
      displayName: 'OpenCode',
      planLabel: 'Free / BYOK Models',
      available: true,
      limits: [],
      note: `30d CLI stats: ${sessions || '0'} sessions · ${messages || '0'} messages · In ${input || '0'} / Out ${output || '0'}`,
      checkedAt,
    };
  } catch {
    return {
      provider: 'opencode',
      displayName: 'OpenCode',
      planLabel: 'Free / BYOK Models',
      available: false,
      limits: [],
      error: 'OpenCode CLI not reachable',
      checkedAt,
    };
  }
}

// A poll timestamp is not a measurement timestamp. Never extend a window on retry.
function currentClaude(snapshot: ProviderUsageLimitSnapshot, now: number): ProviderUsageLimitSnapshot {
  const checked = Date.parse(snapshot.checkedAt);
  const limits = snapshot.available && Array.isArray(snapshot.limits) ? snapshot.limits.filter(limit => {
    if (!Number.isFinite(limit?.usedPct) || !(checked <= now)) return false;
    const duration = limit.window === '5h' ? 5 * 3_600_000 : 7 * 86_400_000;
    const reset = Date.parse(limit.resetsAt ?? '');
    return now < (Number.isFinite(reset) ? reset : checked + duration);
  }) : [];
  return { ...snapshot, limits, available: limits.length > 0 };
}

function hasClaudeMeter(snapshot: ProviderUsageLimitSnapshot): boolean {
  return snapshot.limits.some(limit => limit.window === '5h' || limit.window === 'weekly');
}

export class UsageLimitsMonitor {
  onRefresh?: (snapshots: ProviderUsageLimitSnapshot[]) => void;
  private cache: { fetchedAt: number; snapshots: ProviderUsageLimitSnapshot[] } | null = null;
  private inflight: Promise<ProviderUsageLimitSnapshot[]> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly ttlMs = 2 * 60_000;
  private readonly cacheFile: string;

  constructor(stateDir?: string) {
    const rawDir = stateDir || process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide';
    const dir = rawDir.startsWith('~/') ? path.join(os.homedir(), rawDir.slice(2)) : rawDir;
    this.cacheFile = path.join(dir, 'usage-limits-cache.json');
    this.loadDiskCache();
  }

  private loadDiskCache(): void {
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')) as {
        fetchedAt?: number;
        snapshots?: ProviderUsageLimitSnapshot[];
      };
      if (typeof parsed.fetchedAt === 'number' && Array.isArray(parsed.snapshots) && parsed.snapshots.length > 0) {
        const snapshots = parsed.snapshots.map(s => s.provider === 'claude' ? { ...s, cached: true } : s);
        this.cache = { fetchedAt: parsed.fetchedAt, snapshots };
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private saveDiskCache(entry: { fetchedAt: number; snapshots: ProviderUsageLimitSnapshot[] }): void {
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true, mode: 0o700 });
      const temp = `${this.cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(entry), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, this.cacheFile);
    } catch {
      // Best-effort disk cache
    }
  }

  private refresh(): Promise<ProviderUsageLimitSnapshot[]> {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const [claude, ...others] = await Promise.all([
          fetchClaudeUsageLimits(),
          fetchAgyUsageLimits(),
          fetchOpenCodeSummary(),
          fetchCodexUsageLimits(),
        ]);
        const fetchedAt = Date.now();
        const fresh = currentClaude(claude, fetchedAt);
        let reading = fresh;
        // An empty or extra-credits-only response cannot populate the status bar.
        if (!hasClaudeMeter(fresh)) {
          const previous = this.cache?.snapshots.find(s => s.provider === 'claude');
          const fallback = previous && currentClaude(previous, fetchedAt);
          if (fallback && hasClaudeMeter(fallback)) {
            reading = { ...fallback, cached: true, error: fresh.error };
          }
        }
        const snapshots = [reading, ...others];
        const entry = { fetchedAt, snapshots };
        this.cache = entry;
        this.saveDiskCache(entry);
        this.onRefresh?.(snapshots);
        return snapshots;
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  startBackgroundPolling(intervalMs = 3 * 60_000): void {
    if (this.pollTimer) return;
    // Warm up immediately in the background on Hub start
    void this.refresh().catch(() => {});
    this.pollTimer = setInterval(() => {
      void this.refresh().catch(() => {});
    }, intervalMs);
    this.pollTimer.unref?.();
  }

  stopBackgroundPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async getLimits(forceRefresh = false): Promise<ProviderUsageLimitSnapshot[]> {
    if (forceRefresh) {
      return this.refresh();
    }
    if (this.cache) {
      // Stale-while-revalidate: return cached limits immediately, refresh in background if stale
      const now = Date.now();
      const stale = now - this.cache.fetchedAt >= this.ttlMs;
      if (stale) {
        void this.refresh().catch(() => {});
      }
      return this.cache.snapshots.map(s => {
        if (s.provider !== 'claude') return s;
        const current = currentClaude(s, now);
        return stale ? { ...current, cached: true } : current;
      });
    }
    return this.refresh();
  }
}

export function normalizeProviderGroup(provider: ProviderId): ProviderId {
  return provider;
}
