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

- [ ] Decide on access control. **The PIN only locks the web screen; the hub API has no
      server-side authentication.** Anyone who can reach the port can run agents and
      terminals. Keep `HUB_HOST=127.0.0.1` and publish only over the tailnet, and add API
      authentication if others share the tailnet.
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

mkdir -p ~/.config/systemd/user
cp deploy/niu-hub.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable niu-hub.service
scripts/update-prod.sh         # builds, starts and checks the hub
loginctl enable-linger "$USER" # start at boot without logging in
```

Publish on the tailnet (already configured on `midgard`, port 8443):

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:8765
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
