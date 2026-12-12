#!/usr/bin/env node
/**
 * niu-heimar — System Doctor, Auto-Remediator & Onboarding Guide
 *
 * Runs standalone from the backend/CLI even when Hub, Web UI, or settings are
 * broken or unconfigured. Automatically fixes safe issues (scaffolding configs,
 * tightening .env permissions, creating state/vault directories, syncing npm
 * packages, installing missing required CLIs via scripts/setup-deps.sh), runs
 * scripts/healthcheck.mjs, audits all dependencies/auth, and prints only the
 * results + steps that require user interaction or first-time onboarding.
 *
 * Usage:
 *   npm run healthcheck                      # Diagnose + auto-fix safe issues + report
 *   npm run onboard                          # First-time deployment doctor + onboarding guide
 *   npm run healthcheck -- --check           # Read-only diagnostics (no modifications)
 *   npm run healthcheck -- --no-install      # Fix configs/dirs/perms, skip dep installs
 *   npm run healthcheck -- --include-optional # Also install optional CLIs
 *   npm run healthcheck -- --json            # Machine-readable JSON output
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    fix: true,
    installDeps: true,
    includeOptional: false,
    onboard: false,
    json: false,
    timeoutMs: 3000,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--no-fix') opts.fix = false;
    else if (arg === '--no-install') opts.installDeps = false;
    else if (arg === '--include-optional' || arg === '--all') opts.includeOptional = true;
    else if (arg === '--onboard') opts.onboard = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--timeout' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0) opts.timeoutMs = parsed;
    } else if (arg.startsWith('--timeout=')) {
      const parsed = Number(arg.slice('--timeout='.length));
      if (Number.isFinite(parsed) && parsed > 0) opts.timeoutMs = parsed;
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`niu-heimar — System Doctor & Onboarding Guide

Usage:
  npm run healthcheck [-- [options]]
  npm run onboard
  ./scripts/niu-healthcheck.mjs [options]

Options:
  --check, --no-fix   Diagnostic-only mode (do not modify files or install deps)
  --no-install        Auto-fix configs/dirs/perms, but skip npm/CLI installs
  --include-optional  Also install optional CLIs (claude, opencode, ollama, tmux, gh, glab)
  --onboard           Always display the full first-time onboarding settings guide
  --json              Output machine-readable JSON
  --timeout <ms>      HTTP healthcheck timeout in ms (default: 3000)
  -h, --help          Show this help message
`);
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

function loadDotEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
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

function loadManifest() {
  const manifestPath = path.join(ROOT_DIR, 'config/dependencies.json');
  const localPath = path.join(ROOT_DIR, 'config/dependencies.local.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (fs.existsSync(localPath)) {
    const local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    if (Array.isArray(local.dependencies)) {
      const byId = new Map(manifest.dependencies.map((d) => [d.id, d]));
      for (const item of local.dependencies) byId.set(item.id, item);
      manifest.dependencies = Array.from(byId.values());
    }
  }
  return manifest;
}

function buildDepEnv(manifest) {
  const extraPaths = (manifest?.pathDirs || ['~/.local/bin', '~/.opencode/bin', '~/.herdr/bin']).map(expandHome);
  return {
    ...process.env,
    PATH: [...new Set([...extraPaths, ...(process.env.PATH || '').split(':')])].join(':'),
  };
}

function checkDependencies(manifest, depEnv) {
  const results = [];
  for (const dep of manifest.dependencies || []) {
    const chk = spawnSync('bash', ['-lc', dep.checkCmd], {
      env: depEnv,
      encoding: 'utf8',
      timeout: 5000,
    });
    const installed = chk.status === 0;
    const version = installed
      ? ((chk.stdout || chk.stderr || 'ok').split('\n')[0] || 'ok').trim()
      : 'not installed';

    let versionOk = installed;
    if (installed && dep.minVersion) {
      const cur = parseSemver(version);
      const min = parseSemver(dep.minVersion);
      if (cur && min && !semverGte(cur, min)) versionOk = false;
    }

    let authOk = null;
    if (installed && dep.authCheckCmd) {
      const auth = spawnSync('bash', ['-lc', dep.authCheckCmd], {
        env: depEnv,
        encoding: 'utf8',
        timeout: 5000,
      });
      authOk = auth.status === 0;
    }

    results.push({
      id: dep.id,
      name: dep.name,
      category: dep.category,
      required: Boolean(dep.required),
      installed,
      versionOk,
      version,
      minVersion: dep.minVersion || null,
      authOk,
      authHint: dep.authHint || null,
    });
  }
  return results;
}

function runEmbeddedHealthcheck(timeoutMs) {
  const scriptPath = path.join(__dirname, 'healthcheck.mjs');
  const res = spawnSync(process.execPath, [scriptPath, '--json', '--timeout', String(timeoutMs)], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (res.stdout) {
    try {
      return JSON.parse(res.stdout);
    } catch {
      // fall through
    }
  }
  return {
    ok: false,
    status: 'unhealthy',
    checkedAt: new Date().toISOString(),
    summary: { ok: 0, warn: 0, fail: 1 },
    checks: [
      {
        category: 'internal',
        name: 'healthcheck.mjs',
        status: 'fail',
        detail: (res.stderr || res.error?.message || 'Failed to run scripts/healthcheck.mjs').trim(),
      },
    ],
  };
}

function filesAreIdentical(fileA, fileB) {
  try {
    if (!fs.existsSync(fileA) || !fs.existsSync(fileB)) return false;
    return fs.readFileSync(fileA, 'utf8').trim() === fs.readFileSync(fileB, 'utf8').trim();
  } catch {
    return false;
  }
}

function checkSystemdUnitPath() {
  const serviceFile = path.join(ROOT_DIR, 'deploy/niu-hub.service');
  if (!fs.existsSync(serviceFile)) return null;
  try {
    const text = fs.readFileSync(serviceFile, 'utf8');
    const match = /^WorkingDirectory=(.+)$/m.exec(text);
    if (!match) return null;
    const configured = match[1].trim().replace(/^%h/, os.homedir());
    if (path.resolve(configured) !== path.resolve(ROOT_DIR)) {
      return { configured: match[1].trim(), actual: ROOT_DIR };
    }
  } catch {
    // ignore
  }
  return null;
}

function inspectOnboardingState(fileEnv, deps, scaffoldedFiles) {
  const getEnv = (key, fallback) => process.env[key] ?? fileEnv[key] ?? fallback;
  const stateDir = expandHome(getEnv('NIU_STATE_DIR', '~/.local/state/niu-heimar-ide'));
  const vaultDir = expandHome(getEnv('NIU_VAULT_DIR', '~/WORKSPACE/.vault'));
  const hubHost = getEnv('HUB_HOST', '127.0.0.1');
  const hubPort = getEnv('HUB_PORT', '8765');

  const dbExists = fs.existsSync(path.join(stateDir, 'hub.db'));
  const workspacesPath = path.join(ROOT_DIR, 'config/workspaces.json');
  const workspacesExample = path.join(ROOT_DIR, 'config/workspaces.example.json');
  const workspacesIsDefault = filesAreIdentical(workspacesPath, workspacesExample);

  const missingLocalProjects = [];
  if (fs.existsSync(workspacesPath)) {
    try {
      const ws = JSON.parse(fs.readFileSync(workspacesPath, 'utf8'));
      for (const m of ws.machines || []) {
        if (m.type !== 'local') continue;
        for (const d of m.domains || []) {
          for (const p of d.projects || []) {
            const resolved = expandHome(p.path);
            if (resolved && !fs.existsSync(resolved)) {
              missingLocalProjects.push({ id: p.id, name: p.name, domain: d.name, path: p.path });
            }
          }
        }
      }
    } catch {
      // handled by JSON validation check
    }
  }

  let routingSummary = null;
  const routingPath = path.join(ROOT_DIR, 'config/routing.json');
  if (fs.existsSync(routingPath)) {
    try {
      const r = JSON.parse(fs.readFileSync(routingPath, 'utf8'));
      if (r.defaultOrchestrator) {
        routingSummary = `${r.defaultOrchestrator.provider} (${r.defaultOrchestrator.model})`;
      }
    } catch {
      // ignore
    }
  }

  const discordConfigured = Boolean(
    getEnv('DISCORD_WEBHOOK_NEEDS_YOU', '') ||
    getEnv('DISCORD_WEBHOOK_LIMITS', '') ||
    getEnv('DISCORD_WEBHOOK_ALERTS', '')
  );

  const isFirstTimeSetup =
    scaffoldedFiles.length > 0 || !dbExists || workspacesIsDefault;

  const items = [
    {
      area: '.env',
      status: fs.existsSync(path.join(ROOT_DIR, '.env')) ? 'review' : 'needs_setup',
      summary: `Hub http://${hubHost}:${hubPort}, Vault=${vaultDir}, State=${stateDir}, Discord webhooks=${discordConfigured ? 'configured' : 'optional/unset'}`,
      guide: 'Review `.env` to confirm `HUB_HOST`/`HUB_PORT` (keep 127.0.0.1; expose remotely with `tailscale serve`), `NIU_VAULT_DIR`, and optional Discord webhook URLs.',
    },
    {
      area: 'config/workspaces.json',
      status: workspacesIsDefault || missingLocalProjects.length > 0 ? 'needs_setup' : 'configured',
      summary: workspacesIsDefault
        ? 'Still matches workspaces.example.json (example projects only)'
        : missingLocalProjects.length > 0
          ? `${missingLocalProjects.length} local project path(s) not found on disk`
          : 'Customized and local project paths exist',
      guide:
        'Edit `config/workspaces.json` to register your local (`Midgard`) and SSH (`Vanaheim`) repositories under `WORK` (`allowPersonalMcps: false`), `PERSONAL`, and `EXTRAS`.',
      missingLocalProjects,
    },
    {
      area: 'config/ollama.json',
      status: 'review',
      summary: 'Local / LAN Ollama GPU endpoints for Explorer & WORK RAG',
      guide: 'Edit `config/ollama.json` to set your Ollama `baseUrl` and default models (or start local Ollama with `ollama serve`).',
    },
    {
      area: 'config/routing.json',
      status: 'configured',
      summary: routingSummary ? `Default orchestrator: ${routingSummary}` : 'Agent role routing table',
      guide: 'Customize role-to-model routing in `config/routing.json` or live in the Web UI Settings panel.',
    },
    {
      area: 'CLI Authentication',
      status: deps.some((d) => d.authOk === false) ? 'needs_setup' : 'review',
      summary: 'Interactive logins for AI CLIs & VCS tools',
      guide: 'Authenticate the CLIs you plan to use (see auth hints below).',
      authHints: deps
        .filter((d) => d.authHint && (d.required || d.installed || d.authOk === false))
        .map((d) => ({ id: d.id, installed: d.installed, authOk: d.authOk, hint: d.authHint })),
    },
  ];

  return {
    isFirstTimeSetup,
    items,
  };
}

function buildManualSteps(healthReport, deps, opts) {
  const steps = [];
  const addStep = (priority, title, reason, commands = []) => {
    steps.push({ priority, title, reason, commands });
  };

  for (const check of healthReport.checks) {
    if (check.status === 'ok') continue;

    if (check.category === 'config' && check.name === 'dependencies.json') {
      addStep('high', 'Fix config/dependencies.json', check.detail, [
        'Inspect config/dependencies.json for JSON syntax errors.',
      ]);
      continue;
    }

    if (check.category === 'config' && check.name === '.env') {
      addStep('medium', 'Configure .env', check.detail, [
        'npm run healthcheck   # auto-scaffolds .env with mode 600',
        'chmod 600 .env',
      ]);
      continue;
    }

    if (check.category === 'config' && check.detail.startsWith('invalid JSON')) {
      addStep('high', `Fix invalid JSON in ${check.name}`, check.detail, [
        `Open ${check.name} and fix the reported JSON syntax error (or compare with the corresponding *.example.json).`,
      ]);
      continue;
    }

    if (check.category === 'config' && check.detail.startsWith('missing')) {
      addStep('medium', `Scaffold ${check.name}`, check.detail, [
        'npm run healthcheck   # or: npm run setup',
      ]);
      continue;
    }

    if (check.category === 'storage' && check.name === 'SQLite DB' && check.status === 'fail') {
      addStep('high', 'Repair SQLite database', check.detail, [
        'Back up hub.db before repairing, then inspect with `sqlite3 <path> "PRAGMA integrity_check;"`.',
      ]);
      continue;
    }

    if (check.category === 'storage' && check.name === 'Vault dir') {
      addStep(
        check.status === 'fail' ? 'high' : 'medium',
        'Ensure Vault directory is accessible',
        check.detail,
        ['Check `NIU_VAULT_DIR` in `.env` and verify ownership/permissions (`chmod u+rwx <dir>`).']
      );
      continue;
    }

    if (check.category === 'deps') {
      const depMeta = deps.find((d) => d.id === check.name);
      const cmds = [`npm run setup -- --only ${check.name}`];
      if (depMeta?.authHint) cmds.push(`After install: ${depMeta.authHint}`);
      addStep('high', `Install/upgrade required dependency: ${check.name}`, check.detail, cmds);
      continue;
    }

    if (check.category === 'services' && check.name === 'Hub API') {
      const unitMismatch = checkSystemdUnitPath();
      const cmds = [
        'Dev mode (Hub + Web UI): npm run dev',
        'Hub only: npm run dev:hub',
      ];
      if (process.platform === 'linux') {
        cmds.push(
          'Background service: mkdir -p ~/.config/systemd/user && cp deploy/niu-hub.service ~/.config/systemd/user/niu-hub.service && systemctl --user daemon-reload && systemctl --user enable --now niu-hub.service'
        );
        if (unitMismatch) {
          cmds.push(
            `Note: deploy/niu-hub.service sets WorkingDirectory=${unitMismatch.configured}, which differs from this repo (${unitMismatch.actual}) — update WorkingDirectory and EnvironmentFile in ~/.config/systemd/user/niu-hub.service.`
          );
        }
      }
      addStep('high', 'Start the Hub API service', check.detail, cmds);
      continue;
    }

    if (check.category === 'services' && check.name === 'Web UI') {
      addStep('low', 'Start the Web UI (optional if running headless)', check.detail, [
        'npm run dev        # starts Hub + Web UI',
        'npm run dev:web    # Web UI only',
      ]);
      continue;
    }

    if (check.category === 'services' && check.name === 'systemd (niu-hub)') {
      const hubUp = healthReport.checks.some(
        (c) => c.category === 'services' && c.name === 'Hub API' && c.status === 'ok'
      );
      if (!hubUp) {
        addStep('low', 'Enable persistent systemd user service (optional)', `niu-hub.service is ${check.detail}`, [
          'systemctl --user status niu-hub.service',
          'journalctl --user -u niu-hub.service -n 50',
        ]);
      }
      continue;
    }

    if (check.category === 'integrations' && check.name.startsWith('Ollama')) {
      addStep('low', `Connect ${check.name}`, check.detail, [
        'Start local Ollama (`ollama serve`) or update `baseUrl` in `config/ollama.json`.',
      ]);
      continue;
    }

    if (check.category === 'storage' && check.name === 'SQLite DB' && check.status === 'warn') {
      addStep('low', 'Initialize SQLite DB', check.detail, [
        'Start the Hub once (`npm run dev:hub`) to automatically create and migrate `hub.db`.',
      ]);
    }
  }

  // Interactive auth failures on installed CLIs
  for (const dep of deps) {
    if (dep.installed && dep.authOk === false && dep.authHint) {
      addStep('medium', `Authenticate ${dep.id}`, `${dep.name} is installed but not logged in`, [
        dep.authHint,
      ]);
    }
  }

  // Optional CLIs summary (only if any are missing and user didn't install them)
  const missingOptional = deps.filter((d) => !d.required && !d.installed);
  if (missingOptional.length > 0 && !opts.includeOptional) {
    addStep(
      'info',
      `Optional CLIs not installed (${missingOptional.map((d) => d.id).join(', ')})`,
      'Not required to boot, but unlock extra agents/features (reviewer/tester, local RAG, tmux, VCS).',
      ['Install all optional CLIs: npm run setup -- --include-optional', 'Or one at a time: npm run setup -- --only <id>']
    );
  }

  const order = { high: 0, medium: 1, low: 2, info: 3 };
  steps.sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9));
  return steps;
}

async function runDoctor(opts) {
  const actionsTaken = [];
  const scaffoldedFiles = [];
  const addAction = (action, status, detail) => {
    actionsTaken.push({ action, status, detail });
  };

  let manifest = null;
  try {
    manifest = loadManifest();
  } catch (err) {
    addAction('load-manifest', 'failed', `Could not parse config/dependencies.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ---------------------------------------------------------------------------
  // Phase 1: Safe Auto-Fixes (when opts.fix is true)
  // ---------------------------------------------------------------------------
  if (opts.fix && manifest) {
    // 1a. Scaffold missing config templates
    for (const tpl of manifest.configTemplates || []) {
      const src = path.join(ROOT_DIR, tpl.example);
      const dst = path.join(ROOT_DIR, tpl.target);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        try {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
          if (tpl.mode) {
            try {
              fs.chmodSync(dst, parseInt(tpl.mode, 8));
            } catch {
              // ignore chmod failure on unsupported FS
            }
          }
          scaffoldedFiles.push(tpl.target);
          addAction(`scaffold:${tpl.target}`, 'fixed', `Created ${tpl.target} from ${tpl.example}`);
        } catch (err) {
          addAction(`scaffold:${tpl.target}`, 'failed', err instanceof Error ? err.message : String(err));
        }
      }
    }

    // 1b. Tighten .env permissions if too open
    const envPath = path.join(ROOT_DIR, '.env');
    if (fs.existsSync(envPath)) {
      try {
        const mode = fs.statSync(envPath).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          fs.chmodSync(envPath, 0o600);
          addAction('chmod:.env', 'fixed', `Changed .env permissions from ${mode.toString(8)} to 600`);
        }
      } catch (err) {
        addAction('chmod:.env', 'failed', err instanceof Error ? err.message : String(err));
      }
    }

    // 1c. Ensure stateDir and vaultDir exist
    const fileEnv = loadDotEnv(envPath);
    const getEnv = (key, fallback) => process.env[key] ?? fileEnv[key] ?? fallback;
    const stateDir = expandHome(getEnv('NIU_STATE_DIR', '~/.local/state/niu-heimar-ide'));
    const vaultDir = expandHome(getEnv('NIU_VAULT_DIR', '~/WORKSPACE/.vault'));

    for (const [label, dir] of [
      ['state-dir', stateDir],
      ['vault-dir', vaultDir],
    ]) {
      if (dir && !fs.existsSync(dir)) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          addAction(`mkdir:${label}`, 'fixed', `Created directory ${dir}`);
        } catch (err) {
          addAction(`mkdir:${label}`, 'failed', `Could not create ${dir}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 1d. Install missing npm workspace packages or required CLI deps via canonical scripts/setup-deps.sh
    if (opts.installDeps) {
      const depEnv = buildDepEnv(manifest);
      const preDeps = checkDependencies(manifest, depEnv);
      const missingReq = preDeps.filter((d) => d.required && !d.versionOk);
      const missingOpt = opts.includeOptional ? preDeps.filter((d) => !d.required && !d.installed) : [];
      const needNodeModules = !fs.existsSync(path.join(ROOT_DIR, 'node_modules'));

      if (missingReq.length > 0 || missingOpt.length > 0) {
        const setupArgs = [path.join(__dirname, 'setup-deps.sh'), '--yes'];
        if (opts.includeOptional) setupArgs.push('--include-optional');
        const setupRes = spawnSync('bash', setupArgs, {
          cwd: ROOT_DIR,
          env: depEnv,
          encoding: 'utf8',
          timeout: 300_000,
          maxBuffer: 8 * 1024 * 1024,
        });
        if (setupRes.status === 0) {
          addAction(
            'setup-deps',
            'fixed',
            `Ran scripts/setup-deps.sh (${missingReq.length} required${missingOpt.length ? `, ${missingOpt.length} optional` : ''} missing)`
          );
        } else {
          const tail = ((setupRes.stderr || setupRes.stdout || '').trim().split('\n').slice(-4).join(' | ')) || `exit ${setupRes.status}`;
          addAction('setup-deps', 'failed', `scripts/setup-deps.sh failed: ${tail}`);
        }
      } else if (needNodeModules) {
        const npmRes = spawnSync('npm', ['install'], {
          cwd: ROOT_DIR,
          env: depEnv,
          encoding: 'utf8',
          timeout: 300_000,
          maxBuffer: 8 * 1024 * 1024,
        });
        if (npmRes.status === 0) {
          addAction('npm-install', 'fixed', 'Installed workspace npm dependencies');
        } else {
          addAction('npm-install', 'failed', `npm install failed (exit ${npmRes.status})`);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Phase 2: Full Verification (runs scripts/healthcheck.mjs + dependency audit)
  // ---------------------------------------------------------------------------
  const health = runEmbeddedHealthcheck(opts.timeoutMs);
  const depEnv = buildDepEnv(manifest);
  const deps = manifest ? checkDependencies(manifest, depEnv) : [];
  const fileEnv = loadDotEnv(path.join(ROOT_DIR, '.env'));

  const manualSteps = buildManualSteps(health, deps, opts);
  const onboarding = inspectOnboardingState(fileEnv, deps, scaffoldedFiles);

  return {
    ok: health.ok,
    status: health.status,
    mode: opts.fix ? 'auto-fix' : 'check-only',
    checkedAt: health.checkedAt,
    summary: health.summary,
    actionsTaken,
    checks: health.checks,
    dependencies: deps,
    manualSteps,
    onboarding,
  };
}

function formatReport(report, opts) {
  const lines = [];
  const icons = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };

  lines.push(`=== niu-heimar System Doctor — ${report.status.toUpperCase()} (${report.mode}) ===`);
  lines.push(`Checked at: ${report.checkedAt}`);
  lines.push('');

  // 1. Auto-fixes applied
  if (report.actionsTaken.length > 0) {
    lines.push('Auto-Fixes Applied:');
    for (const a of report.actionsTaken) {
      const tag = a.status === 'fixed' ? 'FIXED ' : 'FAILED';
      lines.push(`  [${tag}] ${a.action}: ${a.detail}`);
    }
    lines.push('');
  } else if (report.mode === 'auto-fix') {
    lines.push('Auto-Fixes Applied: none needed (configs, permissions, and directories already in place)');
    lines.push('');
  }

  // 2. System Healthcheck Table
  const nameWidth = Math.max(20, ...report.checks.map((c) => c.name.length));
  const catWidth = Math.max(12, ...report.checks.map((c) => c.category.length));
  lines.push('System Healthcheck:');
  lines.push(`  ${'STATUS'.padEnd(6)} ${'CATEGORY'.padEnd(catWidth)} ${'CHECK'.padEnd(nameWidth)} DETAIL`);
  lines.push(`  ${'-'.repeat(6 + 1 + catWidth + 1 + nameWidth + 1 + 40)}`);
  for (const c of report.checks) {
    lines.push(`  ${icons[c.status].padEnd(6)} ${c.category.padEnd(catWidth)} ${c.name.padEnd(nameWidth)} ${c.detail}`);
  }
  lines.push(`  Summary: ${report.summary.ok} ok, ${report.summary.warn} warn, ${report.summary.fail} fail`);
  lines.push('');

  // 3. Dependencies & Auth Summary
  if (report.dependencies.length > 0) {
    lines.push('Dependencies & CLI Tools:');
    lines.push(`  ${'ID'.padEnd(13)} ${'STATUS'.padEnd(10)} ${'AUTH'.padEnd(8)} VERSION / INFO`);
    lines.push(`  ${'-'.repeat(72)}`);
    for (const d of report.dependencies) {
      const st = d.versionOk ? 'OK' : d.required ? 'MISSING' : 'OPTIONAL';
      const auth = d.authOk === true ? 'ok' : d.authOk === false ? 'needed' : '-';
      lines.push(`  ${d.id.padEnd(13)} ${st.padEnd(10)} ${auth.padEnd(8)} ${d.version}`);
    }
    lines.push('');
  }

  // 4. Steps Requiring Your Interaction
  if (report.manualSteps.length > 0) {
    lines.push('Action Required (Needs Your Interaction):');
    report.manualSteps.forEach((step, idx) => {
      lines.push(`  ${idx + 1}. [${step.priority.toUpperCase()}] ${step.title}`);
      lines.push(`     Why: ${step.reason}`);
      for (const cmd of step.commands) {
        lines.push(`     -> ${cmd}`);
      }
    });
    lines.push('');
  } else {
    lines.push('Action Required: None — your niu-heimar environment is healthy!');
    lines.push('');
  }

  // 5. Onboarding Settings Guide (shown on --onboard or detected first-time setup)
  if (opts.onboard || report.onboarding.isFirstTimeSetup) {
    lines.push('Onboarding Settings Guide (First-Time Deployment):');
    for (const item of report.onboarding.items) {
      const badge =
        item.status === 'configured'
          ? 'OK    '
          : item.status === 'needs_setup'
            ? 'ACTION'
            : 'REVIEW';
      lines.push(`  [${badge}] ${item.area} — ${item.summary}`);
      lines.push(`           ${item.guide}`);
      if (item.missingLocalProjects && item.missingLocalProjects.length > 0) {
        for (const p of item.missingLocalProjects) {
          lines.push(`           - Missing local path (${p.domain}/${p.name}): ${p.path}`);
        }
      }
      if (item.authHints && item.authHints.length > 0) {
        for (const h of item.authHints) {
          const authNote = h.authOk === false ? ' (login needed)' : !h.installed ? ' (not installed yet)' : '';
          lines.push(`           - ${h.id}${authNote}: ${h.hint}`);
        }
      }
    }
    lines.push('');
  } else {
    lines.push('Tip: Run `npm run onboard` anytime to view the full first-time deployment & settings guide.');
  }

  return lines.join('\n');
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const report = await runDoctor(opts);
if (opts.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatReport(report, opts));
}

process.exit(report.ok ? 0 : 1);
