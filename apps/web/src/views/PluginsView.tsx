import { Plug } from 'lucide-react';
import { PluginSettings } from '../components/PluginSettings';
import type { ThemeTokens } from '../theme';

/** Plugins page: add, enable and configure plugins (formerly a Settings tab). */
export function PluginsView({ t }: { t: ThemeTokens }) {
  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <div
        className="h-12 px-5 flex items-center gap-2 shrink-0"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        <Plug className="w-4 h-4" style={{ color: t.cyan }} />
        <span className="text-sm font-semibold" style={{ color: t.textPrimary }}>Plugins</span>
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        <PluginSettings t={t} />
      </div>
    </div>
  );
}
