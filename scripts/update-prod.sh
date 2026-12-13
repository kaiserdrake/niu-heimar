#!/usr/bin/env bash
# Brings the PRODUCTION checkout up to origin/main: pull, install, check, build, restart,
# and go back to the previous version if any of that fails. See docs/DEPLOY.md.
#
#   scripts/update-prod.sh           # deploy if main has moved
#   scripts/update-prod.sh --force   # rebuild and restart even if it has not
set -euo pipefail

SERVICE="niu-hub.service"

die() { echo "update-prod: $*" >&2; exit 1; }

# Each step is chained because "set -e" is ignored inside a function used in a condition.
build() { npm ci && npm run typecheck && npm test && npm run build; }

healthy() {
  local port
  port="$(sed -n 's/^HUB_PORT=//p' .env 2>/dev/null | tail -1)"
  for _ in $(seq 1 30); do
    curl -fsS --max-time 2 "http://127.0.0.1:${port:-8765}/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

release() { build && systemctl --user restart "$SERVICE" && healthy; }

# Everything runs from main() so bash has read the whole script before the pull replaces it.
main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  # shellcheck source=prod-env.sh
  . scripts/prod-env.sh

  # A development checkout must never be deployed from: require an explicit marker.
  [[ -f .git/niu-prod ]] || die "this is not marked as a production checkout (touch .git/niu-prod; see docs/DEPLOY.md)"
  exec 9>.git/niu-update.lock
  flock -n 9 || die "another update is running"
  [[ "$(git branch --show-current)" == "main" ]] || die "not on main"
  [[ -z "$(git status --porcelain)" ]] || die "the checkout has local changes; prod must stay clean"

  git fetch --quiet origin main || die "cannot fetch origin/main"
  local target deployed
  target="$(git rev-parse origin/main)"
  # The last commit that built AND answered, so an interrupted run is retried.
  deployed="$(cat .git/niu-deployed 2>/dev/null || true)"
  if [[ "${1:-}" != "--force" && "$deployed" == "$target" ]]; then
    echo "Already up to date (${target:0:7})."
    return 0
  fi

  git merge --ff-only --quiet "$target" || die "main has diverged from origin/main"
  if release; then
    echo "$target" > .git/niu-deployed
    echo "Deployed ${target:0:7}."
    return 0
  fi

  [[ -n "$deployed" && "$deployed" != "$target" ]] || die "release of ${target:0:7} failed; there is no earlier version to return to"
  echo "Release of ${target:0:7} failed; returning to ${deployed:0:7}..." >&2
  git reset --keep --quiet "$deployed"
  release || die "the rollback failed too: check 'journalctl --user -u $SERVICE'"
  die "rolled back to ${deployed:0:7}; ${target:0:7} was not deployed"
}

main "$@"
