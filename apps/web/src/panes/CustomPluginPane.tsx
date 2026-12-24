import type { ThemeTokens } from '../theme';
import { PluginSurface } from '../plugins/frame/PluginSurface';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { usePlugins } from '../plugins/PluginProvider';
import type { RegisteredPanel } from '../plugins/types';

interface Props {
  plugin: RegisteredPanel;
  titleAlert?: string | null;
  onTriggerTitleAlert?: (msg: string) => void;
  onClearTitleAlert?: () => void;
  t?: ThemeTokens;
}

type Registered<K extends string> = Extract<RegisteredPanel, Record<K, unknown>>;

export function CustomPluginPane(props: Props) {
  const { disable, theme } = usePlugins();
  const { plugin } = props;
  if (!('row' in plugin)) return <InstalledPanel plugin={plugin} t={props.t ?? (theme.tokens as ThemeTokens)} />;
  const { manifest } = plugin.row;
  return <PluginBoundary name={manifest.name} disable={() => disable(manifest.id)}>
    <Panel plugin={plugin} />
  </PluginBoundary>;
}

function Panel({ plugin }: { plugin: Registered<'row'> }) {
  const { hostFor } = usePlugins();
  const { panel, row } = plugin;
  return panel.type === 'react' ? <>{panel.render({ host: hostFor(row) })}</> : null;
}

/** 9hub's header with the plugin's name, around the plugin's own frame. */
function InstalledPanel({ plugin, t }: { plugin: Registered<'surfaceId'>; t: ThemeTokens }) {
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 py-1 shrink-0 truncate text-[11px] font-mono"
        style={{ color: t.textMuted, borderBottom: `1px solid ${t.borderSubtle}` }}>
        {plugin.pluginName} plugin
      </div>
      <PluginSurface t={t} pluginId={plugin.pluginId} surfaceId={plugin.surfaceId} type="panel"
        instance={plugin.surfaceId} />
    </div>
  );
}
