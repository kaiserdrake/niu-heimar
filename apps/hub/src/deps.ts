import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface DependencySpec {
  id: string;
  name: string;
  category: string;
  required: boolean;
  minVersion?: string;
  checkCmd: string;
  authCheckCmd?: string;
  /** Interactive sign-in command, run in a terminal from the Providers page. */
  loginCmd?: string;
  authHint?: string;
  install?: Partial<Record<'linux' | 'darwin' | 'any', string>>;
  /** false disables the action. Omitted checks leave availability unknown. */
  updateCheck?: Partial<Record<'linux' | 'darwin' | 'any', UpdateCheck | false>>;
  update?: Partial<Record<'linux' | 'darwin' | 'any', string>>;
}

export interface DependencyManifest {
  schemaVersion: number;
  pathDirs?: string[];
  configTemplates?: Array<{ example: string; target: string; mode?: string }>;
  dependencies: DependencySpec[];
}

export interface DependencyStatusItem {
  id: string;
  name: string;
  category: string;
  required: boolean;
  installed: boolean;
  version: string;
  authOk: boolean | null;
  authHint?: string;
  canLogin: boolean;
  canInstall: boolean;
  canUpdate: boolean;
  requiresSudo: boolean;
  terminalCmd?: string;
  updateAvailable: boolean | null;
  latestVersion?: string;
}

type UpdateCheck = { bin: string } & ({ apt: string } | { npm: string });
type UpdateResult = Pick<DependencyStatusItem, 'updateAvailable' | 'latestVersion'>;

// Only compare stable npm releases. Debian revisions use dpkg's ordering below.
export function compareRelease(current: string, latest: string): UpdateResult {
  const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!stable.test(current) || !stable.test(latest)) return { updateAvailable: null };
  const installed = current.split('.').map(BigInt);
  const candidate = latest.split('.').map(BigInt);
  const index = candidate.findIndex((part, i) => part !== installed[i]);
  return { updateAvailable: index >= 0 && candidate[index] > installed[index], latestVersion: latest };
}

export async function checkUpdate(
  check: UpdateCheck, version: string, env: NodeJS.ProcessEnv
): Promise<UpdateResult> {
  const unknown = { updateAvailable: null };
  const signal = AbortSignal.timeout(3000);
  const run = async (cmd: string, ...args: string[]) => {
    const { stdout } = await execFileAsync(cmd, args, { env: { ...env, LC_ALL: 'C' }, signal });
    return stdout.trim();
  };
  try {
    // Resolve the same login-shell executable used by checkCmd, including PATH overrides.
    const binary = await fs.promises.realpath(await run('bash', '-lc', 'type -P -- "$1"', '_', check.bin));
    if ('apt' in check) {
      if (await run('dpkg-query', '-S', binary) !== `${check.apt}: ${binary}`) return unknown;
      const policy = await run('apt-cache', 'policy', check.apt);
      const installed = policy.match(/^\s*Installed: (\S+)$/m)?.[1];
      const candidate = policy.match(/^\s*Candidate: (\S+)$/m)?.[1];
      if (!installed || !candidate || installed === '(none)' || candidate === '(none)') return unknown;
      if (installed === candidate) return { updateAvailable: false, latestVersion: candidate };
      await run('dpkg', '--compare-versions', candidate, 'gt', installed);
      return { updateAvailable: true, latestVersion: candidate };
    }

    const prefix = await run('bash', '-lc', 'exec npm prefix -g --logs-max=0 --no-update-notifier');
    const root = path.join(prefix, 'lib/node_modules', check.npm);
    const pkg = JSON.parse(await fs.promises.readFile(path.join(root, 'package.json'), 'utf8'));
    if (pkg.name !== check.npm || !version.split(/\s+/).includes(pkg.version)) return unknown;
    const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[check.bin];
    if (await fs.promises.realpath(path.join(root, entry)) !== binary) return unknown;
    // Read the public dist-tag directly to avoid writing npm's cache or logs.
    const response = await fetch(`https://registry.npmjs.org/${check.npm.replace('/', '%2f')}/latest`, { signal });
    if (!response.ok) return unknown;
    const latest = await response.json() as { name: string; version: string };
    return latest.name === check.npm ? compareRelease(pkg.version, latest.version) : unknown;
  } catch {
    return unknown;
  }
}

function needsSudo(dep: DependencySpec, upgrade: boolean) {
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const command = upgrade ? dep.update ?? dep.install : dep.install;
  return /\bsudo\b/.test(command?.[platform] || command?.any || '');
}

// The dependency PTY always starts in rootDir. Only accept manifest IDs that
// are single shell words so batches can be checked before starting bash.
function terminalCommand(id: string, upgrade: boolean) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) return undefined;
  return `bash scripts/setup-deps.sh --only ${id}${upgrade ? ' --upgrade' : ''}`;
}

