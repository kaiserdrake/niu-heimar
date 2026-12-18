import { isMap, parseDocument, stringify as yamlStringify } from 'yaml';
import { isMcpAllowedInDomain } from '../guard.js';
import type { DomainName, McpServerConfig } from '../types.js';

export const SKILL_SLUG_REGEX = /^\/[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_SKILL_FILE_BYTES = 256 * 1024;
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;
const VALID_DOMAINS: ReadonlySet<DomainName> = new Set(['WORK', 'PERSONAL', 'EXTRAS']);

export type SemVerBumpMode = 'auto' | 'patch' | 'minor' | 'major';

export interface ParsedSkillFile {
  id: string;
  slug: string;
  name: string;
  description: string;
  version: string;
  role: string;
  domains: DomainName[];
  requiredMcps: string[];
  enabled: boolean;
  updatedAt: string | null;
  promptTemplate: string;
  extraFrontmatter?: Record<string, unknown>;
  warnings?: string[];
}

export interface SkillVerifyInput {
  slug?: string;
  promptTemplate: string;
  domains: DomainName[];
  requiredMcps: string[];
}

export interface SkillVerifyCheck {
  name: string;
  label: string;
  passed: boolean;
  ok: boolean;
  message: string;
  fix?: string;
}

export interface SkillVerifyResult {
  passed: boolean;
  score: string;
  checks: SkillVerifyCheck[];
  notes: string;
}

const KNOWN_FRONTMATTER_KEYS = new Set([
  'id',
  'slug',
  'name',
  'description',
  'version',
  'role',
  'domains',
  'required_mcps',
  'enabled',
  'updated_at',
]);

export function normalizeSkillSlug(raw: string): string {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (!SKILL_SLUG_REGEX.test(withSlash)) {
    throw new Error(
      `Invalid skill slug "${raw}". Must match ${SKILL_SLUG_REGEX.source} (e.g. "/my-skill").`
    );
  }
  return withSlash;
}

export function slugToSkillName(slug: string): string {
  return normalizeSkillSlug(slug).slice(1);
}

export function isValidSemVer(version: string): boolean {
  return SEMVER_REGEX.test(String(version ?? '').trim());
}

export function parseSemVer(version: string): [number, number, number] {
  const match = SEMVER_REGEX.exec(String(version ?? '').trim());
  if (!match) return [1, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function bumpSemVer(current: string, mode: 'patch' | 'minor' | 'major'): string {
  const [major, minor, patch] = parseSemVer(current);
  if (mode === 'major') return `${major + 1}.0.0`;
  if (mode === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function canonicalStringArray(values: string[]): string[] {
  return [...new Set(values.map((v) => String(v).trim()).filter(Boolean))].sort();
}

export function computeNextSkillVersion(
  prev: ParsedSkillFile,
  next: ParsedSkillFile,
  bump: SemVerBumpMode = 'auto'
): { version: string; unchanged: boolean; bumpApplied: 'none' | 'patch' | 'minor' | 'major' } {
  const prevPrompt = prev.promptTemplate.trim();
  const nextPrompt = next.promptTemplate.trim();
  const prevDomains = canonicalStringArray(prev.domains);
  const nextDomains = canonicalStringArray(next.domains);
  const prevMcps = canonicalStringArray(prev.requiredMcps);
  const nextMcps = canonicalStringArray(next.requiredMcps);

  const behavioralChanged =
    prevPrompt !== nextPrompt ||
    JSON.stringify(prevDomains) !== JSON.stringify(nextDomains) ||
    JSON.stringify(prevMcps) !== JSON.stringify(nextMcps);

  const metadataChanged =
    prev.name.trim() !== next.name.trim() ||
    prev.description.trim() !== next.description.trim() ||
    prev.role.trim() !== next.role.trim() ||
    Boolean(prev.enabled) !== Boolean(next.enabled);

  if (!behavioralChanged && !metadataChanged) {
    return {
      version: isValidSemVer(prev.version) ? prev.version : '1.0.0',
      unchanged: true,
      bumpApplied: 'none',
    };
  }

  const baseVersion = isValidSemVer(prev.version) ? prev.version : '1.0.0';
  const resolvedBump: 'patch' | 'minor' | 'major' =
    bump === 'auto' ? (behavioralChanged ? 'minor' : 'patch') : bump;

  return {
    version: bumpSemVer(baseVersion, resolvedBump),
    unchanged: false,
    bumpApplied: resolvedBump,
  };
}

export function parseSkillMarkdown(raw: string, expectedDirName?: string): ParsedSkillFile {
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > MAX_SKILL_FILE_BYTES) {
    throw new Error(`SKILL.md exceeds maximum allowed size of ${MAX_SKILL_FILE_BYTES} bytes (${bytes} bytes)`);
  }

  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const open = /^---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!open) {
    throw new Error('SKILL.md is missing opening YAML frontmatter fence "---"');
  }
  const rest = text.slice(open[0].length);
  const close = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!close) {
    throw new Error('SKILL.md is missing closing YAML frontmatter fence "---"');
  }

  const header = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length).replace(/\r\n/g, '\n').trim();

  const doc = parseDocument(header, { prettyErrors: false });
  if (doc.errors.length > 0) {
    throw new Error(`Invalid YAML frontmatter: ${doc.errors[0].message}`);
  }
  if (!doc.contents || !isMap(doc.contents)) {
    throw new Error('SKILL.md frontmatter must be a YAML mapping');
  }

  const meta = doc.toJS({ maxAliasCount: 0 }) as Record<string, unknown>;
  const warnings: string[] = [];

  let slug: string;
  if (expectedDirName) {
    const dirSlug = normalizeSkillSlug(expectedDirName);
    if (typeof meta.slug === 'string' && meta.slug.trim()) {
      const declared = meta.slug.trim().startsWith('/')
        ? meta.slug.trim().toLowerCase()
        : `/${meta.slug.trim().toLowerCase()}`;
      if (declared !== dirSlug) {
        warnings.push(`Frontmatter slug "${meta.slug}" did not match directory "${expectedDirName}"; using "${dirSlug}".`);
      }
    }
    slug = dirSlug;
  } else {
    if (typeof meta.slug !== 'string') {
      throw new Error('SKILL.md frontmatter is missing required "slug" field');
    }
    slug = normalizeSkillSlug(meta.slug);
  }

  const dirName = slug.slice(1);
  const id =
    typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : `skill-${dirName}`;
  const name =
    typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : dirName;
  const description =
    typeof meta.description === 'string' ? meta.description.trim() : '';

  let version = '1.0.0';
  if (typeof meta.version === 'string' && isValidSemVer(meta.version)) {
    version = meta.version.trim();
  } else if (meta.version !== undefined) {
    warnings.push(`Malformed version "${String(meta.version)}"; defaulting to "1.0.0".`);
  }

  const role =
    typeof meta.role === 'string' && meta.role.trim() ? meta.role.trim() : 'implementer';

  const rawDomains = Array.isArray(meta.domains) ? meta.domains : ['WORK', 'PERSONAL', 'EXTRAS'];
  const domains = [...new Set(
    rawDomains
      .map((d) => String(d).trim().toUpperCase())
      .filter((d): d is DomainName => VALID_DOMAINS.has(d as DomainName))
  )];
  if (domains.length === 0) {
    domains.push('PERSONAL');
  }

  const rawMcps = Array.isArray(meta.required_mcps) ? meta.required_mcps : [];
  const requiredMcps = [...new Set(rawMcps.map((m) => String(m).trim()).filter(Boolean))];

  const enabled = typeof meta.enabled === 'boolean' ? meta.enabled : true;
  const updatedAt =
    typeof meta.updated_at === 'string' && meta.updated_at.trim()
      ? meta.updated_at.trim()
      : null;

  const extraFrontmatter: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!KNOWN_FRONTMATTER_KEYS.has(k)) {
      extraFrontmatter[k] = v;
    }
  }

  return {
    id,
    slug,
    name,
    description,
    version,
    role,
    domains,
    requiredMcps,
    enabled,
    updatedAt,
    promptTemplate: body,
    ...(Object.keys(extraFrontmatter).length > 0 ? { extraFrontmatter } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function serializeSkillMarkdown(skill: ParsedSkillFile): string {
  const slug = normalizeSkillSlug(skill.slug);
  const ordered: Record<string, unknown> = {
    id: skill.id || `skill-${slug.slice(1)}`,
    slug,
    name: skill.name.trim(),
    description: (skill.description ?? '').trim(),
    version: isValidSemVer(skill.version) ? skill.version.trim() : '1.0.0',
    role: skill.role.trim() || 'implementer',
    domains: [...new Set(skill.domains)],
    required_mcps: [...new Set(skill.requiredMcps)],
    enabled: Boolean(skill.enabled),
    updated_at: skill.updatedAt || new Date().toISOString(),
  };

  if (skill.extraFrontmatter) {
    for (const [k, v] of Object.entries(skill.extraFrontmatter)) {
      if (!KNOWN_FRONTMATTER_KEYS.has(k) && v !== undefined) {
        ordered[k] = v;
      }
    }
  }

  const yamlBlock = yamlStringify(ordered, { lineWidth: 0 }).trimEnd();
  const body = skill.promptTemplate.replace(/\r\n/g, '\n').trim();
  const output = `---\n${yamlBlock}\n---\n\n${body}\n`;

  const bytes = Buffer.byteLength(output, 'utf8');
  if (bytes > MAX_SKILL_FILE_BYTES) {
    throw new Error(`Serialized SKILL.md exceeds maximum size of ${MAX_SKILL_FILE_BYTES} bytes`);
  }
  return output;
}

const SECRET_LEAK_RULES: Array<{ pattern: RegExp; message: string; allowExample?: boolean }> = [
  {
    pattern: /(^|[\s"'=`])\.env(\.[a-zA-Z0-9_-]+)?($|[\s"'`])/i,
    message: 'Prompt references .env files (blocked by Hub Guard).',
    allowExample: true,
  },
  {
    pattern: /\bprintenv\b/i,
    message: 'Prompt references `printenv` (blocked by Hub Guard).',
  },
  {
    pattern: /provider-secrets\.json\b/i,
    message: 'Prompt references `provider-secrets.json` (blocked by Hub Guard).',
  },
  {
    pattern: /\/proc\/(self|\d+)\/environ/i,
    message: 'Prompt references `/proc/*/environ` (blocked by Hub Guard).',
  },
  {
    pattern: /\bdocker\s+compose\s+config\b/i,
    message: 'Prompt references `docker compose config` (blocked by Hub Guard).',
  },
  {
    pattern: /\bsk-[A-Za-z0-9]{20,}\b/,
    message: 'Prompt contains a literal API key (sk-...) (blocked by Hub Guard).',
  },
  {
    pattern: /\bghp_[A-Za-z0-9]{20,}\b/,
    message: 'Prompt contains a literal GitHub token (ghp_...) (blocked by Hub Guard).',
  },
  {
    pattern: /github_pat_/,
    message: 'Prompt contains a literal GitHub PAT (github_pat_...) (blocked by Hub Guard).',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/,
    message: 'Prompt contains a literal Google API key (AIza...) (blocked by Hub Guard).',
  },
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    message: 'Prompt contains a literal private key block (blocked by Hub Guard).',
  },
];

const ALWAYS_BLOCKED_WORK_MCPS = new Set(['github', 'notebooklm-mcp']);

export function verifySkill(
  input: SkillVerifyInput,
  mcpConfigs: McpServerConfig[] = []
): SkillVerifyResult {
  const checks: SkillVerifyCheck[] = [];

  const pushCheck = (name: string, passed: boolean, message: string, fix?: string) => {
    checks.push({ name, label: name, passed, ok: passed, message, ...(fix && !passed ? { fix } : {}) });
  };

  // 1. Slug validation (when provided)
  if (input.slug !== undefined) {
    const slugOk = SKILL_SLUG_REGEX.test(input.slug.trim().toLowerCase());
    pushCheck(
      'slug-format',
      slugOk,
      slugOk
        ? `Valid skill slug (${input.slug}).`
        : `Invalid slug "${input.slug}". Must match ${SKILL_SLUG_REGEX.source}.`,
      'Go to Identity and set a lowercase slug starting with "/" using only letters, numbers, and hyphens (e.g. /my-skill).'
    );
  }

  // 2. Prompt non-empty & within size limit
  const prompt = String(input.promptTemplate ?? '').trim();
  const promptBytes = Buffer.byteLength(prompt, 'utf8');
  const promptOk = prompt.length > 0 && promptBytes <= MAX_SKILL_FILE_BYTES;
  pushCheck(
    'prompt-valid',
    promptOk,
    promptOk
      ? 'Prompt template is non-empty and within size limits.'
      : prompt.length === 0
        ? 'Prompt template must not be empty.'
        : `Prompt template exceeds ${MAX_SKILL_FILE_BYTES} bytes.`,
    prompt.length === 0
      ? 'Go to Prompt & MCPs and enter instructions for the skill prompt template.'
      : `Shorten the prompt template in Prompt & MCPs to under ${Math.round(MAX_SKILL_FILE_BYTES / 1024)} KB.`
  );

  // 3. Secret leak guard
  const leakViolations: string[] = [];
  for (const rule of SECRET_LEAK_RULES) {
    if (rule.pattern.test(prompt)) {
      if (rule.allowExample && /\.env\.(example|sample|template)\b/i.test(prompt)) {
        // Check if there is still a non-example .env reference
        const stripped = prompt.replace(/\.env\.(example|sample|template)\b/gi, '');
        if (!rule.pattern.test(stripped)) continue;
      }
      leakViolations.push(rule.message);
    }
  }
  pushCheck(
    'secret-guard',
    leakViolations.length === 0,
    leakViolations.length === 0
      ? 'Passed .env and secret-store guard checks.'
      : leakViolations.join(' '),
    'Go to Prompt & MCPs and remove references to ".env", "printenv", "provider-secrets.json", or literal keys/tokens from the prompt (use ".env.example" or generic wording like "dotenv files" instead).'
  );

  // 4. WORK domain MCP isolation
  const domains = input.domains ?? [];
  const requiredMcps = input.requiredMcps ?? [];
  const blockedWorkMcps: string[] = [];
  if (domains.includes('WORK')) {
    const byId = new Map(mcpConfigs.map((m) => [m.id, m]));
    const byName = new Map(mcpConfigs.map((m) => [m.name, m]));
    for (const mcpId of requiredMcps) {
      if (ALWAYS_BLOCKED_WORK_MCPS.has(mcpId)) {
        blockedWorkMcps.push(mcpId);
        continue;
      }
      const cfg = byId.get(mcpId) ?? byName.get(mcpId);
      if (cfg && !isMcpAllowedInDomain(cfg, 'WORK')) {
        blockedWorkMcps.push(mcpId);
      }
    }
  }
  pushCheck(
    'work-isolation',
    blockedWorkMcps.length === 0,
    blockedWorkMcps.length === 0
      ? 'Passed WORK domain MCP isolation checks.'
      : `WORK domain cannot require blocked MCP(s): ${blockedWorkMcps.join(', ')}.`,
    `Go to Prompt & MCPs and either uncheck the WORK domain, or uncheck the personal/blocked MCP(s): ${blockedWorkMcps.join(', ')}.`
  );

  const failed = checks.filter((c) => !c.passed);
  const passed = failed.length === 0;
  const numericScore = Math.max(0, 100 - failed.length * 30);
  const score = `${numericScore}/100`;
  const notes = passed
    ? 'Passed Hub Guard secret and WORK isolation checks.'
    : failed.map((c) => c.message).join(' ');

  return { passed, score, checks, notes };
}
