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

  private buildEnv(manifest: DependencyManifest): NodeJS.ProcessEnv {
    const extras = (manifest.pathDirs || ['~/.local/bin', '~/.opencode/bin', '~/.herdr/bin']).map((p) =>
      p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
    );
    const merged = [...new Set([...extras, ...(process.env.PATH || '').split(':')])].join(':');
    return { ...process.env, PATH: merged };
  }

  async checkAll(): Promise<{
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

        const canInstall = Boolean(dep.install?.[plat] || dep.install?.any);
        const canUpdate = Boolean(dep.update?.[plat] || dep.update?.any || canInstall);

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
