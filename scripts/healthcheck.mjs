#!/usr/bin/env node
/**
 * niu-heimar — System & Runtime Healthcheck
 *
 * Usage:
 *   npm run health
 *   npm run health -- --json
 *   npm run health -- --strict
 *   ./scripts/healthcheck.mjs --timeout 5000
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    json: false,
    strict: false,
    timeoutMs: 3000,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--strict') opts.strict = true;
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
  console.log(`niu-heimar healthcheck

Usage:
  npm run health [-- [options]]
  ./scripts/healthcheck.mjs [options]

Options:
  --json            Output machine-readable JSON
  --strict          Exit non-zero on warnings as well as failures
  --timeout <ms>    HTTP check timeout in milliseconds (default: 3000)
  -h, --help        Show this help message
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

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  try {
    const res = await fetch(url, { signal: controller.signal });
    const ms = Math.round(performance.now() - start);
    return { res, ms, error: null };
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    return { res: null, ms, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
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
  const extraPaths = (manifest.pathDirs || ['~/.local/bin', '~/.opencode/bin', '~/.herdr/bin']).map(expandHome);
  return {
    ...process.env,
    PATH: [...new Set([...extraPaths, ...(process.env.PATH || '').split(':')])].join(':'),
  };
}

async function runHealthcheck(opts) {
  const checks = [];
  const addCheck = (category, name, status, detail) => {
    checks.push({ category, name, status, detail });
  };

  const envFile = path.join(ROOT_DIR, '.env');
  const fileEnv = loadDotEnv(envFile);
  const getEnv = (key, fallback) => process.env[key] ?? fileEnv[key] ?? fallback;

  const hubHost = getEnv('HUB_HOST', '127.0.0.1');
  const hubPort = getEnv('HUB_PORT', '8765');
  const webHost = getEnv('WEB_HOST', '127.0.0.1');
  const webPort = getEnv('WEB_PORT', '5173');
  const stateDir = expandHome(getEnv('NIU_STATE_DIR', '~/.local/state/niu-heimar-ide'));
  const vaultDir = expandHome(getEnv('NIU_VAULT_DIR', '~/WORKSPACE/.vault'));

  // 1. Live Services
  const hubUrl = `http://${hubHost}:${hubPort}/api/health`;
  const hubRes = await fetchWithTimeout(hubUrl, opts.timeoutMs);
  if (hubRes.res && hubRes.res.ok) {
    try {
      const body = await hubRes.res.json();
      if (body && body.ok) {
        addCheck('services', 'Hub API', 'ok', `${hubUrl} (${hubRes.ms}ms)`);
      } else {
        addCheck('services', 'Hub API', 'fail', `${hubUrl} returned unexpected payload`);
      }
    } catch {
      addCheck('services', 'Hub API', 'fail', `${hubUrl} returned non-JSON response`);
    }
  } else {
    const reason = hubRes.res ? `HTTP ${hubRes.res.status}` : hubRes.error || 'unreachable';
    addCheck('services', 'Hub API', 'fail', `${hubUrl} unreachable (${reason})`);
  }

  const webUrl = `http://${webHost}:${webPort}`;
  const webRes = await fetchWithTimeout(webUrl, opts.timeoutMs);
  if (webRes.res && webRes.res.ok) {
    addCheck('services', 'Web UI', 'ok', `${webUrl} (${webRes.ms}ms)`);
  } else {
    const reason = webRes.res ? `HTTP ${webRes.res.status}` : webRes.error || 'unreachable';
    addCheck('services', 'Web UI', 'warn', `${webUrl} not responding (${reason})`);
  }

  if (process.platform === 'linux') {
    const sysctl = spawnSync('systemctl', ['--user', 'is-active', 'niu-hub.service'], { encoding: 'utf8' });
    if (sysctl.error) {
      // systemctl not available; skip
    } else {
      const state = (sysctl.stdout || sysctl.stderr || '').trim();
      if (state === 'active') {
        addCheck('services', 'systemd (niu-hub)', 'ok', 'active');
      } else if (state === 'inactive' || state === 'activating' || state === 'failed') {
        addCheck('services', 'systemd (niu-hub)', 'warn', state);
      }
    }
  }

  // 2. Configuration & Storage
  let manifest = null;
  try {
    manifest = loadManifest();
    addCheck('config', 'dependencies.json', 'ok', `${manifest.dependencies.length} entries`);
  } catch (err) {
    addCheck('config', 'dependencies.json', 'fail', err instanceof Error ? err.message : String(err));
  }

  if (fs.existsSync(envFile)) {
    try {
      const mode = fs.statSync(envFile).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        addCheck('config', '.env', 'warn', `mode ${mode.toString(8)} (recommend chmod 600 .env)`);
      } else {
        addCheck('config', '.env', 'ok', `present (mode ${mode.toString(8)})`);
      }
    } catch {
      addCheck('config', '.env', 'ok', 'present');
    }
  } else {
    addCheck('config', '.env', 'warn', 'missing (run: npm run setup)');
  }

  if (manifest && Array.isArray(manifest.configTemplates)) {
    for (const tpl of manifest.configTemplates) {
      if (tpl.target === '.env') continue;
      const targetPath = path.join(ROOT_DIR, tpl.target);
      if (!fs.existsSync(targetPath)) {
        addCheck('config', tpl.target, 'warn', `missing (fallback: ${tpl.example})`);
        continue;
      }
      if (tpl.target.endsWith('.json')) {
        try {
          JSON.parse(fs.readFileSync(targetPath, 'utf8'));
          addCheck('config', tpl.target, 'ok', 'valid JSON');
        } catch (err) {
          addCheck('config', tpl.target, 'fail', `invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        addCheck('config', tpl.target, 'ok', 'present');
      }
    }
  }

  // SQLite DB
  const dbPath = path.join(stateDir, 'hub.db');
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { open: true, readOnly: true });
      const integrity = db.prepare('PRAGMA quick_check;').get();
      const sessions = db.prepare('SELECT COUNT(*) AS count FROM sessions;').get();
      const checkVal = integrity && Object.values(integrity)[0];
      if (checkVal === 'ok') {
        addCheck('storage', 'SQLite DB', 'ok', `${dbPath} (${sessions?.count ?? 0} sessions)`);
      } else {
        addCheck('storage', 'SQLite DB', 'fail', `integrity check failed: ${String(checkVal)}`);
      }
    } catch (err) {
      addCheck('storage', 'SQLite DB', 'fail', err instanceof Error ? err.message : String(err));
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  } else {
    addCheck('storage', 'SQLite DB', 'warn', `not initialized yet (${dbPath})`);
  }

  // Vault directory
  if (fs.existsSync(vaultDir)) {
    try {
      fs.accessSync(vaultDir, fs.constants.R_OK | fs.constants.W_OK);
      addCheck('storage', 'Vault dir', 'ok', vaultDir);
    } catch {
      addCheck('storage', 'Vault dir', 'fail', `not readable/writable (${vaultDir})`);
    }
  } else {
    addCheck('storage', 'Vault dir', 'warn', `missing (${vaultDir})`);
  }

  // 3. Required Dependencies (from config/dependencies.json)
  if (manifest) {
    const depEnv = buildDepEnv(manifest);
    for (const dep of manifest.dependencies.filter((d) => d.required)) {
      const res = spawnSync('bash', ['-lc', dep.checkCmd], {
        env: depEnv,
        encoding: 'utf8',
        timeout: 5000,
      });
      if (res.status !== 0) {
        addCheck('deps', dep.id, 'fail', 'not installed (run: npm run setup)');
        continue;
      }
      const version = ((res.stdout || res.stderr || 'ok').split('\n')[0] || 'ok').trim();
      if (dep.minVersion) {
        const cur = parseSemver(version);
        const min = parseSemver(dep.minVersion);
        if (cur && min && !semverGte(cur, min)) {
          addCheck('deps', dep.id, 'fail', `${version} (< ${dep.minVersion})`);
          continue;
        }
      }
      addCheck('deps', dep.id, 'ok', version);
    }
  }

  // 4. Ollama Endpoints (optional)
  const ollamaPrimary = path.join(ROOT_DIR, 'config/ollama.json');
  const ollamaFallback = path.join(ROOT_DIR, 'config/ollama.example.json');
  const ollamaPath = fs.existsSync(ollamaPrimary) ? ollamaPrimary : ollamaFallback;
  if (fs.existsSync(ollamaPath)) {
    try {
      const ollamaCfg = JSON.parse(fs.readFileSync(ollamaPath, 'utf8'));
      const seenUrls = new Set();
      for (const ep of ollamaCfg.endpoints || []) {
        if (!ep.baseUrl || seenUrls.has(ep.baseUrl)) continue;
        seenUrls.add(ep.baseUrl);
        const tagsUrl = `${ep.baseUrl.replace(/\/$/, '')}/api/tags`;
        const res = await fetchWithTimeout(tagsUrl, opts.timeoutMs);
        if (res.res && res.res.ok) {
          let detail = `${ep.baseUrl} (${res.ms}ms)`;
          try {
            const data = await res.res.json();
            if (Array.isArray(data.models)) {
              detail = `${ep.baseUrl} (${data.models.length} models, ${res.ms}ms)`;
            }
          } catch {
            // ignore JSON parse issues
          }
          addCheck('integrations', `Ollama (${ep.name})`, 'ok', detail);
        } else {
          addCheck('integrations', `Ollama (${ep.name})`, 'warn', `${ep.baseUrl} unreachable`);
        }
      }
    } catch (err) {
      addCheck('integrations', 'Ollama config', 'warn', err instanceof Error ? err.message : String(err));
    }
  }

  const summary = {
    ok: checks.filter((c) => c.status === 'ok').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
  };
  const healthy = opts.strict ? summary.fail === 0 && summary.warn === 0 : summary.fail === 0;
  const overallStatus = summary.fail > 0 ? 'unhealthy' : summary.warn > 0 ? 'degraded' : 'healthy';

  return {
    ok: healthy,
    status: overallStatus,
    checkedAt: new Date().toISOString(),
    summary,
    checks,
  };
}

function formatTable(report) {
  const icons = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
  const lines = [];
  lines.push(`niu-heimar healthcheck — ${report.status.toUpperCase()} (${report.checkedAt})`);
  lines.push('');

  const nameWidth = Math.max(20, ...report.checks.map((c) => c.name.length));
  const catWidth = Math.max(12, ...report.checks.map((c) => c.category.length));

  lines.push(`${'STATUS'.padEnd(6)} ${'CATEGORY'.padEnd(catWidth)} ${'CHECK'.padEnd(nameWidth)} DETAIL`);
  lines.push('-'.repeat(6 + 1 + catWidth + 1 + nameWidth + 1 + 40));

  for (const c of report.checks) {
    lines.push(
      `${icons[c.status].padEnd(6)} ${c.category.padEnd(catWidth)} ${c.name.padEnd(nameWidth)} ${c.detail}`
    );
  }

  lines.push('');
  lines.push(`Summary: ${report.summary.ok} ok, ${report.summary.warn} warn, ${report.summary.fail} fail`);
  return lines.join('\n');
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

const report = await runHealthcheck(opts);
if (opts.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatTable(report));
}

process.exit(report.ok ? 0 : 1);
