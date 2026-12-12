import { Bell, ShieldAlert, Gauge, MessageCircleWarning } from 'lucide-react';
import type { ThemeTokens } from '../theme';

const WEBHOOK_CHANNELS = [
  {
    envVar: 'DISCORD_WEBHOOK_NEEDS_YOU',
    title: 'Interactive / Needs Input Alerts',
    desc: 'Fires when a herdr-core agent enters a blocked state waiting for permission or user input.',
    icon: MessageCircleWarning,
  },
  {
    envVar: 'DISCORD_WEBHOOK_LIMITS',
    title: 'Quota & Rate-Limit Warnings',
    desc: 'Notifies when a provider approaches rate limits or requires switching routes.',
    icon: Gauge,
  },
  {
    envVar: 'DISCORD_WEBHOOK_ALERTS',
    title: 'System & Plugin Alerts',
    desc: 'Forwards urgent plugin title alerts and Hub healthcheck degradation notices.',
    icon: ShieldAlert,
  },
];

export function NotificationsView({ t }: { t: ThemeTokens }) {
  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-3xl" style={{ backgroundColor: t.bgMain }}>
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2" style={{ color: t.textPrimary }}>
          <Bell className="w-4 h-4" style={{ color: t.blue }} />
          Discord Notifications (Outbound Webhooks)
        </h1>
        <p className="text-xs mt-1" style={{ color: t.textSecondary }}>
          Configure outbound webhook URLs in <code className="font-mono" style={{ color: t.cyan }}>.env</code> on Midgard and restart the Hub to activate delivery.
        </p>
      </div>

      <div className="space-y-3">
        {WEBHOOK_CHANNELS.map((ch) => {
          const Icon = ch.icon;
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
                <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                  {ch.title}
                </div>
                <div className="text-[11px] font-mono" style={{ color: t.cyan }}>
                  {ch.envVar}
                </div>
                <div className="text-[11.5px]" style={{ color: t.textSecondary }}>
                  {ch.desc}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
