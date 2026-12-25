## Overview

A 9hub plugin is a folder of static web files with a `manifest.json`, built in its own repository with SDK 2.0 (`apiVersion` 2). You add it on the Plugins page. 9hub is never rebuilt or restarted to add, update or remove a plugin, and it does not run the plugin's npm install, build or server process. Everything in this guide is available in 9hub and the SDK.

To build one: get the SDK archive, create the project below, then check, pack and add it.

## Create a framework plugin

Use your own repository, dependencies and lockfile. Bundle the SDK and any UI framework into the static files. The working example with a card, settings, storage and tests is `packages/plugin-sdk/sample/` in the 9hub checkout.

### 1. Get the SDK

The archive is `packages/plugin-sdk/dist/9hub-plugin-sdk-2.1.0.tgz` in the 9hub checkout. Copy it to `vendor/` in your repository. If the archive is missing, run `npm run pack` in `packages/plugin-sdk`; this builds only the SDK, not 9hub.

### 2. Create the project

```text
vendor/9hub-plugin-sdk-2.1.0.tgz
package.json
public/manifest.json
public/index.html
src/main.ts
```

`package.json`:

```json
{
  "name": "niu-plugin-hello",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "rm -rf dist && cp -r public dist && esbuild src/main.ts --bundle --format=iife --target=es2022 --outfile=dist/assets/main.js",
    "check": "npm run build && 9hub-plugin check dist",
    "pack": "npm run build && 9hub-plugin pack dist --out release"
  },
  "dependencies": {
    "@9hub/plugin-sdk": "file:./vendor/9hub-plugin-sdk-2.1.0.tgz"
  },
  "devDependencies": {
    "esbuild": "^0.28.2"
  }
}
```

`public/manifest.json`:

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "apiVersion": 2,
  "entry": "index.html",
  "domains": ["PERSONAL"],
  "capabilities": ["ade:cards"],
  "commands": [{ "id": "hello", "slash": "/hello", "title": "Say hello", "args": { "hint": "[name]" } }]
}
```

`public/index.html`:

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Hello</title></head>
<body><script src="assets/main.js" defer></script></body>
</html>
```

`src/main.ts`:

```ts
import { connectPlugin } from '@9hub/plugin-sdk/client';

void connectPlugin({
  commands: {
    async hello({ rawArgs }, hub) {
      await hub.cards.publish({ id: 'hello', title: 'Hello', bodyMarkdown: `Hello, ${rawArgs || 'world'}`, defaultExpanded: true });
    },
  },
});
```

### 3. Build and pack

```sh
npm install
npm run check
npm run pack
```

`pack` writes `release/hello-1.0.0.tgz` and prints its SHA-256; the archive holds the files at its root. Add the `dist` folder or an HTTPS link to the archive on the Plugins page, enable it, then type `/hello Ada`.

### Rules for the built files

- All frames load the same `entry`. Inspect `client.frame` to choose background, card, window, panel or settings UI. A background frame handles commands and actions; each surface has its own memory, so share data through storage or messages.
- Scripts must be files in the package. Inline scripts, inline event handlers, `eval` and scripts from other hosts are blocked. Inline styles work.
- Bundle a classic script (`--format=iife`), so the sandboxed frame needs no CORS to load it. Use relative paths.
- The frame has no origin: do not use `localStorage`, `sessionStorage`, IndexedDB or cookies; use `hub.storage`. Form submission, `alert`, `confirm`, pop-ups and direct downloads are blocked.
- For React, add `react` and `react-dom` to your dependencies and build with `--jsx=automatic --define:process.env.NODE_ENV='"production"'`.

## Add, update and remove a plugin

Changing plugins needs a paired browser. With browser pairing turned off (`NIU_PAIRING_MODE=off`) the Plugins page lists plugins but refuses every change.

- **Add:** choose **Add plugin** and enter an HTTPS `.tgz` link, or a folder on the hub machine. A folder is copied, or linked with **Link for development**. The plugin is added switched off.
- **Review:** the review screen shows the name, version, source, fingerprint, capabilities, network hosts, commands, domains and name conflicts, and says when a plugin is linked and therefore not pinned. Nothing runs until you select **Enable**. WORK is a separate checkbox, off by default.
- **Update:** started by you. A release link must stay on the same site, and a copied folder must be the same folder. A new plugin name, release address (even with identical files), capability, host, domain, command name, shortcut or image button waits for your approval; approving does not switch on a domain. A linked plugin serves the folder's new files at once, without the new permissions until you approve them.
- **Rollback:** an updated copy keeps the previous version, which one click restores.
- **Remove:** deletes 9hub's copy, never your folder, and asks whether to delete saved preferences. Other browsers delete theirs when they next open 9hub.

