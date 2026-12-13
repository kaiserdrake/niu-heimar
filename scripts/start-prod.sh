#!/usr/bin/env bash
# Starts the built hub (which also serves the built web app). Used by deploy/niu-hub.service.
# See docs/DEPLOY.md.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source=prod-env.sh
. scripts/prod-env.sh

for f in apps/hub/dist/server.js apps/web/dist/index.html; do
  [[ -f "$f" ]] || { echo "Missing $f: run scripts/update-prod.sh --force first." >&2; exit 1; }
done

# After a reboot the hc core is stopped; it takes this environment when started.
"${HERDR_BIN:-hc}" server start >/dev/null 2>&1 || true

exec node apps/hub/dist/server.js
