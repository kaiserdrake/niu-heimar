## Add a plugin

Open **Plugins** in the left toolbar (or **Settings → Plugins**). Enter a name and an external HTTP(S) URL without credentials. Use a different hostname from the hub, even if the port differs.

Choose the domains where the tab should appear. PERSONAL and EXTRAS start selected. Select **Allow in WORK** only if the site is appropriate for work. Leave site storage off unless you trust the site. Press **+Plugin** to save, then open its sidebar tab to load the page.

Changes to enabled state and domains apply across browsers using this hub. Clear **Enabled** to keep the configuration but stop the plugin. **Remove** deletes an Installed entry. Built in plugins ship with the app and can be disabled.

## Create an iframe page

Host a page that permits embedding by your hub. Replace the example parent origin with your hub's exact scheme, hostname and port.

```html
<!doctype html>
<title>Team board</title>
<button id="ready">Flag this tab</button>
<button id="clear">Clear</button>
<script>
  const hub = 'https://hub.example.org:8443';
  document.querySelector('#ready').onclick = () =>
    parent.postMessage({ type: 'niu:title-alert', title: 'Ready' }, hub);
  document.querySelector('#clear').onclick = () =>
    parent.postMessage({ type: 'niu:clear-alert' }, hub);
</script>
```

For **Team board**, the hub assigns a unique ID and generates a manifest like this in the plugins array of `config/plugins.json`. The version describes the saved definition. The website can change independently.

```json
{
  "id": "team-board", "name": "Team board",
  "version": "1.0.0", "apiVersion": 1,
  "domains": ["PERSONAL", "EXTRAS"],
  "capabilities": ["panels:alert"],
  "panels": [
    { "id": "team-board", "type": "iframe", "url": "https://board.example.org/" }
  ]
}
```

The sandbox permits scripts, forms and popups. By default the frame has an opaque origin to isolate it from site storage. **Allow site storage and sign-in** adds `allow-same-origin`. The site may then share data and sign-in across WORK and PERSONAL. Browser privacy settings may still restrict cookies.

Frames receive no host object, even inside a framework plugin. They cannot call host methods or read session data through the SDK. The host checks the active frame window, origin, message format and capability before updating that tab. **Planned for Phase 4** are `niu:theme` and `niu:send-prompt` (draft only, the user sends it).

## Create a framework plugin

Start a standalone repository. Follow `packages/plugin-sdk/README.md` to verify and pin the SDK archive in your development dependencies and commit the lockfile. Declare React and the SDK as peers so production uses the host copies. See the first-party builtin AnnotateImg in `apps/web/src/plugins/builtin/annotateimg/` for a working example using SDK v1.1 APIs.

```ts
import { definePlugin } from '@9hub/plugin-sdk';

export default definePlugin({
  id: 'hello', name: 'Hello', version: '1.0.0', apiVersion: 1,
  domains: ['PERSONAL'], capabilities: ['storage'],
  commands: [{
    id: 'open', title: 'Say hello', slash: '/hello', shortcut: 'Alt+H',
    run({ host }) {
      host.openDialog(() => String(host.storage.get('greeting') ?? 'Hello'));
    },
  }],
});
```

Add image chip buttons with `imageActions`, sidebar tabs with `panels`, or lazy preferences with `settings: () => import('./Settings')`. Export a default React component receiving `{ host }`. Keep large editors behind dynamic imports.

After review, maintainers register the package in `apps/web/src/plugins/registry.ts` and reserve its ID in the hub's `BUILTIN_PLUGIN_IDS`. For a local package the registry change looks like this.

```ts
import hello from './builtin/hello';
export const BUILTINS: readonly PluginManifest[] = [annotateimg, hello];
```

AnnotateImg ships as **Built in** through **Settings → Updates**. For vendored plugins, `scripts/verify-vendor.mjs` verifies each `vendor/*.lock.json` against its source files, revision, manifest and SDK compatibility, and fails on a `vendor/<name>` directory without a lockfile.

## Host API and security

Framework code runs with the app's privileges. The host rejects undeclared calls to catch mistakes. Code review protects the app because a permission prompt cannot isolate JavaScript running inside it. Runtime additions are limited to sandboxed URLs.

| Capability | Access |
| --- | --- |
| `agents:send` | `agents()` and `sendToAgent()` for the current session |
| `attachments` | `uploadAttachment()` and `deleteAttachment()` |
| `skills:read` | `skills()` for enabled skills allowed in this domain |
| `storage` | `storage.get()` and `storage.set()` for preferences |
| `panels:alert` | Frame messages to flag or clear that tab |
| `ade:cards` | Publish and manage ADE cards |
| `windows` | Open and manage floating plugin windows |
| `prompt:attach` | Append text and attachments to an ADE prompt |

