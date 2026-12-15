import { useEffect, useRef } from 'react';
import type { ThemeTokens } from '../theme';
import { panelAlert, panelSite } from '../plugins/iframe';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { usePlugins } from '../plugins/PluginProvider';
import type { RegisteredPanel } from '../plugins/types';

interface Props {
  plugin: RegisteredPanel;
  titleAlert: string | null;
  onTriggerTitleAlert: (msg: string) => void;
  onClearTitleAlert: () => void;
  t: ThemeTokens;
}

export function CustomPluginPane(props: Props) {
  const { disable } = usePlugins();
  const { manifest } = props.plugin.row;
  return <PluginBoundary name={manifest.name} disable={() => disable(manifest.id)}>
    <Panel {...props} />
  </PluginBoundary>;
}

function Panel({ plugin, titleAlert, onTriggerTitleAlert, onClearTitleAlert, t }: Props) {
  const { hostFor } = usePlugins();
  const { panel, row } = plugin;
  const frame = useRef<HTMLIFrameElement>(null);
  const site = panel.type === 'iframe' && panelSite(panel.url, window.location.href, row.state.allowSiteStorage);
  useEffect(() => {
    if (!site) return;
    const origin = site.eventOrigin;
    function onMessage(event: MessageEvent) {
      const alert = panelAlert(event, frame.current?.contentWindow ?? null, origin, row.capabilities);
      if (alert === null) onClearTitleAlert();
      else if (alert !== undefined) onTriggerTitleAlert(alert);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [site, row, onTriggerTitleAlert, onClearTitleAlert]);

  if (panel.type === 'component') return <>{panel.render({ host: hostFor(row) })}</>;
  if (!site) return <p>Invalid plugin URL.</p>;
  return (
    <div className="flex-1 flex flex-col overflow-hidden font-mono text-xs" style={{ backgroundColor: t.bgMain }}>
      <div className="px-3 py-2 truncate" style={{ backgroundColor: t.bgChrome, color: t.purple }}>{plugin.title}</div>
      {titleAlert && (
        <div className="mx-3 mt-2.5 flex items-center gap-2" style={{ color: t.yellow }}>
          <span className="truncate">{titleAlert}</span>
          <button type="button" onClick={onClearTitleAlert}>Clear</button>
        </div>
      )}
      <div className="flex-1 p-3 flex flex-col overflow-hidden">
        <iframe ref={frame} key={site.sandbox + site.url} src={site.url} title={plugin.title}
          sandbox={site.sandbox} className="flex-1 w-full rounded-xl"
          style={{ border: `1px solid ${t.border}`, backgroundColor: t.bgPty }} />
      </div>
    </div>
  );
}