A settings surface appears under **Plugin Configuration** while the plugin runs in the current domain.

## Manifest

`manifest.json` is data only. The strict `parseManifestV2` and `parseManifestText` exports from `@9hub/plugin-sdk/v2` are the reference; unknown fields are rejected.

```json
{
  "id": "kanjilearn",
  "name": "Kanji Learn",
  "version": "1.0.0",
  "apiVersion": 2,
  "entry": "index.html",
  "domains": ["PERSONAL"],
  "capabilities": ["ade:cards", "storage"],
  "network": ["https://media.kanjialive.com"],
  "commands": [{
    "id": "kanji", "slash": "/kanji", "title": "Study kanji",
    "args": { "hint": "[show|next|quiz]", "choices": [{ "value": "next", "title": "Next kanji" }] }
  }],
  "surfaces": [{ "id": "card", "type": "card" }, { "id": "settings", "type": "settings" }]
}
```

| Field | Rules |
| --- | --- |
| `id`, `name`, `version`, `apiVersion` | Required. ID: lowercase ASCII letters/digits separated by single hyphens, max 64 characters; name: display text, max 64; version: semantic version, max 64; API version: number `2`. |
| `entry` | Required safe relative `.html` path inside the package; the file must exist. |
| `domains` | Required, nonempty, unique values from `PERSONAL`, `WORK`, `EXTRAS`. |
| `capabilities` | Required unique list from `agents:send`, `attachments`, `skills:read`, `storage`, `ade:cards`, `windows`, `prompt:attach`, `files:save`, `links:open`; it may be empty. |
| `description`, `network` | Optional description up to 280 characters; up to 10 HTTPS origins. The validator requires plain HTTPS origins with DNS names, no IPs or local names, at most 200 characters each. Host-specific address checks remain the host's responsibility. |
| `commands` | Optional, up to 20. Each has `id`, `title`, optional `slash`, `aliases`, `shortcut`, `args`. IDs are unique; title max 80; up to 4 aliases. |
| `imageActions` | Optional, up to 10 unique IDs, each with `id` and display `label` up to 40 characters. |
| `surfaces` | Optional, up to 10 unique IDs, each with `id`, `type` (`card`, `window`, `panel`, `settings`), optional `title` up to 80. Panels require a title; at most one settings surface. Card and window surfaces require their matching capability. |

Display text must be nonempty and excludes control characters, line separators and direction controls. Command shortcuts use modifiers plus an ASCII alphanumeric key, require Ctrl, Alt or Meta, must be unique and cannot claim a 9hub shortcut. Package limits are 25 MiB compressed, 100 MiB unpacked, 5,000 files, 240 UTF-8 bytes per path and 64 KiB for the manifest. Paths cannot escape the package or contain backslashes, empty, dot or dot-dot components. The packer refuses symlinks and special files.

A `name` or `id` that reads as 9hub or Niu-Heimar is refused (case, spaces and punctuation are ignored), and so is the name of a built-in plugin. Look-alike letters from other scripts are not detected, so 9hub also shows the plugin's ID where you confirm a link or a message.

## Commands and arguments

The SDK exports `parseCommandArgs`, `matchSlashCommand`, `normalizeLabel`, `labelHead` and `commandClaims` from `/v2`. The matcher is available in the SDK, the test host and 9hub's prompts and palette. Installed plugins declare their commands in the manifest and handle them in the background frame.

Declare `args: {}` to accept trailing text. Without `args`, only the exact label matches: `/annotate some text` remains an ordinary prompt. A command with `args` must have a `slash`; optional `hint` is display text up to 80 characters. Up to 20 optional choices have a one-word `value` up to 32 characters (no whitespace or double quotes) and display `title` up to 80; values are unique ignoring case. Choices are suggestions, not validation. Labels are at most 64 characters: slash followed by ASCII letters, digits, `_` or `-`, optionally followed by further words of those characters. Labels and each label-plus-choice claim must not collide within the manifest after whitespace and case normalization.

Matching trims the input, requires a leading slash and a single line, compares whole words case-insensitively with whitespace as separator, and picks the matching label with the most words. A word boundary is required: `/kanjix` does not match `/kanji`. `rawArgs` is the remaining trimmed text with case and quotes preserved. `args` splits whitespace; double quotes around a whole argument group words, with `\"` and `\\` escapes inside. Unclosed or misplaced quotes, single quotes and flags have no special meaning. For example `/KANJI add "hello world"` yields `rawArgs: 'add "hello world"'` and `args: ['add', 'hello world']`.

