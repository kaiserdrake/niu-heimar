import type { BuiltinMcp } from './mcp/builtins.js';
import path from 'node:path';
import type { McpServerConfig, ProjectConfig } from './types.js';

export interface GuardResult {
  allowed: boolean;
  reason?: string;
}

const ENV_FILE_REGEX = /(^|\/)\.env(\.|$)/i;
const ALLOWED_ENV_TEMPLATES = /\.(example|sample|template)$/i;
const SECRET_STORE_REGEX = /(^|\/)(?:(?:provider|mcp)-secrets\.json$|mcp-launch(?:\/|$))/i;

const BLOCKED_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(printenv|env)\b(\s|$|\|)/, reason: 'Dumping process environment variables is blocked by Hub guard.' },
  { pattern: /\bdocker\s+compose\s+config\b/i, reason: '`docker compose config` can reveal resolved secrets.' },
  { pattern: /(^|[\s"'=])\.env(\.[a-zA-Z0-9_-]+)?($|[\s"'])/, reason: 'Accessing .env files in shell commands is blocked.' },
  { pattern: /provider-secrets\.json\b/i, reason: 'Accessing provider-secrets.json is blocked by Hub guard.' },
  { pattern: /mcp-secrets\.json\b/i, reason: 'Accessing mcp-secrets.json is blocked by Hub guard.' },
  { pattern: /\/proc\/(self|\d+)\/environ/, reason: 'Reading /proc/*/environ is blocked by Hub guard.' },
];

const SECRET_REDACT_PATTERNS: RegExp[] = [
  /(ghp_[A-Za-z0-9]{20,})/g,
  /(glpat-[A-Za-z0-9_-]{20,})/g,
  /(sk-ant-[A-Za-z0-9_-]{20,})/g,
  /(sk-[A-Za-z0-9_-]{20,})/g,
  /(AIza[0-9A-Za-z_-]{35})/g,
  /(Bearer\s+[A-Za-z0-9._-]{16,})/gi,
  /(https:\/\/discord\.com\/api\/webhooks\/[^\s]+)/g,
  /([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)\s*=\s*)([^\s'"]+)/g,
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const rx of SECRET_REDACT_PATTERNS) {
    out = out.replace(rx, (match, g1) => (g1 && match.includes('=') ? `${g1}[REDACTED]` : '[REDACTED]'));
  }
  return out;
}

export function checkFilePathGuard(relPath: string, protectedGlobs: string[] = []): GuardResult {
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) {
    return { allowed: false, reason: `Path escapes workspace root: ${relPath}` };
  }
  if (ENV_FILE_REGEX.test(normalized) && !ALLOWED_ENV_TEMPLATES.test(normalized)) {
    return { allowed: false, reason: `Blocked by .env guard: ${normalized}` };
  }
  if (SECRET_STORE_REGEX.test(normalized)) {
    return { allowed: false, reason: `Blocked by secret store guard: ${normalized}` };
  }
  for (const raw of protectedGlobs) {
    const line = raw.trim().replace(/\/+$/, '');
    if (!line || line.startsWith('#')) continue;
    const escaped = line
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    if (new RegExp(`(^|/)${escaped}(/|$)`).test(normalized)) {
      return { allowed: false, reason: `Blocked by .protected-paths rule (${line}): ${normalized}` };
    }
  }
  return { allowed: true };
}

export function checkCommandGuard(command: string, project: ProjectConfig, protectedGlobs: string[] = []): GuardResult {
  for (const rule of BLOCKED_COMMAND_PATTERNS) {
    if (rule.pattern.test(command)) {
      if (rule.pattern.source.includes('\\.env') && ALLOWED_ENV_TEMPLATES.test(command)) continue;
      return { allowed: false, reason: rule.reason };
    }
  }
  if (project.domain === 'WORK' && /(?:^|[\s/;&|()])gh(?:$|[\s;&|()])/.test(command)) {
    return { allowed: false, reason: 'WORK domain uses corporate GitLab (`glab`); `gh` CLI is blocked.' };
  }
  for (const raw of protectedGlobs) {
    const literal = raw.trim().replace(/\/+$/, '').replace(/\*/g, '');
    if (literal.length >= 3 && !literal.startsWith('#') && command.includes(literal)) {
      return { allowed: false, reason: `Command references protected path (${raw.trim()}).` };
    }
  }
  return { allowed: true };
}

export const ALWAYS_BLOCKED_WORK_MCPS = new Set(['github', 'notebooklm-mcp']);

export function mcpSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function blockedInWork(mcp: Pick<McpServerConfig, 'id' | 'name'>) {
  return [mcp.id, mcp.name].some(key => ALWAYS_BLOCKED_WORK_MCPS.has(mcpSlug(key)));
}

export function isMcpAllowedInDomain(mcp: McpServerConfig | BuiltinMcp, domain: string): boolean {
  if ('kind' in mcp) return mcp.domains.some(d => d === domain)
    && !(domain === 'WORK' && ALWAYS_BLOCKED_WORK_MCPS.has(mcp.id));
  return mcp.enabled && (domain !== 'WORK' || (mcp.workAllowed && !blockedInWork(mcp)));
}
