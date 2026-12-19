# Production deployment (Ubuntu)

**Status: planned, not deployed.** niu-heimar is still in development. The files below are
ready for review; the built hub and the service have never been run on a real host.

## Layout

| | Development | Production |
|---|---|---|
| Checkout | `~/WORKSPACE/PERSONAL/niu-heimar` | `~/apps/niu-heimar` (clean clone of `main`) |
| Run by | `npm run dev` | `niu-hub.service` (systemd user service) |
| Port | 8766 (hub), 5173 (web) | 8765 (hub serves the web app too) |
| State | `~/.local/state/niu-heimar-ide` | `~/.local/state/niu-heimar-prod` |

Files: `deploy/niu-hub.service`, `scripts/start-prod.sh`, `scripts/update-prod.sh`,
`scripts/prod-env.sh`.

## Before the first deploy

- [x] **Browser pairing authentication**: new browsers and remote clients must redeem a
      one-time host pairing code (`npm run pair`) before any `/api/*`, `/ws/*`, or `/mcp*`
      request is accepted (paired clients receive an `HttpOnly` cookie stored in
      `$NIU_STATE_DIR/pairing.json`). Keep `HUB_HOST=127.0.0.1` and publish only over the
      tailnet. The 4-digit PIN remains an additional unattended-screen lock.
- [ ] Retire `niu-dash.service`: its program no longer exists, it restarts in a loop, and it
      is set to port 8765.
- [ ] Test running development and production together. They share one `hc` server, so each
      may list the other's agents.
- [ ] Make sure `git fetch` works without a prompt (SSH key usable without a login session,
      needed for a timer).
- [ ] Push everything production should have to `main`.

## First deploy

```bash
git clone git@github.com:kaiserdrake/niu-heimar.git ~/apps/niu-heimar
cd ~/apps/niu-heimar
touch .git/niu-prod            # allows update-prod.sh to run here
npm run onboard                # creates .env and config/*.json
# In .env: HUB_HOST=127.0.0.1, HUB_PORT=8765,
#          NIU_STATE_DIR=~/.local/state/niu-heimar-prod, HERDR_BIN=hc
# Copy your own config/*.json over from development if wanted.

# Install, enable, and configure linger via helper script:
npm run prod:install-service -- --no-start
scripts/update-prod.sh --force # builds, starts and checks the hub

# (Equivalent manual steps:
#   mkdir -p ~/.config/systemd/user
#   cp deploy/niu-hub.service ~/.config/systemd/user/
#   systemctl --user daemon-reload
#   systemctl --user enable niu-hub.service
#   loginctl enable-linger "$USER"
# )
```

Publish on the tailnet at `https://<tailscale-hostname>:9082`:

```bash
scripts/setup-tailscale.sh
# Or, with the default hub port:
tailscale serve --bg --https=9082 http://127.0.0.1:8765
# Inspect or remove the configured port:
scripts/setup-tailscale.sh --status
scripts/setup-tailscale.sh --remove
```

## Browser pairing and host cleanup

### Browser pairing

Every new browser or remote client connection requires a one-time pairing code generated on
the host. Direct loopback CLI/agent calls from the host itself (e.g. `curl` to
`127.0.0.1:<HUB_PORT>` without browser headers) continue to work without a cookie.

```bash
npm run pair                                    # generate a 10-minute one-time code
npm run pair -- code --ttl 15 --label "Laptop"  # custom TTL and label
npm run pair -- list                            # list paired browsers & pending codes
npm run pair -- revoke <client-id|all>          # revoke one or all paired browsers
npm run pair -- status                          # show state file path and mode
```

Optional `.env` settings:
- `NIU_PAIRING_MODE=all` (default: require pairing for all browsers and remote clients; set `remote` to exempt localhost browsers in dev, or `off` to disable)
- `NIU_PUBLIC_URL=https://<tailscale-hostname>:9082` (printed by `npm run pair` and allowed by CORS)
- `TAILSCALE_SERVE_PORT=9082` (used by `scripts/setup-tailscale.sh` and `npm run pair`)

### Host agent & task cleanup

To stop all running agents, close session PTYs, cancel active automations, and clear stuck
agent/automation rows from the host (works both when the hub is running and offline):

```bash
npm run cleanup                  # clean up all running agents & tasks
npm run cleanup -- --dry-run     # preview what would be stopped/cleaned
npm run cleanup -- --session <id> # scope cleanup to a single session
```

## Updating

```bash
~/apps/niu-heimar/scripts/update-prod.sh
```

It does nothing if `main` has not moved. Otherwise it pulls, runs `npm ci`, typechecks,
tests, builds, restarts the service and checks `/api/health`. If a step fails, it rebuilds
and restarts the last version that worked.

- The build replaces files while the old hub is running, so reload the browser afterwards
  and expect a short disruption.
- If `deploy/niu-hub.service` changes, copy it again and run `daemon-reload`.
- Do not use **Settings → Updates → self-update** for production. It skips the pull when the
  checkout is dirty, carries on when the pull fails, upgrades tools, and restarts
  `niu-hub.service` from whichever checkout it is run in.

A timer that runs the update automatically can be added once manual updates are trusted.

## After a reboot

The service starts the `hc` server and then the hub. Processes that were running are gone;
`hc` reports that it resumes kept terminals or opens shells (not yet tested).

## Checks

```bash
systemctl --user status niu-hub
journalctl --user -u niu-hub -f
curl http://127.0.0.1:8765/api/health
```
