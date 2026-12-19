import { useEffect, useState } from 'react';
import { hubFetch } from '../api';
import { Bell, BookOpen, Gauge, MessageCircleWarning, ShieldAlert } from 'lucide-react';
import type { ThemeTokens } from '../theme';

const WEBHOOK_CHANNELS = [
  {
    key: 'needs_you',
    envVar: 'DISCORD_WEBHOOK_NEEDS_YOU',
    title: 'Interactive / Needs Input Alerts',
    desc: 'Reports agents still waiting for permission or input after the configured delay.',
    icon: MessageCircleWarning,
  },
  {
    key: 'limits',
    envVar: 'DISCORD_WEBHOOK_LIMITS',
    title: 'Quota Errors',
    desc: 'Reports a provider that hit its quota so work was rerouted to a fallback, at most once per provider per hour. Near-limit warnings are not sent.',
    icon: Gauge,
  },
  {
    key: 'alerts',
    envVar: 'DISCORD_WEBHOOK_ALERTS',
    title: 'Hub Alerts',
    desc: 'Reports newly saved Research Topics and unhealthy Hub status (failed checks only). Warnings and degraded status are not sent. Plugin title alerts stay in the browser.',
    icon: ShieldAlert,
  },
  {
    key: 'briefs',
    envVar: 'DISCORD_WEBHOOK_BRIEFS',
    title: 'Research & Brief Announcements',
    desc: 'Announces updated Living Briefs and /brief summaries.',
    icon: BookOpen,
  },
] as const;

type NotificationsStatus = {
  quietHours: string;
  configured?: Record<string, boolean>;
};

type Results = Record<string, { ok: boolean; status: number }>;

export function DiscordNotificationsSection({ t }: { t: ThemeTokens }) {
  const [hours, setHours] = useState('Loading…');
  const [configured, setConfigured] = useState<Record<string, boolean> | undefined>(undefined);
  const [results, setResults] = useState<Results>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void hubFetch<NotificationsStatus>('/api/notifications').then(
      (data) => {
        if (!active) return;
        setHours(data.quietHours || 'Off');
        setConfigured(data.configured);
      },
      () => {
        if (!active) return;
        setHours('Unavailable');
      }
    );
    return () => {
      active = false;
    };
  }, []);

  async function sendTest() {
    setBusy(true);
    setFailed(false);
    setResults({});
    try {
      setResults(await hubFetch<Results>('/api/notifications/test', { method: 'POST', body: '{}' }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-[14px] font-semibold flex items-center gap-2" style={{ color: t.textPrimary }}>
          <Bell className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
          Discord Notifications (Outbound Webhooks)
        </h3>
        <p className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
          Configure outbound webhook URLs in <code className="font-mono" style={{ color: t.cyan }}>.env</code> on the Hub host and restart the Hub to activate delivery.
        </p>
      </div>

      <div
        className="rounded-xl p-3.5 flex items-center justify-between gap-3 flex-wrap"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
      >
        <div className="space-y-0.5 text-xs" style={{ color: t.textSecondary }}>
          <div>
            Quiet hours (Hub local time) · <span style={{ color: t.textPrimary }}>{hours}</span>
          </div>
          <div className="text-[11px]" style={{ color: t.textMuted }}>
            Tests bypass quiet hours and send one message to each configured channel.
          </div>
          {failed && (
            <p role="alert" className="text-[11px] pt-1" style={{ color: t.red }}>
              Could not run the test. Check the Hub connection.
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={sendTest}
          className="rounded-lg px-3 py-1.5 text-xs font-semibold shrink-0 disabled:opacity-60 niu-hover-surface transition-colors"
          style={{ backgroundColor: t.bgElevated, color: t.blue, border: `1px solid ${t.border}` }}
        >
          {busy ? 'Sending…' : 'Send test'}
        </button>
      </div>

      <div className="space-y-2.5" aria-live="polite">
        {WEBHOOK_CHANNELS.map((ch) => {
          const Icon = ch.icon;
          const isConfigured = configured?.[ch.key];
          const result = results[ch.key];
          return (
            <div
              key={ch.envVar}
              className="rounded-xl p-3.5 flex items-start gap-3"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
            >
              <div
                className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                style={{ backgroundColor: t.bgElevated, color: t.cyan }}
              >
                <Icon className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                    {ch.title}
                  </div>
                  {typeof isConfigured === 'boolean' && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                      style={{
                        backgroundColor: isConfigured ? `${t.green}1f` : t.bgElevated,
                        color: isConfigured ? t.green : t.textMuted,
                        border: `1px solid ${isConfigured ? `${t.green}44` : t.borderSubtle}`,
                      }}
                    >
                      {isConfigured ? 'Configured' : 'Not configured'}
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono break-all" style={{ color: t.cyan }}>
                  {ch.envVar}
                </div>
                <div className="text-[11px] leading-relaxed" style={{ color: t.textSecondary }}>
                  {ch.desc}
                </div>
                {result && (
                  <p className="text-[11px] font-medium" style={{ color: result.ok ? t.green : t.yellow }}>
                    {result.ok ? 'Sent' : result.status ? `Failed (HTTP ${result.status})` : 'Not configured or unreachable'}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
