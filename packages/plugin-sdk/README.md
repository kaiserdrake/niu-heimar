# @9hub/plugin-sdk 1.0.0

API v1 is the contract between reviewed framework plugins and 9hub. The SDK
package has its own semantic version. Keep changes compatible within API v1.
A breaking change needs a coordinated API version bump. The registry can
list an incompatible manifest but must leave its contributions inactive.

## Build a private archive

From this directory in a checkout with the app dependencies installed, run

```sh
npm run typecheck
npm test
npm run pack
```

The pack script runs `tsc && npm pack --pack-destination dist`. TypeScript
emits ESM and declarations into dist/lib. The archive is
`dist/9hub-plugin-sdk-1.0.0.tgz`. The web app aliases both entry points
directly to src. No workspace registration or package installation is needed
in 9hub.

## Standalone plugin

Confirm redistribution rights before sharing. Check the approved archive's
hash, place it in the plugin repo's sdk/ directory and commit it with the
plugin's lockfile. Use these entries in the plugin package.json, alongside
its TypeScript and test tooling.

```json
{
  "peerDependencies": {
    "@9hub/plugin-sdk": "^1.0.0",
    "react": "^18.3.1"
  },
  "devDependencies": {
    "@9hub/plugin-sdk": "file:sdk/9hub-plugin-sdk-1.0.0.tgz",
    "react": "18.3.1",
    "@types/react": "^18.3.18"
  }
}
```

Run `npm install` in the plugin repo to refresh its lockfile, then use
`npm ci` on clean checkouts. Use TypeScript Bundler or NodeNext resolution
and DOM types. Keep React and the SDK external in production so the host
supplies both. Import the testing subpath only in tests and the harness.

```ts
import { definePlugin, validateManifest } from '@9hub/plugin-sdk';
import { createFakeHost } from '@9hub/plugin-sdk/testing';

const plugin = definePlugin({
  id: 'hello', name: 'Hello', version: '1.0.0', apiVersion: 1,
  domains: ['PERSONAL'], capabilities: ['storage'],
  commands: [{
    id: 'open', title: 'Hello', slash: '/hello',
    run({ host }) { host.openDialog(() => 'Hello'); },
  }],
});
const errors = validateManifest(plugin);
if (errors.length) throw new Error(errors.join(', '));
const host = createFakeHost({
  pluginId: plugin.id, domain: 'PERSONAL',
  enforceCapabilities: true, capabilities: plugin.capabilities,
});
plugin.commands[0].run({ host });
```

## Host conventions

Plugin ids use lowercase ASCII letters and digits separated by single
hyphens. The validator checks required metadata and command collisions
within a plugin. The registry handles cross-plugin collisions. The hub
validates iframe URLs. Supply a panel title, using the plugin name for a
saved iframe with no title. Settings load a default React component that
receives `{ host }`. Image actions receive a file, blob or URL plus the
image name and optional original attachment id.

Use `wrapHost(host, capabilities)` for reviewed framework code. It checks
agent listing and sending against `agents:send`, uploads and deletes against
`attachments`, skill listing against `skills:read` and preference access
against `storage`. These checks catch mistakes. Code review remains essential.
The host handles `panels:alert` separately and never passes a host to frames.

Pass the fake host session, eligible agents and allowed skills as fixtures.
Busy targets can receive sends. Blocked targets reject them. Inspect
`uploads`, `sends` and `deletes` for successful operations. Set `sendError`
to an Error to simulate failure and clear it with undefined to retry.
Call `switchSession({ id, domain })` to exercise a stale host. Create a new
host for the next session. Share a storage Map between instances to test
plugin and domain isolation. Store preferences only.