export class DependencyManager {
  private readonly rootDir: string;
  private readonly manifestPath: string;
  private readonly localManifestPath: string;
  private readonly setupScriptPath: string;
  private readonly healthcheckScriptPath: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
    this.manifestPath = path.join(rootDir, 'config/dependencies.json');
    this.localManifestPath = path.join(rootDir, 'config/dependencies.local.json');
    this.setupScriptPath = path.join(rootDir, 'scripts/setup-deps.sh');
    this.healthcheckScriptPath = path.join(rootDir, 'scripts/niu-healthcheck.mjs');
  }

  loadManifest(): DependencyManifest {
    const base = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')) as DependencyManifest;
    if (fs.existsSync(this.localManifestPath)) {
      const local = JSON.parse(fs.readFileSync(this.localManifestPath, 'utf8')) as Partial<DependencyManifest>;
      if (Array.isArray(local.dependencies)) {
        const byId = new Map(base.dependencies.map((d) => [d.id, d]));
        for (const d of local.dependencies) byId.set(d.id, d);
        base.dependencies = Array.from(byId.values());
      }
    }
    return base;
  }

  terminalCommands(): Set<string> {
    const commands = new Set<string>();
    for (const dep of this.loadManifest().dependencies) {
      for (const upgrade of [false, true]) {
        if (!needsSudo(dep, upgrade)) continue;
        const command = terminalCommand(dep.id, upgrade);
        if (command) commands.add(command);
      }
    }
    return commands;
  }

  private buildEnv(manifest: DependencyManifest): NodeJS.ProcessEnv {
    const extras = (manifest.pathDirs || ['~/.local/bin', '~/.opencode/bin', '~/.herdr/bin']).map((p) =>
      p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
    );
    const merged = [...new Set([...extras, ...(process.env.PATH || '').split(':')])].join(':');
    return { ...process.env, PATH: merged };
  }

  async checkAll({ checkUpdates = false } = {}): Promise<{
    platform: string;
    dependencies: DependencyStatusItem[];
    missingRequired: number;
    checkedAt: string;
  }> {
    const manifest = this.loadManifest();
    const env = this.buildEnv(manifest);
    const plat: 'linux' | 'darwin' = process.platform === 'darwin' ? 'darwin' : 'linux';

    const items = await Promise.all(
      manifest.dependencies.map(async (dep): Promise<DependencyStatusItem> => {
        let installed = false;
        let version = 'not installed';
        try {
          const { stdout, stderr } = await execFileAsync('bash', ['-lc', dep.checkCmd], {
            env,
            timeout: 5_000,
          });
          installed = true;
          version = ((stdout || stderr || 'ok').split('\n')[0] || 'ok').trim();
        } catch {
          installed = false;
        }

        const check = dep.updateCheck?.[plat] ?? dep.updateCheck?.any;
        const canInstall = Boolean(dep.install?.[plat] || dep.install?.any);
        const action = dep.update ?? dep.install;
        const requiresSudo = needsSudo(dep, installed);
        const canUpdate = check !== false && Boolean(action?.[plat] || action?.any);
        const availability = checkUpdates && installed && canUpdate && check
          ? checkUpdate(check, version, env)
          : { updateAvailable: null };

        let authOk: boolean | null = null;
        if (installed && dep.authCheckCmd) {
          try {
            await execFileAsync('bash', ['-lc', dep.authCheckCmd], { env, timeout: 5_000 });
            authOk = true;
          } catch (err) {
            // A check that timed out says nothing about sign-in state, so leave it unknown.
            authOk = (err as { killed?: boolean }).killed ? null : false;
          }
        }

        return {
          id: dep.id,
          name: dep.name,
          category: dep.category,
          required: dep.required,
          installed,
          version,
          authOk,
          authHint: dep.authHint,
          canLogin: installed && Boolean(dep.loginCmd),
          canInstall,
          canUpdate,
          requiresSudo,
          terminalCmd: requiresSudo ? terminalCommand(dep.id, installed) : undefined,
          ...await availability,
        };
      })
    );

    return {
      platform: plat,
      dependencies: items,
      missingRequired: items.filter((i) => i.required && !i.installed).length,
      checkedAt: new Date().toISOString(),
    };
  }

  async runSetup(opts: {
    id?: string;
    upgrade?: boolean;
    includeOptional?: boolean;
    selfUpdate?: boolean;
  }): Promise<{ ok: boolean; output: string }> {
    const manifest = this.loadManifest();
    const env = this.buildEnv(manifest);
    const args = [this.setupScriptPath, '--yes'];

    if (opts.selfUpdate) {
      args.push('--self-update');
    } else {
      if (opts.upgrade) args.push('--upgrade');
      if (opts.includeOptional) args.push('--include-optional');
      if (opts.id) {
        // Strict allowlist against config/dependencies.json
        if (!manifest.dependencies.some((d) => d.id === opts.id)) {
          throw new Error(`Unknown dependency ID: ${opts.id}`);
        }
        args.push('--only', opts.id);
      }
    }

    try {
      const { stdout, stderr } = await execFileAsync('bash', args, {
        cwd: this.rootDir,
        env,
        timeout: 300_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return { ok: true, output: `${stdout}\n${stderr}`.trim() };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        output: `${e.stdout || ''}\n${e.stderr || e.message || 'Setup failed'}`.trim(),
      };
    }
  }

  async runHealthcheck(opts: {
    fix?: boolean;
    installDeps?: boolean;
    includeOptional?: boolean;
    onboard?: boolean;
  } = {}): Promise<Record<string, unknown>> {
    const args = [this.healthcheckScriptPath, '--json'];
    if (!opts.fix) args.push('--check');
    if (opts.installDeps === false) args.push('--no-install');
    if (opts.includeOptional) args.push('--include-optional');
    if (opts.onboard) args.push('--onboard');

    try {
      const { stdout } = await execFileAsync(process.execPath, args, {
        cwd: this.rootDir,
        env: process.env,
        timeout: 300_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return JSON.parse(stdout) as Record<string, unknown>;
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      if (e.stdout) {
        try {
          return JSON.parse(e.stdout) as Record<string, unknown>;
        } catch {
          // fall through
        }
      }
      return {
        ok: false,
        status: 'unhealthy',
        error: `${e.stderr || e.message || 'Healthcheck failed'}`.trim(),
      };
    }
  }
}
