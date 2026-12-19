#!/usr/bin/env bash
# ==============================================================================
# niu-heimar — Declarative Dependency Installer & Self-Updater
# Reads config/dependencies.json (+ optional config/dependencies.local.json)
#
# Usage:
#   ./scripts/setup-deps.sh                  # Install missing required deps + sync configs + npm install
#   ./scripts/setup-deps.sh --check          # Health check table only (no changes)
#   ./scripts/setup-deps.sh --upgrade        # Install missing & update installed deps
#   ./scripts/setup-deps.sh --include-optional  # Also install optional CLIs (claude, opencode, gh, glab, tmux)
#   ./scripts/setup-deps.sh --only agy       # Install/update a single dependency ID
#   ./scripts/setup-deps.sh --yes            # Run dependency commands without stdin or sudo prompts
#   ./scripts/setup-deps.sh --self-update    # git pull --ff-only + sync configs + upgrade deps + npm install + build + restart service
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.herdr/bin:$PATH"

MODE="install"
INCLUDE_OPTIONAL=0
UPGRADE=0
ONLY_ID=""
AUTO_YES=0
SELF_UPDATE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check|doctor) MODE="check" ;;
    --upgrade) UPGRADE=1 ;;
    --include-optional|--all) INCLUDE_OPTIONAL=1 ;;
    --only) ONLY_ID="${2:-}"; shift ;;
    --yes|-y) AUTO_YES=1 ;;
    --self-update) SELF_UPDATE=1; UPGRADE=1 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# Bootstrap Node.js if running on a brand-new host without node on PATH
if ! command -v node >/dev/null 2>&1; then
  if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
    # shellcheck disable=SC1091
    . "$HOME/.nvm/nvm.sh"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "==> Node.js not found. Bootstrapping nvm + Node 22..."
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh"
  nvm install 22
  nvm alias default 22
fi

if [[ "$SELF_UPDATE" -eq 1 ]]; then
  echo "==> [self-update] Checking git workspace..."
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    if [[ -z "$(git status --porcelain)" ]]; then
      git pull --ff-only || echo "Warning: git pull --ff-only skipped (no upstream or diverged)."
    else
      echo "==> Working tree has local edits; skipping git pull to avoid clobbering changes."
    fi
  fi
fi

