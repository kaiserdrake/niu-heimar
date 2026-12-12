import { useState, useEffect } from 'react';
import type { ThemeTokens } from '../theme';
import type { UiPluginConfig } from '../types';

// ============================================================================
// Right Sidepanel Generic Custom Plugin Host
// ============================================================================

export function CustomPluginPane({
  plugin,
  titleAlert,
  onTriggerTitleAlert,
  onClearTitleAlert,
  onOpenPluginSpec,
  t,
}: {
  plugin: UiPluginConfig;
  titleAlert: string | null;
  onTriggerTitleAlert: (msg: string) => void;
  onClearTitleAlert: () => void;
  onOpenPluginSpec: () => void;
  t: ThemeTokens;
}) {
  const [testAlertInput, setTestAlertInput] = useState(`${plugin.title}: Attention needed`);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { type?: string; title?: string } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'niu:title-alert' && typeof data.title === 'string') {
        onTriggerTitleAlert(data.title);
      } else if (data.type === 'niu:clear-alert') {
        onClearTitleAlert();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onTriggerTitleAlert, onClearTitleAlert]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden font-mono text-xs" style={{ backgroundColor: t.bgMain }}>
      <div
        className="px-3 py-2 flex items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
      >
        <div className="truncate">
          <span className="font-semibold" style={{ color: t.purple }}>{plugin.title}</span>
          <span className="ml-2 text-[10px]" style={{ color: t.textMuted }}>{plugin.url}</span>
        </div>
        <button
          type="button"
          onClick={onOpenPluginSpec}
          className="px-1.5 py-0.5 rounded text-[10px] shrink-0"
          style={{ backgroundColor: `${t.cyan}20`, color: t.cyan }}
        >
          API Spec
        </button>
      </div>

      {titleAlert && (
        <div
          className="mx-3 mt-2.5 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2"
          style={{ backgroundColor: `${t.yellow}18`, border: `1px solid ${t.yellow}` }}
        >
          <span className="truncate text-[11px]" style={{ color: t.yellow }}>Tab Alert: {titleAlert}</span>
          <button type="button" onClick={onClearTitleAlert} className="text-[10px] shrink-0" style={{ color: t.textPrimary }}>
            Clear
          </button>
        </div>
      )}

      <div className="flex-1 p-3 flex flex-col gap-2.5 overflow-hidden">
        <iframe
          src={plugin.url}
          title={plugin.title}
          sandbox={plugin.sandbox || 'allow-scripts allow-same-origin allow-forms'}
          className="flex-1 w-full rounded-xl"
          style={{ border: `1px solid ${t.border}`, backgroundColor: t.bgPty }}
        />
        <div
          className="rounded-lg p-2 flex items-center gap-1.5 shrink-0"
          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
        >
          <input
            type="text"
            value={testAlertInput}
            onChange={(e) => setTestAlertInput(e.target.value)}
            className="flex-1 bg-transparent outline-none text-[11px]"
            style={{ color: t.textPrimary }}
            placeholder="Simulate niu:title-alert..."
          />
          <button
            type="button"
            onClick={() => onTriggerTitleAlert(testAlertInput.trim() || `${plugin.title} Alert`)}
            className="px-2 py-0.5 rounded text-[10px] font-semibold shrink-0"
            style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
          >
            Test Alert
          </button>
        </div>
      </div>
    </div>
  );
}
