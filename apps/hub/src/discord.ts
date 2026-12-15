import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './guard.js';
import type { ProviderUsageLimitSnapshot } from './types.js';

const channels = ['needs_you', 'limits', 'alerts'] as const;
type Channel = typeof channels[number];
type Window = { start: number; end: number; label: string };

export function quietWindow(label = ''): Window | undefined {
  if (!label) return;
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(label);
  if (match) {
    const [, h, m, H, M] = match.map(Number);
    const start = h * 60 + m, end = H * 60 + M;
    if (start !== end) return { start, end, label };
  }
  console.warn('Ignoring invalid DISCORD_QUIET_HOURS');
}

export function isQuiet(window: Window | undefined, date: Date) {
  if (!window) return false;
  const { start, end } = window;
  const minute = date.getHours() * 60 + date.getMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function validWebhook(value: string) {
  return /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+$/.test(value)
    && !['.', '..'].includes(value.split('/').at(-1)!);
}

export function nearQuota(s: ProviderUsageLimitSnapshot) {
  return s.available && s.limits.some(l => l.window !== 'monthly' && l.usedPct >= 95);
}

/** Inline code span that cannot be broken out of by the text itself. */
const code = (value: unknown, max: number) => '`' + clip(value, max).replace(/`/g, "'") + '`';

const clip = (value: unknown, max: number) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};

function duration(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
}

/** One line per limit window that is close to its cap, e.g. "5h 97% used, resets in 2h 10m". */
export function quotaDetail(s: ProviderUsageLimitSnapshot, nowMs = Date.now()) {
  const hot = s.limits.filter(l => l.window !== 'monthly' && l.usedPct >= 95);
  return hot.map(l => {
    const reset = l.resetsAt ? Date.parse(l.resetsAt) - nowMs : NaN;
    return `${l.label || l.window} ${Math.round(l.usedPct)}% used` + (reset > 0 ? `, resets in ${duration(reset)}` : '');
  }).join('; ');
}

export type BlockedAgent = {
  id: string; domain: string;
  /** Names are only sent for PERSONAL/EXTRAS unless DISCORD_WORK_DETAILS=1. */
  session?: string; project?: string; agent?: string; role?: string; provider?: string; prompt?: string;
};

export function createDiscord(dir: string, env = process.env, post = fetch, now = Date.now) {
  const window = quietWindow(env.DISCORD_QUIET_HOURS);
  const workDetails = env.DISCORD_WORK_DETAILS === '1';
  const delay = /^\d+$/.test(env.APPROVAL_ALERT_DELAY_SECS ?? '') ? Number(env.APPROVAL_ALERT_DELAY_SECS) : 60;
  const hooks = new Map<Channel, string>();
  for (const channel of channels) {
    const value = env['DISCORD_WEBHOOK_' + channel.toUpperCase()];
    if (value && validWebhook(value)) hooks.set(channel, value);
  }

  async function send(channel: Channel, content: string) {
    const url = hooks.get(channel);
    if (!url) return { ok: false, status: 0 };
    try {
      const response = await post(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: redactSecrets(content), allowed_mentions: { parse: [] } }),
      });
      return { ok: response.ok, status: response.status };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  // Only opaque episode keys and fixed status codes survive a restart.
  const file = path.join(dir, 'discord-held.json');
  const held = { needs_you: new Set<string>(), limits: new Set<string>(), alerts: new Set<string>() };
  const cap = 100;
  const notified = new Set<string>();
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data.notified)) {
      for (const key of data.notified.slice(-cap)) {
        if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) notified.add(key);
      }
    }
    for (const c of channels) {
      if (!Array.isArray(data[c])) continue;
      for (const key of data[c].slice(-cap)) {
        if (typeof key === 'string' && /^[\w-]{1,64}$/.test(key)) held[c].add(key);
      }
    }
  } catch { /* First launch or corrupt state. */ }

  function save() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const data = Object.fromEntries(channels.map(c => [c, [...held[c]]]));
      fs.writeFileSync(file + '.tmp', JSON.stringify({ ...data, notified: [...notified].slice(-cap) }), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    } catch { console.warn('Could not persist Discord notification state'); }
  }

  function notify(c: Channel, key: string, message: string) {
    if (!hooks.has(c) || held[c].has(key)) return;
    if (!isQuiet(window, new Date(now()))) return void send(c, message);
    const keys = held[c];
    if (keys.size >= cap) keys.delete(keys.values().next().value!);
    keys.add(key);
    save();
  }

  function blockedMessage(agent: BlockedAgent, waitedMs: number) {
    const domain = agent.domain === 'PERSONAL' || agent.domain === 'EXTRAS' ? agent.domain : 'WORK';
    const waited = waitedMs >= 60000 ? ` · _waiting ${duration(waitedMs)}_` : '';
    if (domain === 'WORK' && !workDetails) {
      return `🔔 **Needs you** — \`WORK\`${waited}\nAn agent is waiting for input or approval. Open 9hub to answer.`;
    }
    const where = [agent.project, agent.session].filter(Boolean).map(v => code(v, 80)).join(' › ');
    const who = [agent.agent, agent.role, agent.provider].filter(Boolean).map(v => code(v, 40)).join(' · ');
    const prompt = agent.prompt ? clip(agent.prompt, 240).replace(/`/g, "'") : '';
    return [
      `🔔 **Needs you** — \`${domain}\`${waited}`,
      where && `**Where:** ${where}`,
      who && `**Agent:** ${who}`,
      prompt ? `**Waiting for:**\n> ${prompt}` : '**Waiting for:** input or an approval — open 9hub to see the prompt',
    ].filter(Boolean).join('\n');
  }

  const episodes = new Map<string, number>();
  let reconciled = false;
  function blocked(agents: BlockedAgent[]) {
    const active = new Set<string>();
    let changed = false;
    for (const agent of agents) {
      const key = createHash('sha256').update(agent.id).digest('hex');
      active.add(key);
      if (notified.has(key)) continue;
      const since = episodes.get(key) ?? now();
      episodes.set(key, since);
      if (held.needs_you.has(key) || now() - since >= delay * 1000) {
        notified.add(key);
        changed = true;
        notify('needs_you', key, blockedMessage(agent, now() - since));
      }
    }
    for (const key of episodes.keys()) if (!active.has(key)) episodes.delete(key);
    for (const keys of [notified, held.needs_you]) {
      for (const key of keys) {
        if (active.has(key)) continue;
        keys.delete(key);
        changed = true;
      }
    }
    if (changed) save();
    reconciled = true;
  }

  const retry = new Map<Channel, number>();
  async function flush(includeAgents = true) {
    if (isQuiet(window, new Date(now()))) return;
    await Promise.all(channels.map(async c => {
      const keys = held[c];
      if (!hooks.has(c) || !keys.size || (c === 'needs_you' && (!includeAgents || !reconciled))) return;
      if ((retry.get(c) ?? 0) > now()) return;
      retry.set(c, now() + 60_000);
      const batch = [...keys];
      const status = { needs_you: 'agents still need input', limits: 'providers near quota', alerts: 'Hub health warnings' };
      const result = await send(c, `Quiet hours summary — ${status[c]}: ${batch.length}`);
      if (result.ok) {
        for (const key of batch) keys.delete(key);
        save();
        retry.delete(c);
      }
    }));
  }

  const lastLimit = new Map<string, number>();
  let healthStatus: unknown;
  return {
    quietHours: window?.label ?? '',
    watchAgents: hooks.has('needs_you'),
    blocked, flush,
    limit(provider: string, fallback = false, detail = '') {
      if (!/^[a-z0-9-]{1,40}$/.test(provider) || now() - (lastLimit.get(provider) ?? -Infinity) < 3600_000) return;
      lastLimit.set(provider, now());
      notify('limits', provider, fallback
        ? `⚠️ **${provider}** hit its quota — new work was rerouted to a fallback provider${detail ? `\n${code(detail, 160)}` : ''}`
        : `⚠️ **${provider}** quota near or at limit${detail ? `\n${code(detail, 200)}` : ''}`);
    },
    health(report: Record<string, unknown>) {
      const status = report.status;
      if (status !== healthStatus && (status === 'degraded' || status === 'unhealthy')) {
        const checks = Array.isArray(report.checks) ? report.checks as { name?: unknown; status?: unknown; detail?: unknown }[] : [];
        const bad = checks.filter(c => c.status === 'fail' || c.status === 'warn');
        const lines = bad.slice(0, 5).map(c => `${c.status === 'fail' ? '🔴' : '🟡'} **${clip(c.name, 60).replace(/[*_`~|>]/g, '')}** — ${code(c.detail, 120)}`);
        if (bad.length > 5) lines.push(`…and ${bad.length - 5} more`);
        const reason = typeof report.error === 'string' ? clip(report.error, 200) : '';
        notify('alerts', status, [`🩺 **Hub health: ${status}**`, ...lines, reason && code(reason, 200)].filter(Boolean).join('\n'));
      }
      healthStatus = status;
      return report;
    },
    async test() {
      return Object.fromEntries(await Promise.all(channels.map(async c =>
        [c, await send(c, '9hub test — ' + c)])));
    },
  };
}
