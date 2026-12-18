import { createElement } from 'react';
import {
  definePlugin,
  type PluginContext,
  type PluginImage,
} from '@9hub/plugin-sdk';

export const EDITOR_WINDOW_ID = 'editor';

async function openEditor({ host, image }: PluginContext & { image?: PluginImage }) {
  const session = host.session();
  const { default: Editor } = await import('./Editor');
  if (!session || session.id !== host.session()?.id || session.domain !== host.session()?.domain) {
    host.notify('Active session changed or unavailable.', 'warning');
    return;
  }
  host.openWindow({
    id: EDITOR_WINDOW_ID,
    title: 'AnnotateImg',
    icon: 'pencil',
    defaultSize: { width: 960, height: 680 },
    minSize: { width: 560, height: 420 },
    render: controls => createElement(Editor, { host, image, owner: session, controls }),
  });
}

export default definePlugin({
  id: 'annotateimg',
  name: 'AnnotateImg',
  version: '2.0.0',
  apiVersion: 1,
  domains: ['PERSONAL', 'WORK', 'EXTRAS'],
  capabilities: [
    'agents:send',
    'attachments',
    'skills:read',
    'storage',
    'ade:cards',
    'windows',
    'prompt:attach',
  ],
  commands: [
    {
      id: 'open',
      slash: '/annotate',
      aliases: ['/annotateimg'],
      title: 'Mark up a screenshot',
      shortcut: 'Alt+A',
      run: openEditor,
    },
  ],
  imageActions: [
    {
      id: 'annotate',
      label: 'Annotate',
      run: openEditor,
    },
  ],
  settings: () => import('./Settings'),
});
