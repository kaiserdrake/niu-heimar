import { createElement } from 'react';
import { definePlugin, type PluginContext, type PluginImage } from '@9hub/plugin-sdk';

async function openEditor({ host, image }: PluginContext & { image?: PluginImage }) {
  const session = host.session();
  const { default: Editor } = await import('./Editor');
  if (!session || session.id !== host.session()?.id || session.domain !== host.session()?.domain) {
    host.notify('Active session changed or unavailable.', 'warning');
    return;
  }
  host.openDialog(() => createElement(Editor, { host, image, owner: session }));
}

export default definePlugin({
  id: 'annotateimg', name: 'AnnotateImg', version: '1.0.0', apiVersion: 1,
  domains: ['PERSONAL', 'WORK', 'EXTRAS'],
  capabilities: ['agents:send', 'attachments', 'skills:read', 'storage'],
  commands: [{ id: 'open', slash: '/annotate', aliases: ['/annotateimg'],
               title: 'Mark up a screenshot', shortcut: 'Alt+A', run: openEditor }],
  imageActions: [{ id: 'annotate', label: 'Annotate', run: openEditor }],
  settings: () => import('./Settings'),
});
