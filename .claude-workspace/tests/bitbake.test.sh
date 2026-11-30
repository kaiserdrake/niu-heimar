#!/usr/bin/env bash
# Runs the local_bitbake tests (niu_bitbake, niu-bitbake, niu-agent bitbake, MCP tools). Fake bitbake, fake Ollama, no network.
set -uo pipefail
exec python3 "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/bitbake_test.py"
