import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SkillsMetricsSyncConfig {
  enabled: boolean;
  eodLocalTime: string;
  catchUpOnStartup: boolean;
}

export interface SkillsGitAuthorConfig {
  name: string;
  email: string;
}

export interface SkillsConfigFile {
  schemaVersion: number;
  repoUrl: string;
  branch: string;
  localPath: string;
  autoSyncOnStartup: boolean;
  autoPushOnEdit: boolean;
  metricsSync: SkillsMetricsSyncConfig;
  gitAuthor: SkillsGitAuthorConfig;
}

export const DEFAULT_SKILLS_CONFIG: SkillsConfigFile = {
  schemaVersion: 1,
  repoUrl: 'https://github.com/kaiserdrake/niu-skills.git',
  branch: 'main',
  localPath: '~/.local/state/niu-heimar-ide/skills-repo',
  autoSyncOnStartup: true,
  autoPushOnEdit: true,
  metricsSync: {
    enabled: true,
    eodLocalTime: '23:55',
    catchUpOnStartup: true,
  },
  gitAuthor: {
    name: '9hub',
    email: '9hub@local',
  },
};

const EOD_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const BRANCH_REGEX = /^[A-Za-z0-9._/-]+$/;

export function isRemoteDisabled(): boolean {
  return process.env.NIU_SKILLS_DISABLE_REMOTE === '1';
}

export function isLocalRemoteAllowed(): boolean {
  return process.env.NIU_SKILLS_ALLOW_LOCAL_REMOTE === '1';
}

export function expandHomePath(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

export function resolveConfigDir(explicitDir?: string): string {
  if (explicitDir) return explicitDir;
  if (process.env.NIU_CONFIG_DIR) return process.env.NIU_CONFIG_DIR;
  // Walk up from cwd if running inside apps/hub
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'config'))) return path.join(cwd, 'config');
  const parent = path.resolve(cwd, '..', '..');
  if (fs.existsSync(path.join(parent, 'config'))) return path.join(parent, 'config');
  return path.join(cwd, 'config');
}

export function validateRepoUrl(url: string): string {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) {
    throw new Error('repoUrl must not be empty');
  }
  if (trimmed.startsWith('-')) {
    throw new Error('repoUrl must not start with "-"');
  }
  if (/\s/.test(trimmed)) {
    throw new Error('repoUrl must not contain whitespace');
  }
  if (/^ext::/i.test(trimmed)) {
    throw new Error('repoUrl transport "ext::" is not allowed');
  }

  const isHttps = /^https:\/\/[^\s]+$/i.test(trimmed);
  const isSshUrl = /^ssh:\/\/[^\s]+$/i.test(trimmed);
  const isScpSsh = /^git@[A-Za-z0-9._-]+:[^\s]+$/.test(trimmed);

  if (isHttps || isSshUrl) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('repoUrl is not a valid URL');
    }
    if (isHttps && (parsed.username || parsed.password)) {
      throw new Error('repoUrl must not contain embedded credentials');
    }
    if (isSshUrl && parsed.password) {
      throw new Error('repoUrl must not contain embedded credentials');
    }
    return trimmed;
  }

  if (isScpSsh) {
    return trimmed;
  }

  if (isLocalRemoteAllowed()) {
    const isFileUrl = /^file:\/\/[^\s]+$/i.test(trimmed);
    const isLocalPath = trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.startsWith('~/');
    if (isFileUrl || isLocalPath) {
      return trimmed;
    }
  }

  throw new Error(
    'repoUrl must use https://, ssh://, or git@<host>:<path> (local/file:// remotes require NIU_SKILLS_ALLOW_LOCAL_REMOTE=1)'
  );
}

export function validateBranch(branch: string): string {
  const trimmed = String(branch ?? '').trim();
  if (!trimmed || trimmed.startsWith('-') || trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('..')) {
    throw new Error(`Invalid git branch name: "${branch}"`);
  }
  if (!BRANCH_REGEX.test(trimmed)) {
    throw new Error(`Invalid git branch name: "${branch}"`);
  }
  return trimmed;
}

export function validateEodTime(eodLocalTime: string): string {
  const trimmed = String(eodLocalTime ?? '').trim();
  if (!EOD_TIME_REGEX.test(trimmed)) {
    throw new Error(`Invalid eodLocalTime "${eodLocalTime}". Expected HH:MM (24-hour local time).`);
  }
  return trimmed;
}

export function validateLocalPath(localPath: string): string {
  const trimmed = String(localPath ?? '').trim() || DEFAULT_SKILLS_CONFIG.localPath;
  if (!isLocalRemoteAllowed()) {
    const resolved = path.resolve(expandHomePath(trimmed));
    const allowedRoot = path.resolve(os.homedir(), '.local', 'state', 'niu-heimar-ide');
    if (resolved !== allowedRoot && !resolved.startsWith(`${allowedRoot}${path.sep}`)) {
      throw new Error(
        'localPath must stay within ~/.local/state/niu-heimar-ide/ (set NIU_SKILLS_ALLOW_LOCAL_REMOTE=1 for test overrides)'
      );
    }
  }
  return trimmed;
}

