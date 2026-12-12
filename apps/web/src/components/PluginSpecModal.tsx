import { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import { Modal } from './Modal';

export const PLUGIN_SPEC_DOC = `niu-heimar Custom UI Plugin Specification (v1)

1. Registering a Plugin (config/plugins.json or Settings -> Right-Sidebar UI Plugins):
   {
     "plugins": [
       {
         "id": "my-tool",
         "title": "My Tool",
         "kind": "iframe",
         "url": "http://127.0.0.1:5179",
         "allowInWorkDomain": true,
         "observeTitleAlerts": true,
         "sandbox": "allow-scripts allow-same-origin allow-forms"
       }
     ]
   }

2. Forwarding Browser Tab Title Alerts (document.title):
   From your embedded web app (or a small userscript / reverse-proxy MutationObserver on <title>):

   window.parent.postMessage({
     type: "niu:title-alert",
     pluginId: "my-tool",
     title: "Alert: Timer Finished",
     urgent: true
   }, "*");

   // Clear when acknowledged:
   window.parent.postMessage({
     type: "niu:clear-alert",
     pluginId: "my-tool"
   }, "*");

3. Full Bridge Protocol:
   - Plugin -> Hub: niu:title-alert { title, urgent? }  -> Mirrors to browser tab title & header badge
   - Plugin -> Hub: niu:clear-alert {}                  -> Clears active tab title alert
   - Plugin -> Hub: niu:send-prompt { text }            -> Inserts text into active agent prompt
   - Hub -> Plugin: niu:theme { themeId, tokens }       -> Syncs One Dark Pro color tokens`;

export function PluginSpecModal({ onClose, t }: { onClose: () => void; t: ThemeTokens }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(PLUGIN_SPEC_DOC);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <Modal onClose={onClose} labelledBy="niu-plugin-spec-title">
      <div
        className="w-full max-w-xl rounded-xl p-5 space-y-3 font-mono text-xs max-h-[80vh] overflow-y-auto shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="niu-plugin-spec-title" className="font-semibold text-sm" style={{ color: t.purple }}>
            UI Plugin Developer Specification
          </h2>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2 py-1 rounded-md text-[11px] inline-flex items-center gap-1 niu-hover-surface"
              style={{ color: copied ? t.green : t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
              aria-label="Copy specification"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close plugin specification"
              className="p-1 rounded-md niu-hover-surface"
              style={{ color: t.textSecondary }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <pre
          className="whitespace-pre-wrap leading-relaxed rounded-lg p-3"
          style={{ color: t.textPrimary, backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
        >
          {PLUGIN_SPEC_DOC}
        </pre>
      </div>
    </Modal>
  );
}