# Run manifest-driven check/install/update via Node (zero jq dependency)
NIU_MODE="$MODE" \
NIU_INCLUDE_OPTIONAL="$INCLUDE_OPTIONAL" \
NIU_UPGRADE="$UPGRADE" \
NIU_ONLY_ID="$ONLY_ID" \
NIU_AUTO_YES="$AUTO_YES" \
node - <<'NODE_EOF'
const { execSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mode = process.env.NIU_MODE || 'install';
const includeOptional = process.env.NIU_INCLUDE_OPTIONAL === '1';
const upgrade = process.env.NIU_UPGRADE === '1';
const unattended = process.env.NIU_AUTO_YES === '1';
const onlyId = (process.env.NIU_ONLY_ID || '').trim();
const platform = process.platform === 'darwin' ? 'darwin' : 'linux';

const manifestPath = path.join(process.cwd(), 'config/dependencies.json');
const localPath = path.join(process.cwd(), 'config/dependencies.local.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

if (fs.existsSync(localPath)) {
  const local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
  if (Array.isArray(local.dependencies)) {
    const byId = new Map(manifest.dependencies.map((d) => [d.id, d]));
    for (const item of local.dependencies) byId.set(item.id, item);
    manifest.dependencies = Array.from(byId.values());
  }
}

const extraPaths = (manifest.pathDirs || []).map((p) =>
  p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
);
const env = {
  ...process.env,
  PATH: [...new Set([...extraPaths, ...(process.env.PATH || '').split(':')])].join(':'),
};

function runShell(cmd) {
  return spawnSync('bash', ['-lc', cmd], { env, encoding: 'utf8' });
}

function runDependency(cmd) {
  // Settings has no terminal for sudo. Fail the whole command on sudo failure
  // so an authentication error cannot trigger a fallback installer (e.g. glab).
  const prelude = unattended ? `
    sudo() {
      command sudo -n "$@" || {
        local code=$?
        echo "Unattended sudo failed. Retry from the project directory in a terminal without --yes." >&2
        exit "$code"
      }
    }
  ` : '';
  return spawnSync('bash', ['-lc', prelude + cmd], {
    env,
    stdio: [unattended ? 'ignore' : 'inherit', 'inherit', 'inherit'],
  });
}

function parseSemver(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text || '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function semverGte(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// 1. Sync config templates without overwriting existing user configs
if (mode !== 'check') {
  for (const tpl of manifest.configTemplates || []) {
    if (fs.existsSync(tpl.example) && !fs.existsSync(tpl.target)) {
      fs.mkdirSync(path.dirname(tpl.target), { recursive: true });
      fs.copyFileSync(tpl.example, tpl.target);
      if (tpl.mode) {
        try { fs.chmodSync(tpl.target, parseInt(tpl.mode, 8)); } catch {}
      }
      console.log(`==> Scaffolded ${tpl.target} from ${tpl.example}`);
    }
  }
}

// 2. Check & install/update dependencies
const deps = onlyId
  ? manifest.dependencies.filter((d) => d.id === onlyId)
  : manifest.dependencies;

if (onlyId && deps.length === 0) {
  console.error(`Dependency ID not found in config/dependencies.json: ${onlyId}`);
  process.exit(1);
}

let missingRequired = 0;
const authHints = [];

console.log('\nID             STATUS     VERSION / INFO');
console.log('------------------------------------------------------------------------');

for (const dep of deps) {
  const chk = runShell(dep.checkCmd);
  const installed = chk.status === 0;
  const verLine = ((chk.stdout || chk.stderr || '').split('\n')[0] || '').trim();

  let versionOk = installed;
  if (installed && dep.minVersion) {
    const cur = parseSemver(verLine);
    const min = parseSemver(dep.minVersion);
    if (cur && min && !semverGte(cur, min)) versionOk = false;
  }

  const shouldInstall =
    mode !== 'check' &&
    (!versionOk && (dep.required || includeOptional || Boolean(onlyId)));
  const shouldUpgrade =
    mode !== 'check' && upgrade && versionOk && (dep.required || includeOptional || Boolean(onlyId));

  let statusLabel = versionOk ? 'OK' : dep.required ? 'MISSING' : 'OPTIONAL';
  let info = versionOk ? verLine : 'not installed';

  if (shouldInstall || shouldUpgrade) {
    const map = shouldUpgrade ? (dep.update || dep.install) : dep.install;
    const cmd = map?.[platform] || map?.any;
    if (cmd) {
      console.log(`==> ${shouldUpgrade ? 'Updating' : 'Installing'} ${dep.id}: ${dep.name}`);
      const res = runDependency(cmd);
      if (onlyId) statusLabel = 'FAILED';
      if (res.status === 0) {
        const rechk = runShell(dep.checkCmd);
        if (rechk.status === 0) {
          statusLabel = shouldUpgrade ? 'UPDATED' : 'INSTALLED';
          info = ((rechk.stdout || rechk.stderr || '').split('\n')[0] || 'ok').trim();
          if (dep.authHint) authHints.push(`${dep.id}: ${dep.authHint}`);
        }
      } else {
        statusLabel = 'FAILED';
        info = `exit code ${res.status}`;
        if (unattended && /^[a-zA-Z0-9_-]+$/.test(dep.id)) {
          console.error(`Terminal retry: bash scripts/setup-deps.sh --only ${dep.id}${shouldUpgrade ? ' --upgrade' : ''}`);
        }
      }
    }
  }

  if (onlyId && statusLabel === 'FAILED') process.exitCode = 1;
  if (statusLabel === 'MISSING' || statusLabel === 'FAILED') {
    if (dep.required) missingRequired++;
  }

  console.log(`${dep.id.padEnd(14)} ${statusLabel.padEnd(10)} ${info}`);
}

console.log('------------------------------------------------------------------------');
if (authHints.length > 0) {
  console.log('\nInteractive auth reminders:');
  for (const h of authHints) console.log(`  - ${h}`);
}

if (mode === 'check' && missingRequired > 0) {
  console.log(`\nRun \`npm run setup\` to install ${missingRequired} missing required dependency(ies).`);
}
NODE_EOF

if [[ "$MODE" != "check" && -z "$ONLY_ID" ]]; then
  echo "==> Syncing npm workspace dependencies..."
  npm install

  if [[ "$SELF_UPDATE" -eq 1 ]]; then
    echo "==> Typechecking & building niu-heimar..."
    npm run typecheck
    npm run build

    if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet niu-hub.service 2>/dev/null; then
      echo "==> Restarting systemd --user niu-hub.service..."
      systemctl --user restart niu-hub.service
    fi
  fi
fi

echo "==> Done."