export function validateSkillsConfig(raw: unknown): SkillsConfigFile {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawMetrics = (obj.metricsSync && typeof obj.metricsSync === 'object'
    ? obj.metricsSync
    : {}) as Record<string, unknown>;
  const rawAuthor = (obj.gitAuthor && typeof obj.gitAuthor === 'object'
    ? obj.gitAuthor
    : {}) as Record<string, unknown>;

  const repoUrl = validateRepoUrl(
    typeof obj.repoUrl === 'string' ? obj.repoUrl : DEFAULT_SKILLS_CONFIG.repoUrl
  );
  const branch = validateBranch(
    typeof obj.branch === 'string' ? obj.branch : DEFAULT_SKILLS_CONFIG.branch
  );
  const localPath = validateLocalPath(
    typeof obj.localPath === 'string' && obj.localPath.trim()
      ? obj.localPath.trim()
      : DEFAULT_SKILLS_CONFIG.localPath
  );
  const eodLocalTime = validateEodTime(
    typeof rawMetrics.eodLocalTime === 'string'
      ? rawMetrics.eodLocalTime
      : DEFAULT_SKILLS_CONFIG.metricsSync.eodLocalTime
  );

  const authorName =
    typeof rawAuthor.name === 'string' && rawAuthor.name.trim()
      ? rawAuthor.name.trim()
      : DEFAULT_SKILLS_CONFIG.gitAuthor.name;
  const authorEmail =
    typeof rawAuthor.email === 'string' && rawAuthor.email.trim()
      ? rawAuthor.email.trim()
      : DEFAULT_SKILLS_CONFIG.gitAuthor.email;

  return {
    schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 1,
    repoUrl,
    branch,
    localPath,
    autoSyncOnStartup:
      typeof obj.autoSyncOnStartup === 'boolean'
        ? obj.autoSyncOnStartup
        : DEFAULT_SKILLS_CONFIG.autoSyncOnStartup,
    autoPushOnEdit:
      typeof obj.autoPushOnEdit === 'boolean'
        ? obj.autoPushOnEdit
        : DEFAULT_SKILLS_CONFIG.autoPushOnEdit,
    metricsSync: {
      enabled:
        typeof rawMetrics.enabled === 'boolean'
          ? rawMetrics.enabled
          : DEFAULT_SKILLS_CONFIG.metricsSync.enabled,
      eodLocalTime,
      catchUpOnStartup:
        typeof rawMetrics.catchUpOnStartup === 'boolean'
          ? rawMetrics.catchUpOnStartup
          : DEFAULT_SKILLS_CONFIG.metricsSync.catchUpOnStartup,
    },
    gitAuthor: {
      name: authorName,
      email: authorEmail,
    },
  };
}

export function loadSkillsConfig(configDir?: string): SkillsConfigFile {
  const dir = resolveConfigDir(configDir);
  const targetPath = path.join(dir, 'skills.json');
  const examplePath = path.join(dir, 'skills.example.json');

  let raw: Record<string, unknown> = {};
  const filePath = fs.existsSync(targetPath)
    ? targetPath
    : fs.existsSync(examplePath)
      ? examplePath
      : null;

  if (filePath) {
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    } catch {
      raw = {};
    }
  }

  // Apply environment overrides (primarily for tests/CI)
  const merged: Record<string, unknown> = { ...raw };
  if (process.env.NIU_SKILLS_REPO_URL) {
    merged.repoUrl = process.env.NIU_SKILLS_REPO_URL;
  }
  if (process.env.NIU_SKILLS_BRANCH) {
    merged.branch = process.env.NIU_SKILLS_BRANCH;
  }
  if (process.env.NIU_SKILLS_REPO_DIR) {
    merged.localPath = process.env.NIU_SKILLS_REPO_DIR;
  }

  return validateSkillsConfig(merged);
}

export function saveSkillsConfig(
  patch: Partial<SkillsConfigFile>,
  configDir?: string
): SkillsConfigFile {
  const current = loadSkillsConfig(configDir);
  const merged: SkillsConfigFile = {
    ...current,
    ...patch,
    metricsSync: {
      ...current.metricsSync,
      ...(patch.metricsSync ?? {}),
    },
    gitAuthor: {
      ...current.gitAuthor,
      ...(patch.gitAuthor ?? {}),
    },
  };
  const validated = validateSkillsConfig(merged);

  const dir = resolveConfigDir(configDir);
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, 'skills.json');
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, targetPath);
  return validated;
}

export function resolveLocalClonePath(config: SkillsConfigFile): string {
  return path.resolve(expandHomePath(config.localPath));
}

/** The local machine `id` in workspaces.json, else the hostname. Names this hub's metrics file. */
export function resolveMachineId(configDir?: string): string {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(resolveConfigDir(configDir), 'workspaces.json'), 'utf8')) as
      { machines?: Array<{ id?: unknown; type?: unknown }> };
    const id = raw.machines?.find((machine) => machine.type === 'local')?.id;
    if (typeof id === 'string' && id.trim()) return sanitizeMachineId(id);
  } catch {
    // No readable workspaces.json.
  }
  const host = os.hostname();
  if (host && host.trim()) {
    return sanitizeMachineId(host);
  }
  return 'local';
}

function sanitizeMachineId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'local';
}
