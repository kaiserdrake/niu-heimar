import { useEffect, useState } from 'react';
import { hubFetch } from '../api';
import { Bell, ShieldAlert, Gauge, MessageCircleWarning } from 'lucide-react';
import type { ThemeTokens } from '../theme';

const WEBHOOK_CHANNELS = [
  {
    envVar: 'DISCORD_WEBHOOK_NEEDS_YOU',
    title: 'Interactive / Needs Input Alerts',
    desc: 'Reports agents still waiting for permission or input after the configured delay.',
    icon: MessageCircleWarning,
  },
  {
    envVar: 'DISCORD_WEBHOOK_LIMITS',
    title: 'Quota Errors',
    desc: 'Reports a provider that hit its quota so work was rerouted to a fallback, at most once per provider per hour. Near-limit warnings are not sent.',
    icon: Gauge,
  },
  {
    envVar: 'DISCORD_WEBHOOK_ALERTS',
    title: 'Hub Health Alerts',
    desc: 'Reports unhealthy Hub status (failed checks only). Warnings and degraded status are not sent. Plugin title alerts stay in the browser.',
    icon: ShieldAlert,
  },
];

type Results = Record<string, { ok: boolean; status: number }>;

export function NotificationsView({ t, fontSize }: { t: ThemeTokens; fontSize: number }) {
  const [hours, setHours] = useState('Loading…');
  const [results, setResults] = useState<Results>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void hubFetch<{ quietHours: string }>('/api/notifications')
      .then(data => setHours(data.quietHours || 'Off'), () => setHours('Unavailable'));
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
    <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-3xl" style={{ fontSize, backgroundColor: t.bgMain }}>
      <div>
        <h1 className="text-[1.2em] font-semibold flex items-center gap-2" style={{ color: t.textPrimary }}>
          <Bell className="w-4 h-4" style={{ color: t.blue }} />
          Discord Notifications (Outbound Webhooks)
        </h1>
        <p className="mt-1" style={{ color: t.textSecondary }}>
          Configure outbound webhook URLs in <code className="font-mono" style={{ color: t.cyan }}>.env</code> on Midgard and restart the Hub to activate delivery.
        </p>
      </div>

      <div className="space-y-2" style={{ color: t.textSecondary }}>
        <p>Quiet hours (Hub local time) · {hours}</p>
        <p>Tests bypass quiet hours and send one message to each configured channel.</p>
        <button type="button" disabled={busy} onClick={sendTest}
          className="rounded-lg px-3 py-2 font-semibold disabled:opacity-60"
          style={{ backgroundColor: t.bgElevated, color: t.blue, border: `1px solid ${t.border}` }}>
          {busy ? 'Sending…' : 'Send test'}
        </button>
        {failed && <p role="alert">Could not run the test. Check the Hub connection.</p>}
      </div>
      <div className="space-y-3" aria-live="polite">
        {WEBHOOK_CHANNELS.map((ch) => {
          const Icon = ch.icon;
          const result = results[ch.envVar.slice('DISCORD_WEBHOOK_'.length).toLowerCase()];
          return (
            <div
              key={ch.envVar}
              className="rounded-xl p-4 flex items-start gap-3"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
            >
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                style={{ backgroundColor: t.bgElevated, color: t.cyan }}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="font-semibold" style={{ color: t.textPrimary }}>
                  {ch.title}
                </div>
                <div className="text-[0.9em] font-mono" style={{ color: t.cyan }}>
                  {ch.envVar}
                </div>
                <div className="text-[1em]" style={{ color: t.textSecondary }}>
                  {ch.desc}
                </div>
                {result && (
                  <p style={{ color: result.ok ? t.cyan : t.yellow }}>
                    {result.ok ? 'Sent' : result.status ? `Failed (HTTP ${result.status})` : 'Not configured or unreachable'}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
