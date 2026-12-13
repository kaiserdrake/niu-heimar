# Sourced by the production scripts. systemd user services start with a bare PATH,
# so load nvm's Node and add the directories that hold hc and the agent CLIs.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  set +u
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  set -u
fi
export PATH="$PATH:$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.herdr/bin"