Handlers receive `CommandInvocation`: `source` is `prompt`, `palette` or `shortcut`; `label` is the declared matched slash or alias, and may be absent for a command without a slash; `rawArgs` and `args` are always present. Shortcuts use empty arguments. 9hub reserves the first word for 9hub and agent CLI commands, then enabled skills, then the first enabled plugin; the SDK matcher alone does not resolve cross-plugin or host ownership. On desktop, Enter runs a matching single-line command; Shift+Enter adds a line. On phones Enter adds a line and Send runs it. After Escape, Enter follows the existing Lead or worker behavior. Prompt text is restored on failure.

## Client and surfaces

```ts
import { connectPlugin } from '@9hub/plugin-sdk/client';

const client = await connectPlugin({
  commands: {
    async kanji(invocation, hub) {
      await hub.cards.publish({
        id: 'study', title: 'Study kanji',
        surface: { id: 'card', data: { query: invocation.rawArgs }, height: 120 },
        actions: [{ id: 'next', label: 'Next' }],
      });
    },
  },
  cardActions: { async next({ cardId }, hub) { await hub.cards.update(cardId, { badge: 'Next' }); } },
  setup(client) { client.on('context', ({ context }) => console.log(context.session)); },
});
```

The example requires `ade:cards` and a declared `card` surface. `connectPlugin` waits for the parent handshake, registers handlers before events begin, and returns a `PluginClient`. Commands, `imageActions` and `cardActions` are maps keyed by IDs and run in the background. Image handlers receive `{ name, mimeType, data: Blob, attachmentId?, targetHerdrId? }`. `setup` registers listeners; `beforeClose` can return false for a guarded window. Calls reject with `HubError` and a `code` on failure.

`client.frame` identifies the background or `{ role: 'surface', surface: { id, type }, instance }`. `client.context` contains session, authorized agents and skills, theme, `networkAllowed` and forwarded shortcuts. `client.data` contains surface data; `client.viewState` is restored state. Use `client.on(event, listener)` for `context`, `surface.data`, `visibility`, `window.state`, `card.dismiss`, `message`, `storage.changed` or `ping`; it returns an unsubscribe function. The listener and each action handler receive a `hub` bound to their starting session. A call after a session or domain change is refused; `client.for(session)` explicitly binds operations. `client.close()` closes the connection.

| Interface | Purpose and capability |
| --- | --- |
| `hub.cards.publish(card)`, `update(id, patch)`, `remove(id)`, `clear()` | `ade:cards`. Card requires `id` and `title`; optional badge, status, placement, Markdown, images, metadata, actions and a declared card surface with data. Actions are IDs handled in the background, not callbacks or React nodes. |
| `hub.windows.open(input)`, `update`, `focus`, `minimize`, `close` | `windows`. Open needs `id`, `title`, `surfaceId`; it can carry header, sizes and data. Reopening an ID focuses it. In the window frame, `client.setCloseGuard(true)` invokes `beforeClose` for user close; programmatic close does not. |
| `hub.storage.get/set/delete/keys` | `storage`. Asynchronous JSON values scoped by plugin and domain, in the browser. Other frames receive `storage.changed`. |
| `hub.attachments.upload(blob, name)`, `delete(id)` | `attachments`. Returned metadata includes ID, name, MIME type, size and image flag, never a hub path. Only attachments uploaded or given to the plugin may be used or deleted. |
| `hub.prompt.attach({ text, attachmentIds, targetHerdrId, focusPrompt })` | `prompt:attach`. Adds to the prompt; the user sends it. 9hub announces the addition and marks added text in the prompt. |
| `hub.agents.send(herdrId, { message, attachmentIds, skillSlug })` | `agents:send`; returns false if the user declines. Each message requires user confirmation; the dialog shows the plugin ID, and lets you view each attachment and see which ones the plugin created. Agent and skill context is empty without `agents:send` and `skills:read` respectively; sending a `skillSlug` also requires `skills:read`. |
| `hub.notify(message, kind)`, `hub.messages.send(data, to?)` | Notifications and messages to other frames in the same session; messages return the number delivered. Target can specify `role: 'background'`, `surface` and `instance`. |
| `hub.files.save(name, blob)`, `hub.links.open(url)` | `files:save` and `links:open`. Return a boolean. Both require user activation where reported, and must come from the surface that has the keyboard, or from the background frame while it runs a command, card action or image action the user started. Otherwise they fail with `gesture`. Links must be HTTPS and require confirmation. |

