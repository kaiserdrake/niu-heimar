import type { ThemeTokens } from '../theme';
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

export function CustomPluginPane(props: Props) {
  const { disable } = usePlugins();
  const { manifest } = props.plugin.row;
  return <PluginBoundary name={manifest.name} disable={() => disable(manifest.id)}>
    <Panel plugin={props.plugin} />
  </PluginBoundary>;
}

function Panel({ plugin }: Props) {
  const { hostFor } = usePlugins();
  const { panel, row } = plugin;
  return panel.type === 'react' ? <>{panel.render({ host: hostFor(row) })}</> : null;
}
