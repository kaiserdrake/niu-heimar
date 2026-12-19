#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ -f .env ]]; then
  set -a
  source .env
  set +a
fi
HUB_PORT="${HUB_PORT:-8765}"
TAILSCALE_SERVE_PORT="${TAILSCALE_SERVE_PORT:-9082}"

case "${1:-}" in
  ''|--status|--remove) ;;
  *) echo "Usage: $0 [--status|--remove]" >&2; exit 2 ;;
esac
if (( $# > 1 )); then echo "Usage: $0 [--status|--remove]" >&2; exit 2; fi

dns_name="$(tailscale status --json | node -e '
let input = "";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  try {
    const name = JSON.parse(input).Self?.DNSName?.replace(/\.$/, "");
    if (!name) throw new Error("Self.DNSName is empty");
    process.stdout.write(name);
  } catch (error) {
    console.error(`Unable to determine Tailscale hostname: ${error.message}`);
    process.exitCode = 1;
  }
});')"
url="https://${dns_name}:${TAILSCALE_SERVE_PORT}"

serve() {
  local output status
  if output="$(tailscale serve "$@" 2>&1)"; then
    [[ -z "$output" ]] || printf '%s\n' "$output"
  else
    status=$?
    printf '%s\n' "$output" >&2
    if [[ "$output" =~ [Pp]ermission|[Aa]ccess[[:space:]]denied|[Oo]perator|[Ss]udo ]]; then
      printf 'Tailscale Serve may require permission. Run sudo tailscale set --operator=%s, or re-run this script with sudo.\n' "${SUDO_USER:-${USER:-$(id -un)}}" >&2
    fi
    return "$status"
  fi
}

case "${1:-}" in
  --status) serve status; printf 'Expected URL: %s\n' "$url" ;;
  --remove) serve "--https=${TAILSCALE_SERVE_PORT}" off ;;
  *) serve --bg "--https=${TAILSCALE_SERVE_PORT}" "http://127.0.0.1:${HUB_PORT}"; printf '%s\n' "$url" ;;
esac