`hub.prompt.attach` and `hub.agents.send` turn CRLF and CR line endings into LF, and refuse text that contains invisible characters (control, format and similar characters other than newline and tab; single emoji joiners and variation selectors are allowed) with `bad_request`. `hub.agents.send` also fails with `unavailable` while the agent is waiting for your answer. The test host does neither the line-ending change nor the invisible-character check, and does not check where a file save or link comes from.

A `panel` surface appears in the right sidebar and a `window` surface in a floating window; 9hub draws the header with the plugin's name. A manifest's `imageActions` appear as buttons on image attachments in the prompts.

### Keyboard focus

A surface frame has the keyboard only after the user chose it: a mouse click in it, a tap, or Tab. 9hub marks the frame that has it. A script that takes the keyboard by itself, or in a frame that is hidden or scrolled out of sight, loses it again, and after three times in a minute the frame is closed with a Restart option. 9hub lays a transparent cover over each frame until the mouse reaches it; on a touch screen the first tap only chooses the frame. A card is at least 24 CSS pixels high. Do not rely on `autofocus` or `focus()` before the user is in your frame, and save files or open links from the frame the user clicked, not by passing a message to another one.

### Card and window fields

Unknown fields are refused, and TypeScript reports them with `tsc --noEmit` (esbuild does not).

| Object | Fields |
| --- | --- |
| Card | `id`, `title`, `badge`, `subtitle`, `icon`, `accent`, `status`, `statusLabel`, `placement`, `pinnable`, `collapsible`, `defaultExpanded`, `dismissible`, `dismissOnPrompt`, `targetHerdrId`, `bodyMarkdown`, `images`, `meta`, `actions`, `surface` |
| `status` | `idle`, `working`, `ready`, `done`, `warning`, `error` |
| `placement` | `inline`, `bottom`, `sticky` |
| `accent` | `blue`, `cyan`, `green`, `yellow`, `red`, `purple` |
| `images` item | `source` (raster `Blob`, `data:image/...;base64,` URL or `{ attachmentId }`), `alt`, `caption`, `width`, `height` |
| `meta` item | `label`, `value` |
| `actions` item | `id`, `label`, `icon`, `variant` (`default`, `primary`, `danger`), `disabled` |
| `surface` | `id` (a declared `card` surface), `data`, `height` |
| Window | `id`, `surfaceId`, `title`, `subtitle`, `icon`, `badge`, `badgeTone` (`muted`, `blue`, `yellow`, `green`, `red`), `defaultSize` and `minSize` (`{ width, height }`), `minimized`, `data` |

`dismissOnPrompt: true` (default `false`, SDK 2.1.0) closes the card after you send a prompt to the agent it is shown under: its `targetHerdrId`, or the Lead for a card without one. You can set it on publish or with `update`. A pinned card (`placement: 'sticky'`) stays until you unpin it and send another prompt. Plugin commands are not prompts. The card is hidden as soon as you send, and comes back if the send fails. The plugin receives `card.dismiss`, as when you close the card, once the send completes; that can be after the agent's reply. An older 9hub refuses the unknown field, so to support both, publish again without it if the publish fails.

Card and window `icon` values are the SDK's `AdeCardIcon` names; your editor lists them.

`client.setViewState(json)` saves per-surface state across reloads; `null` clears it. Card frames automatically report height, and can call `client.resize(height)`. The browser client reports activity, forwards host shortcuts and applies theme CSS variables `--hub-*`; `applyTheme: false` disables theme application. Call `preventDefault()` on a key event to retain a forwarded shortcut locally. 9hub acts on the listed shortcut, not on the key values the frame reports, and only shortly after the user clicked or typed; this includes Escape.

Limits include 5 cards and 4 windows per session, 3 actions and 8 raster images per card, 2 MiB per card image, 16 KiB card Markdown, 32 KiB JSON frame data, 8 KiB view state, 16 KiB prompt or agent message, and 10 attachments per message. A plugin may upload 100 MiB of attachments per hour in each open 9hub page; deleting does not give any back. Storage allows 200 keys, 128 characters per key, 192 KiB per value and 1 MiB per plugin/domain. Requests allow 256 KiB JSON plus blobs up to 25 MiB, with depth 16 and 10,000 payload nodes; rate and pending-request limits also apply. See `LIMITS`, `TIMEOUTS` and `RATE_LIMITS` in `/v2` for the exact checks.

## React and testing

