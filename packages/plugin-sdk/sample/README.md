# Tally: a sample 9hub plugin

One slash command with arguments, a card surface, a settings surface and stored
data, with no UI framework. `src/plugin.ts` holds the behaviour and
`src/main.ts` the DOM. `public/manifest.json` is what 9hub reads before any
plugin code runs.

| Input | Result |
|---|---|
| `/tally coffee` | Adds one step to "coffee" and shows the card |
| `/tally show` or `/tally` | Shows the card |
| `/tally reset` | Clears the counts |

## Build and pack

First build the SDK archive: `npm run pack` in `packages/plugin-sdk`. Then here:

```sh
npm install
npm run typecheck
npm run pack
```

`release/tally-1.0.0.tgz` is the file to add on 9hub's Plugins page. The `dist`
folder can also be added or linked directly.

A plugin in its own repository works the same way: depend on the SDK archive,
bundle everything into static files, and include `manifest.json`.

## Test

`createTestHost` from `@9hub/plugin-sdk/test-host` runs the handlers against an
in-memory 9hub. See `packages/plugin-sdk/test/sample.test.ts`.
