import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Clock, Loader2, Radio, Sparkles, XCircle } from 'lucide-react';
import { hubFetch } from '../../api';
import type { ThemeTokens } from '../../theme';
import type { AutomationTrigger } from '../../types';

type TriggerPreset =
  | 'manual'
  | 'interval'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'cron'
  | 'event';

interface CronValidationResponse {
  valid: boolean;
  humanLabel?: string;
  nextRuns?: string[];
  error?: string;
}

const WEEKDAYS = [
  { value: '1', label: 'Mon' },
  { value: '2', label: 'Tue' },
  { value: '3', label: 'Wed' },
  { value: '4', label: 'Thu' },
  { value: '5', label: 'Fri' },
  { value: '6', label: 'Sat' },
  { value: '0', label: 'Sun' },
];

const COMMON_TIMEZONES = [
  'local',
  'UTC',
  'Asia/Tokyo',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
];

function detectPreset(trigger: AutomationTrigger): {
  preset: TriggerPreset;
  hour: number;
  minute: number;
  dow: string;
} {
  if (!trigger) return { preset: 'manual', hour: 8, minute: 0, dow: '1' };
  if (trigger.kind === 'manual') return { preset: 'manual', hour: 8, minute: 0, dow: '1' };
  if (trigger.kind === 'interval') return { preset: 'interval', hour: 8, minute: 0, dow: '1' };
  if (trigger.kind === 'event') return { preset: 'event', hour: 8, minute: 0, dow: '1' };
  if (trigger.kind !== 'cron') return { preset: 'manual', hour: 8, minute: 0, dow: '1' };

  const expression = typeof trigger.expression === 'string' ? trigger.expression.trim() : '';
  const parts = expression.split(/\s+/);
  if (parts.length === 5 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && parts[2] === '*' && parts[3] === '*') {
    const minute = Math.min(59, Math.max(0, Number(parts[0])));
    const hour = Math.min(23, Math.max(0, Number(parts[1])));
    if (parts[4] === '*') return { preset: 'daily', hour, minute, dow: '1' };
    if (parts[4] === '1-5') return { preset: 'weekdays', hour, minute, dow: '1' };
    if (/^[0-6]$/.test(parts[4])) return { preset: 'weekly', hour, minute, dow: parts[4] };
  }
  return { preset: 'cron', hour: 8, minute: 0, dow: '1' };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatPreviewTime(iso: string, tz?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(tz && tz !== 'local' ? { timeZone: tz } : {}),
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export interface TriggerEditorProps {
  trigger: AutomationTrigger;
  defaultTimezone?: string;
  onChange: (next: AutomationTrigger) => void;
  t: ThemeTokens;
}

export function TriggerEditor({
  trigger,
  defaultTimezone = 'local',
  onChange,
  t,
}: TriggerEditorProps) {
  const detected = useMemo(() => detectPreset(trigger), [trigger]);
  const [preset, setPreset] = useState<TriggerPreset>(detected.preset);
  const [hour, setHour] = useState<number>(detected.hour);
  const [minute, setMinute] = useState<number>(detected.minute);
  const [dow, setDow] = useState<string>(detected.dow);

  // Sync preset when switching between automations
  useEffect(() => {
    setPreset(detected.preset);
    setHour(detected.hour);
    setMinute(detected.minute);
    setDow(detected.dow);
  }, [detected.preset, detected.hour, detected.minute, detected.dow]);

  const [cronPreview, setCronPreview] = useState<CronValidationResponse | null>(null);
  const [validatingCron, setValidatingCron] = useState(false);

  const cronExpr = trigger?.kind === 'cron' && typeof trigger.expression === 'string' ? trigger.expression : '';
  const cronTz = trigger.kind === 'cron' ? trigger.timezone || defaultTimezone : defaultTimezone;

  useEffect(() => {
    if (trigger.kind !== 'cron' || !cronExpr.trim()) {
      setCronPreview(null);
      setValidatingCron(false);
      return;
    }
    let cancelled = false;
    setValidatingCron(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await hubFetch<CronValidationResponse>('/api/automations/validate-cron', {
          method: 'POST',
          body: JSON.stringify({ expression: cronExpr.trim(), timezone: cronTz }),
        });
        if (!cancelled) setCronPreview(res);
      } catch (err) {
        if (!cancelled) {
          setCronPreview({
            valid: false,
            error: err instanceof Error ? err.message : 'Unable to validate cron expression',
          });
        }
      } finally {
        if (!cancelled) setValidatingCron(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trigger.kind, cronExpr, cronTz]);

  const handleSelectPreset = (nextPreset: TriggerPreset) => {
    setPreset(nextPreset);
    const tz = trigger.kind === 'cron' ? trigger.timezone || defaultTimezone : defaultTimezone;
    const catchUp =
      trigger.kind === 'cron' || trigger.kind === 'interval' ? trigger.catchUp || 'latest' : 'latest';
    switch (nextPreset) {
      case 'manual':
        onChange({ kind: 'manual' });
        break;
      case 'interval':
        onChange({
          kind: 'interval',
          everyMinutes: trigger.kind === 'interval' ? trigger.everyMinutes : 60,
          catchUp,
        });
        break;
      case 'daily':
        onChange({ kind: 'cron', expression: `${minute} ${hour} * * *`, timezone: tz, catchUp });
        break;
      case 'weekdays':
        onChange({ kind: 'cron', expression: `${minute} ${hour} * * 1-5`, timezone: tz, catchUp });
        break;
      case 'weekly':
        onChange({ kind: 'cron', expression: `${minute} ${hour} * * ${dow}`, timezone: tz, catchUp });
        break;
      case 'cron':
        onChange({
          kind: 'cron',
          expression: trigger.kind === 'cron' ? trigger.expression : `${minute} ${hour} * * 1-5`,
          timezone: tz,
          catchUp,
        });
        break;
      case 'event':
        onChange({
          kind: 'event',
          event: trigger.kind === 'event' ? trigger.event : 'research:topic:refreshed',
          filter: trigger.kind === 'event' ? trigger.filter : { hasNewInfo: true },
        });
        break;
    }
  };

  const handleTimeChange = (value: string) => {
    const [hRaw, mRaw] = value.split(':');
    const h = Math.min(23, Math.max(0, Number(hRaw) || 0));
    const m = Math.min(59, Math.max(0, Number(mRaw) || 0));
    setHour(h);
    setMinute(m);
    const tz = trigger.kind === 'cron' ? trigger.timezone || defaultTimezone : defaultTimezone;
    const catchUp = trigger.kind === 'cron' ? trigger.catchUp || 'latest' : 'latest';
    if (preset === 'daily') {
      onChange({ kind: 'cron', expression: `${m} ${h} * * *`, timezone: tz, catchUp });
    } else if (preset === 'weekdays') {
      onChange({ kind: 'cron', expression: `${m} ${h} * * 1-5`, timezone: tz, catchUp });
    } else if (preset === 'weekly') {
      onChange({ kind: 'cron', expression: `${m} ${h} * * ${dow}`, timezone: tz, catchUp });
    }
  };

  const presetButtons: Array<{ id: TriggerPreset; label: string }> = [
    { id: 'manual', label: 'Manual' },
    { id: 'interval', label: 'Every N min' },
    { id: 'daily', label: 'Daily' },
    { id: 'weekdays', label: 'Weekdays' },
    { id: 'weekly', label: 'Weekly' },
    { id: 'cron', label: 'Custom Cron' },
    { id: 'event', label: 'On 9hub Event' },
  ];

  const inputStyle: React.CSSProperties = {
    backgroundColor: t.bgMain,
    border: `1px solid ${t.border}`,
    color: t.textPrimary,
  };

  return (
    <section
      className="rounded-xl p-4 space-y-3"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4" style={{ color: t.blue }} />
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: t.textPrimary }}>
            Trigger
          </h3>
        </div>
        {trigger.kind === 'cron' && cronPreview?.valid && cronPreview.humanLabel && (
          <span className="text-[11px] font-mono" style={{ color: t.cyan }}>
            {cronPreview.humanLabel}
          </span>
        )}
      </div>

      {/* Preset Selector */}
      <div className="flex flex-wrap gap-1.5">
        {presetButtons.map((btn) => {
          const active = preset === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => handleSelectPreset(btn.id)}
              className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor: active ? `${t.blue}22` : t.bgElevated,
                border: `1px solid ${active ? `${t.blue}66` : t.borderSubtle}`,
                color: active ? t.blue : t.textSecondary,
              }}
            >
              {btn.label}
            </button>
          );
        })}
      </div>

      {/* Preset Controls */}
      {trigger.kind === 'manual' && (
        <p className="text-xs" style={{ color: t.textMuted }}>
          Runs only when triggered manually via <strong>Run Now</strong> or the Command Palette (<code className="font-mono">/run</code>).
        </p>
      )}

      {trigger.kind === 'interval' && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
            <span>Every</span>
            <input
              type="number"
              min={5}
              max={10080}
              value={trigger.everyMinutes}
              onChange={(e) => {
                const v = Math.min(10080, Math.max(5, Number(e.target.value) || 5));
                onChange({ ...trigger, everyMinutes: v });
              }}
              className="w-24 px-2.5 py-1 rounded-lg text-xs font-mono outline-none"
              style={inputStyle}
            />
            <span>minutes (5 – 10,080)</span>
          </label>
          <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
            <span>Missed run catch-up</span>
            <select
              value={trigger.catchUp || 'latest'}
              onChange={(e) => onChange({ ...trigger, catchUp: e.target.value as 'none' | 'latest' })}
              className="px-2 py-1 rounded-lg text-xs outline-none"
              style={inputStyle}
            >
              <option value="latest">Run latest missed once</option>
              <option value="none">Skip missed slots</option>
            </select>
          </label>
        </div>
      )}

      {trigger.kind === 'cron' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            {(preset === 'daily' || preset === 'weekdays' || preset === 'weekly') && (
              <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
                <span>At</span>
                <input
                  type="time"
                  value={`${pad2(hour)}:${pad2(minute)}`}
                  onChange={(e) => handleTimeChange(e.target.value)}
                  className="px-2.5 py-1 rounded-lg text-xs font-mono outline-none"
                  style={inputStyle}
                />
              </label>
            )}

            {preset === 'weekly' && (
              <div className="flex items-center gap-1">
                {WEEKDAYS.map((d) => {
                  const selected = dow === d.value;
                  return (
                    <button
                      key={d.value}
                      type="button"
                      onClick={() => {
                        setDow(d.value);
                        onChange({
                          ...trigger,
                          expression: `${minute} ${hour} * * ${d.value}`,
                        });
                      }}
                      className="px-2 py-1 rounded text-[11px] font-medium"
                      style={{
                        backgroundColor: selected ? `${t.purple}24` : t.bgElevated,
                        border: `1px solid ${selected ? `${t.purple}66` : t.borderSubtle}`,
                        color: selected ? t.purple : t.textSecondary,
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            )}

            {preset === 'cron' && (
              <label className="flex items-center gap-2 text-xs flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                <span>Cron</span>
                <input
                  type="text"
                  value={cronExpr}
                  onChange={(e) => onChange({ ...trigger, expression: e.target.value })}
                  placeholder="0 8 * * 1-5"
                  className="flex-1 px-2.5 py-1 rounded-lg text-xs font-mono outline-none"
                  style={inputStyle}
                />
              </label>
            )}

            <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
              <span>Timezone</span>
              <select
                value={
                  COMMON_TIMEZONES.includes(trigger.timezone || defaultTimezone)
                    ? trigger.timezone || defaultTimezone
                    : 'local'
                }
                onChange={(e) => onChange({ ...trigger, timezone: e.target.value })}
                className="px-2 py-1 rounded-lg text-xs outline-none"
                style={inputStyle}
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz === 'local' ? 'Host Local Time' : tz}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
              <span>Catch-up</span>
              <select
                value={trigger.catchUp || 'latest'}
                onChange={(e) => onChange({ ...trigger, catchUp: e.target.value as 'none' | 'latest' })}
                className="px-2 py-1 rounded-lg text-xs outline-none"
                style={inputStyle}
              >
                <option value="latest">Run latest missed</option>
                <option value="none">Skip missed</option>
              </select>
            </label>
          </div>

          {/* Live /api/automations/validate-cron next 5 fire times preview */}
          <div
            className="rounded-lg px-3 py-2 text-[11px]"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
          >
            {validatingCron ? (
              <div className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Validating schedule…</span>
              </div>
            ) : cronPreview && !cronPreview.valid ? (
              <div className="flex items-center gap-1.5" style={{ color: t.red }}>
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{cronPreview.error || 'Invalid 5-field cron expression'}</span>
              </div>
            ) : cronPreview?.nextRuns && cronPreview.nextRuns.length > 0 ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5" style={{ color: t.green }}>
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-medium">Next 5 scheduled runs:</span>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {cronPreview.nextRuns.slice(0, 5).map((iso, i) => (
                    <span
                      key={`${iso}-${i}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10.5px]"
                      style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
                    >
                      <Calendar className="w-2.5 h-2.5" style={{ color: t.blue }} />
                      {formatPreviewTime(iso, trigger.timezone || defaultTimezone)}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Sparkles className="w-3 h-3" />
                <span>Expression: <code className="font-mono">{trigger.expression}</code></span>
              </div>
            )}
          </div>
        </div>
      )}

      {trigger.kind === 'event' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
              <Radio className="w-3.5 h-3.5" style={{ color: t.purple }} />
              <span>9hub Event</span>
              <select
                value={trigger.event}
                onChange={(e) =>
                  onChange({
                    ...trigger,
                    event: e.target.value as
                      | 'research:topic:refreshed'
                      | 'vault:proposal:approved'
                      | 'session:archived',
                  })
                }
                className="px-2.5 py-1 rounded-lg text-xs outline-none"
                style={inputStyle}
              >
                <option value="research:topic:refreshed">Research Topic Refreshed</option>
                <option value="vault:proposal:approved">Vault Proposal Approved</option>
                <option value="session:archived">Session Archived</option>
              </select>
            </label>

            {trigger.event === 'research:topic:refreshed' && (
              <label className="flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: t.textSecondary }}>
                <input
                  type="checkbox"
                  checked={Boolean(trigger.filter?.hasNewInfo)}
                  onChange={(e) =>
                    onChange({
                      ...trigger,
                      filter: { ...(trigger.filter || {}), hasNewInfo: e.target.checked },
                    })
                  }
                />
                <span>Only when new info is found</span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {trigger.event === 'research:topic:refreshed' && (
              <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
                <span>Topic ID filter (optional)</span>
                <input
                  type="text"
                  value={String(trigger.filter?.topicId || '')}
                  onChange={(e) => {
                    const nextFilter = { ...(trigger.filter || {}) };
                    if (e.target.value.trim()) nextFilter.topicId = e.target.value.trim();
                    else delete nextFilter.topicId;
                    onChange({ ...trigger, filter: nextFilter });
                  }}
                  placeholder="res-..."
                  className="px-2.5 py-1 rounded-lg text-xs font-mono outline-none w-44"
                  style={inputStyle}
                />
              </label>
            )}

            {(trigger.event === 'vault:proposal:approved' || trigger.event === 'session:archived') && (
              <label className="flex items-center gap-2 text-xs" style={{ color: t.textSecondary }}>
                <span>Project ID filter (optional)</span>
                <input
                  type="text"
                  value={String(trigger.filter?.projectId || '')}
                  onChange={(e) => {
                    const nextFilter = { ...(trigger.filter || {}) };
                    if (e.target.value.trim()) nextFilter.projectId = e.target.value.trim();
                    else delete nextFilter.projectId;
                    onChange({ ...trigger, filter: nextFilter });
                  }}
                  placeholder="project-id"
                  className="px-2.5 py-1 rounded-lg text-xs font-mono outline-none w-48"
                  style={inputStyle}
                />
              </label>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