`@9hub/plugin-sdk/react` exports `PluginClientProvider`, `useHub`, `useHubContext`, `useSurfaceData`, `useHubEvent`, `useStorage` and `useViewState`. Wrap the UI in `<PluginClientProvider client={client}>`. `useStorage(key, initial)` returns `[value, set, { loading, error }]`; updates are optimistic and errors are reported. `useViewState(initial)` returns `[value, set]`. Bundle React with the plugin.

```ts
import { createTestHost } from '@9hub/plugin-sdk/test-host';
import { background } from './plugin';
import manifest from './manifest.json';

const host = createTestHost({ manifest });
await host.start(background);
await host.runCommandText('/kanji next');
console.log(host.cards.get('study'));
host.close();
```

Use the actual manifest and handlers for your plugin, with `background` being the options you pass to `connectPlugin`, exported from a module without DOM code. The test host simulates the protocol; it does not replace trying the plugin in 9hub. `runCommandText` returns false when no command matches; `runCommand` accepts an explicit invocation. `openSurface`, `clickCardAction`, `runImageAction`, `requestWindowClose` and `switchSession` exercise other paths. Inspect `cards`, `windows`, `storage`, `sends`, `prompts`, `notifications`, `events` and `refused`. Supply fixtures and a `confirm` callback to test declined sends. Rate limiting is off by default; pass a limiter from `createRateLimiter` to test it. See the SDK sample tests for a complete example.

## Security and WORK

9hub uses sandboxed frames and a private message channel, checks requests for shape, size, rate, capability, session and domain, and gives each surface separate memory. You review a plugin's declared capabilities, hosts and domains before enabling it. A declared network origin can receive data the plugin sees. A page can also ask the browser to look up or connect to a host early with `rel=dns-prefetch` or `rel=preconnect`; whether the frame policy stops that has not been tested. A plugin cannot assume access to the hub page, API, cookies, credentials or terminals. These limits are not airtight: they have been checked in Chromium only, not in Firefox, Safari or iOS. Add only plugins whose author you trust.

WORK requires a separate user opt-in and a `WORK` domain declaration; the declared network hosts are removed in WORK. That narrows what a plugin can send; it does not guarantee that nothing leaves. Keep personal MCPs `github` and `notebooklm-mcp` and the `gh` CLI blocked in WORK. Agent sends require confirmation of the full message and target each time. No plugin server process is managed by 9hub.

Browser limits plugin authors will meet:

- There is no WebRTC. 9hub adds a short guard to every package script that removes it, because a content security policy does not stop it. The guard is a mitigation, not a guarantee. A `<script crossorigin>` without `type="module"` does not run.
- The background frame is hidden and must not take the keyboard focus; 9hub stops a frame that does.
- The screen lock removes every frame. Surfaces load again after unlocking and the background starts again on its next use, so keep anything that must survive in storage or view state.
- A frame that stops responding is removed along with the plugin's other frames.
- A frame cannot leave the plugin's files: 9hub's page policy blocks it, and the hub refuses `/api`, `/mcp` and `/ws` requests from a sandboxed frame where the browser says so (HTTPS or localhost).

## Migrating from the v1 vendored plan

1. Move plugin source, data and build to its own repository. Replace the host registration, `vendor/` lock and host rebuild plan with a static package added on the Plugins page.
2. Depend on the SDK 2.0 archive as a normal dependency and bundle it and the plugin's framework. Do not use a host React or SDK peer as the runtime contract.
3. Replace `definePlugin` functions and React `renderBody`/window render callbacks with `manifest.json`, background handlers and surface frames. Replace `host.publishCard` with `hub.cards.publish`, window handles with `hub.windows` methods, and component settings with a declared settings surface.
4. Replace synchronous preferences or direct `localStorage` with asynchronous `hub.storage`; use surface view state for transient reload state. Move image and prompt operations to the typed attachment bridge. Declare network origins needed for media and handle WORK without them.
5. Declare `args` on commands that accept text, use `invocation.rawArgs` or `invocation.args`, and validate plugin-specific values. Test with `createTestHost`, then check and pack the static directory. Then add the folder or archive on the Plugins page and check it in 9hub; the test host does not stand in for that.

## Built-in plugins: API v1

AnnotateImg remains built in and runs inside the 9hub page with `apiVersion: 1`; v1 is closed to new external plugins. Its in-process `definePlugin`, `PluginHost`, React render functions and `@9hub/plugin-sdk/testing` fake host remain separate from the v2 frame interface. In-page code has the app's privileges, so capability wrappers catch mistakes but do not replace code review.
