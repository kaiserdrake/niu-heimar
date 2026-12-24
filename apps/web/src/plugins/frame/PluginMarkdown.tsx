// Markdown written by an installed plugin: nothing is loaded from elsewhere, and no link opens
// without the user's agreement.

import type { MouseEvent } from 'react';
import { ImageContext, MarkdownText, TerminalSendContext } from '../../components/notes/Markdown';
import type { ThemePalette } from '../../theme';
import { confirmLink } from './confirm';

/** With no options the renderer shows external images as links and resolves no attachment. */
const NO_IMAGES = {};

export function PluginMarkdown({ text, t, pluginName, pluginId }: {
  text: string; t: ThemePalette; pluginName: string; pluginId: string;
}) {
  function follow(event: MouseEvent) {
    const href = (event.target as Element).closest('a[href]')?.getAttribute('href');
    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    let url: URL;
    try { url = new URL(href); } catch { return; }
    if (['https:', 'http:', 'mailto:'].includes(url.protocol))
      void confirmLink({ pluginName, pluginId, url: url.href, valid: () => true });
  }
  return (
    <div onClickCapture={follow} onAuxClickCapture={event => { if (event.button === 1) follow(event); }}>
      <ImageContext.Provider value={NO_IMAGES}>
        <TerminalSendContext.Provider value={null}>
          <MarkdownText text={text} t={t} />
        </TerminalSendContext.Provider>
      </ImageContext.Provider>
    </div>
  );
}
