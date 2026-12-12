# niu-heimar Custom UI Plugin Specification (v1)

## 1. Overview

Right-sidebar UI plugins mount as tabs alongside **Agents** and **Graph** in the right sidepanel.
Plugins remain mounted in the background while you switch tabs so timers, dashboards, or
notifications keep running without losing state.

## 2. Registering a Plugin (`config/plugins.json`)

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

### Supported Plugin Kinds
- `iframe`: Embeds any local, LAN, or external web app URL (e.g., a Pomodoro site, Grafana panel, or local dev tool).
- `react`: Drop an ESM bundle into `~/.config/niu-heimar/plugins/<id>/index.js` exporting `default function PluginView({ ctx, theme, bridge })`.

## 3. Forwarding Browser Tab Title Alerts (`document.title`)

When an embedded web app updates its title bar for an alert (for example, a Pomodoro web app
changing its Chrome tab title), forward it to `niu-heimar` via `window.postMessage`:

    window.parent.postMessage({
      type: "niu:title-alert",
      pluginId: "my-tool",
      title: "Break Time!",
      urgent: true
    }, "*");

    // Clear once acknowledged:
    window.parent.postMessage({
      type: "niu:clear-alert",
      pluginId: "my-tool"
    }, "*");

For third-party sites you do not control, you can inject a small userscript or local reverse-proxy
shim that attaches a `MutationObserver` to `document.querySelector('title')` and posts
`niu:title-alert` whenever `document.title` changes.

## 4. Bridge Message Protocol

| Direction | `type` | Payload | Effect |
| --- | --- | --- | --- |
| Plugin -> Hub | `niu:title-alert` | `{ title, urgent? }` | Mirrors alert onto `niu-heimar` browser tab title & header badge |
| Plugin -> Hub | `niu:clear-alert` | `{}` | Clears active tab title alert |
| Plugin -> Hub | `niu:send-prompt` | `{ text }` | Inserts text into the active agent's prompt |
| Hub -> Plugin | `niu:theme` | `{ themeId, tokens }` | Syncs One Dark Pro color tokens into the plugin |

## 5. Security & Domain Isolation

- `iframe` plugins run inside strict `sandbox` attributes and cannot access Hub SQLite or SSH keys.
- Set `"allowInWorkDomain": false` for personal cloud apps so they auto-hide in `WORK` sessions.
