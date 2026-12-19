#!/usr/bin/env bash
# Installs and manages the systemd user service (niu-hub.service) for production.
# See docs/DEPLOY.md.
set -euo pipefail

SERVICE="niu-hub.service"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_SRC="$REPO_DIR/deploy/$SERVICE"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_DEST="$UNIT_DIR/$SERVICE"

usage() {
  cat <<EOF
Usage: $(basename "$0") [--force] [--no-start] | --status | --uninstall | --help

Installs $SERVICE as a systemd user service pointing at this checkout.

Options:
  --force      Skip the .git/niu-prod production checkout marker check
  --no-start   Install and enable the service without starting/restarting it
  --status     Show systemctl --user status for $SERVICE
  --uninstall  Stop, disable, and remove $UNIT_DEST
  --help       Show this help message
EOF
}

ACTION="install"
FORCE=0
NO_START=0

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-start) NO_START=1 ;;
    --status) ACTION="status" ;;
    --uninstall) ACTION="uninstall" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

case "$ACTION" in
  status)
    exec systemctl --user status "$SERVICE" --no-pager
    ;;
  uninstall)
    systemctl --user stop "$SERVICE" 2>/dev/null || true
    systemctl --user disable "$SERVICE" 2>/dev/null || true
    rm -f "$UNIT_DEST"
    systemctl --user daemon-reload
    echo "Removed $UNIT_DEST."
    exit 0
    ;;
esac

if [[ ! -f "$UNIT_SRC" ]]; then
  echo "Missing unit template: $UNIT_SRC" >&2
  exit 1
fi

if [[ "$FORCE" -eq 0 && ! -f "$REPO_DIR/.git/niu-prod" ]]; then
  echo "Refusing to install from a non-production checkout ($REPO_DIR)." >&2
  echo "Clone main to ~/apps/niu-heimar and run 'touch .git/niu-prod', or pass --force." >&2
  exit 1
fi

mkdir -p "$UNIT_DIR"

# Render unit file using the actual checkout path (replaces %h/apps/niu-heimar).
escaped_dir="${REPO_DIR//&/\\&}"
sed "s|%h/apps/niu-heimar|$escaped_dir|g" "$UNIT_SRC" > "$UNIT_DEST"
echo "Installed $UNIT_DEST (checkout: $REPO_DIR)."

systemctl --user daemon-reload
systemctl --user enable "$SERVICE"
echo "Enabled $SERVICE."

if command -v loginctl >/dev/null 2>&1; then
  if loginctl enable-linger "$USER" 2>/dev/null; then
    echo "Enabled lingering for $USER (starts at boot without login)."
  else
    echo "Note: could not enable lingering automatically. Run: sudo loginctl enable-linger $USER" >&2
  fi
fi

if [[ "$NO_START" -eq 1 ]]; then
  echo "Skipped starting service (--no-start)."
  exit 0
fi

if [[ -f "$REPO_DIR/apps/hub/dist/server.js" && -f "$REPO_DIR/apps/web/dist/index.html" ]]; then
  systemctl --user restart "$SERVICE"
  port="$(sed -n 's/^HUB_PORT=//p' "$REPO_DIR/.env" 2>/dev/null | tail -1)"
  port="${port:-8765}"
  for _ in $(seq 1 15); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      echo "$SERVICE is running and healthy on http://127.0.0.1:${port}."
      exit 0
    fi
    sleep 1
  done
  echo "$SERVICE was started, but /api/health on port ${port} did not respond yet. Check: journalctl --user -u $SERVICE -f" >&2
  exit 1
else
  echo "Build artifacts not found yet. Run 'scripts/update-prod.sh --force' (or 'npm run build && systemctl --user start $SERVICE') to build and start."
fi