Framework plugins also receive `session()`, `theme`, `notify()`, `openDialog()` and `closeDialog()`. A host belongs to its opening session and domain. Switching sessions prevents sends through the old host. Blocked agents must receive your answer first. Sending a skill requires both agent and skill capabilities.

`@9hub/plugin-sdk` v1.1.0 adds these capabilities while retaining `API_VERSION = 1`. `host.theme` provides `tokens`, `fontSize`, `viewScale` and optional `fontFamily`. In addition to the existing colors, `ThemeTokens` includes optional `bgPty`, `borderSubtle`, `cyan`, `green`, `purple` and `isLight`.

## ADE status and content cards

Declare `ade:cards` and call `host.publishCard(card)` to get a handle with `id`, `update(patch)` and `remove()`. `host.updateCard(id, patch)`, `removeCard(id)` and `clearCards()` manage the plugin's cards. Publishing the same ID again updates it in place. Cards belong to the opening session and domain; display is scoped to the active `(sessionId, domain)`.

An `AdeCardInput` requires `id` and `title`. It can include a curated `icon`, `accent`, `badge`, `subtitle`, `status` (`idle`, `working`, `ready`, `done`, `warning`, or `error`), `statusLabel`, and `actions` with IDs, labels and callbacks. Its body can contain `bodyMarkdown`, `images`, `meta` label/value items, or a custom React `renderBody` for reviewed in-process plugins. `collapsible`, `defaultExpanded`, `dismissible`, `onDismiss`, and `targetHerdrId` control presentation and behavior. Cards with body content are collapsible by default and start collapsed; dismiss is enabled by default. The target defaults to the session's Lead ADE stream.

`placement` defaults to `bottom`, snapped to the stream bottom as chat appears above it. `sticky` uses a viewport-pinned tray; the pin toggle switches non-inline cards between bottom and sticky by default. `inline` places a card chronologically in the stream. A session holds at most 12 cards and each plugin at most 5 per session; adding beyond a limit evicts the oldest applicable card. Images are sanitized: only base64 PNG, JPEG, JPG, WebP or GIF data images up to 2 MB and same-origin `blob:` URLs are accepted. Other URLs are removed.

## Floating plugin windows

Declare `windows` and use `host.openWindow(options)` with a stable `id`, `title` and `render(controls)` callback. Options include header fields, default and minimum sizes, `minimized`, `onBeforeClose` and `onStateChange`. Reopening an existing ID focuses and restores it. The returned handle offers `minimize`, `restore`, `focus`, `close` and `setHeader`; the host also offers `focusWindow(id)`, `minimizeWindow(id)` and `closeWindow(id)`. `onBeforeClose` can return false to cancel a close.

Windows can be dragged and collapsed, share the floating-window z-stack, and stack in the bottom-right dock alongside Quick Edit note bars. Double Escape minimizes visible windows. Switching sessions hides windows outside the active `(sessionId, domain)` and restores them when returning, keeping their mounted canvas or editor state.

## Prompt attachment bridge

Declare `prompt:attach` to use the optional `host.attachToPrompt?.(input)`. Pass `text` and/or uploaded `ChatAttachment` objects in `attachments` to append them to the active session ADE prompt bar. `targetHerdrId` defaults to the Lead agent; `focusPrompt` can request focus. Upload files first with `host.uploadAttachment(file)` and the `attachments` capability.

Keep preferences small. Browser storage uses `niu:plugin:<id>:<domain>:` to separate plugins and domains. Keep images out of preferences.

## Test a plugin

Use the SDK testing entry point in your isolated harness. Run the example command and check the rendered greeting.

```ts
import { createFakeHost } from '@9hub/plugin-sdk/testing';
import hello from './src';

const host = createFakeHost({
  pluginId: hello.id, domain: 'PERSONAL',
  capabilities: hello.capabilities, enforceCapabilities: true,
});
hello.commands[0].run({ host });
if (host.dialog?.() !== 'Hello') throw new Error('Unexpected greeting');
```

Try blocked agents, failed sends and a session switch with synthetic data. In the example repo run `npm ci`, `npm run dev`, then `npm run typecheck`, `npm test` and `npm run build`. Repeat the checks in 9hub against the host SDK before shipping.

In the app, check shortcuts and slash commands, tab alerts and clearing, disabling, and switching into WORK. Verify that a conflicting shortcut or unsupported API version leaves the plugin listed with a reason and no active contributions.
