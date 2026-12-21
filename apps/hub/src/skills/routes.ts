import { builtins, resolveMcpName } from '../mcp/builtins.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { isMcpAllowedInDomain, redactSecrets } from '../guard.js';
import type { ResearchService } from '../research.js';
import type { DomainName, McpServerConfig } from '../types.js';
import { normalizeSkillSlug } from './format.js';
import type { SkillsConfigFile } from './config.js';
import {
  SkillHttpError,
  type CreateSkillInput,
  type SkillsService,
  type UpdateSkillInput,
} from './service.js';

export interface SkillRoutesDeps {
  skillsService: SkillsService;
  draftSkill?: (specs: string, existing?: SkillDraftExisting) => ReturnType<typeof draftSkillFromSpecs>;
}

export interface SkillDraftExisting {
  slug?: string; name?: string; description?: string; role?: string; domains?: DomainName[];
  requiredMcps?: string[]; promptTemplate?: string;
}

const VALID_DOMAINS = new Set<DomainName>(['WORK', 'PERSONAL', 'EXTRAS']);
const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    slug: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    role: { type: 'string' },
    domains: { type: 'array', items: { type: 'string', enum: [...VALID_DOMAINS] } },
    requiredMcps: { type: 'array', items: { type: 'string' } },
    promptTemplate: { type: 'string' },
    changeNote: { type: 'string' },
  },
  required: ['slug', 'name', 'description', 'role', 'domains', 'requiredMcps', 'promptTemplate'],
};

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replaceAll('\0', '').replace(/\r\n?/g, '\n').trim() : '';
}

function cleanList(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map(cleanText).filter(Boolean))] : [];
}

export async function draftSkillFromSpecs(
  specs: string,
  existing: SkillDraftExisting | undefined,
  roles: Array<{ id: string; label: string; description: string }>,
  taskRoutes: Array<{ id: string; label: string; description: string }>,
  servers: McpServerConfig[],
  existingSlugs: string[],
  research: Pick<ResearchService, 'completeOnce'>,
) {
  const mcps = [...builtins, ...servers].flatMap(({ id }) => {
    const server = resolveMcpName(id, servers);
    if (!server || ('enabled' in server && !server.enabled)) return [];
    return [{ id, name: 'name' in server ? server.name : id, description: server.description,
      domains: [...VALID_DOMAINS].filter(domain => isMcpAllowedInDomain(server, domain)),
      workAllowed: isMcpAllowedInDomain(server, 'WORK') }];
  });
  const sharedContext = [
    'Workflow stage roles: ' + JSON.stringify(roles),
    'Granular task routes (also valid delegation roles): ' + JSON.stringify(taskRoutes),
    'domains is an array of WORK, PERSONAL or EXTRAS. Default to ["PERSONAL"].',
    'requiredMcps is an array of necessary IDs only, or []. WORK requires workAllowed=true.',
    'Available MCPs: ' + JSON.stringify(mcps),
    '9hub Architecture & Infrastructure:',
    '- Skills are invoked via /slug in ADE chat and appended to the Main Lead orchestrator prompt.',
    '- The Main Lead delegates subtasks to routed worker agents (role from workflow/task routes) via POST /api/sessions/<sessionId>/delegate and monitors them with hc wait, hc read, hc send.',
    '- Domain isolation: WORK blocks personal MCPs (github, notebooklm-mcp) and gh CLI; Use each MCP only in its listed domains. Never instruct reading .env, printenv, or provider-secrets.json.',
    '- Design-first skills can write proposals to Proposals/<slug>.md (status: "review") in the session vault and await explicit user approval before implementation.',
  ];

  const prompt = existing
    ? [
        'You are making a targeted, incremental EDIT to an existing 9hub skill. Do NOT rewrite the skill from scratch.',
        'Return ONLY a strict JSON object with keys ' + [...DRAFT_SCHEMA.required, 'changeNote'].join(', ') + '.',
        ...(existing.slug ? ['Keep slug EXACTLY unchanged: ' + existing.slug] : []),
        'Keep existing name, description, role, domains, and requiredMcps EXACTLY unchanged unless the requested addition/adjustment specifically requires changing them or fixing a WORK/secret-guard violation.',
        'Treat the requested focus strictly as an ADDITION or ADJUSTMENT to integrate into the existing promptTemplate — NEVER discard or replace the original promptTemplate.',
        ...sharedContext,
        '',
        '=== EXISTING SKILL METADATA ===',
        JSON.stringify({
          slug: existing.slug,
          name: existing.name,
          description: existing.description ?? '',
          role: existing.role,
          domains: existing.domains ?? [],
          requiredMcps: existing.requiredMcps ?? [],
        }),
        '',
        '=== ORIGINAL PROMPT TEMPLATE (START FROM THIS EXACT TEXT AND PRESERVE IT) ===',
        existing.promptTemplate ?? '',
        '=== END ORIGINAL PROMPT TEMPLATE ===',
        '',
        '=== REQUESTED ADDITION / ADJUSTMENT ===',
        specs.trim()
          ? specs.trim()
          : 'No specific focus given — keep the original promptTemplate intact and make only light, targeted improvements for clarity or 9hub guard compliance.',
        '',
        '=== INSTRUCTIONS ===',
        '1. Start from the EXACT ORIGINAL PROMPT TEMPLATE above.',
        '2. Preserve all existing steps, rules, and phrasing unless they directly conflict with the requested addition/adjustment.',
        '3. Merge the requested addition/adjustment naturally into the existing promptTemplate.',
        '4. Set changeNote to a concise one-line summary of what you added or adjusted.',
      ].join('\n')
    : [
        'Draft a reusable 9hub skill. Return only a strict JSON object with keys ' + [...DRAFT_SCHEMA.required, 'changeNote'].join(', ') + '.',
        'Use a /lowercase-kebab-case slug (max 64 characters after /), a short name and a one-line description.',
        'Write promptTemplate as standalone instructions for the agent. Do not perform the task.',
        'Choose role from the workflow stage roles below. Use its id as role.',
        'Existing skill slugs (avoid duplicates and follow this naming style): ' + JSON.stringify(existingSlugs),
        ...sharedContext,
        '- Prompt templates should be crisp, actionable, step-by-step instructions tailored to 9hub delegation, roles and tools.',
        'User specifications: ' + JSON.stringify(specs),
      ].join('\n');
  const { text, provider, model } = await research.completeOnce(prompt, DRAFT_SCHEMA);
  try {
    // Discard outer fences and prose while preserving code blocks inside promptTemplate.
    const body = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    const raw = JSON.parse(body) as Record<string, unknown>;
    const slug = normalizeSkillSlug(cleanText(raw.slug));
    const promptTemplate = cleanText(raw.promptTemplate);
    if (!promptTemplate) throw new Error('Missing prompt template');
    const domains = [...new Set(cleanList(raw.domains).map(d => d.toUpperCase() as DomainName))]
      .filter(d => VALID_DOMAINS.has(d));
    if (!domains.length) domains.push('PERSONAL');
    const allowed = new Set(mcps.filter(m => domains.every(d => m.domains.includes(d))).map(m => m.id));
    const role = cleanText(raw.role);
    const draft = {
      slug: existing?.slug ? normalizeSkillSlug(existing.slug) : slug,
      name: cleanText(raw.name) || slug.slice(1),
      description: cleanText(raw.description),
      role: roles.some(candidate => candidate.id === role) || taskRoutes.some(candidate => candidate.id === role) ? role : 'implementer-medium',
      domains,
      requiredMcps: cleanList(raw.requiredMcps).filter(id => allowed.has(id)),
      promptTemplate,
      ...(cleanText(raw.changeNote).length <= 120 && cleanText(raw.changeNote) ? { changeNote: cleanText(raw.changeNote) } : {}),
    };
    return { draft, provider, model };
  } catch {
    throw new SkillHttpError(502, 'Research returned an invalid skill draft. Expected JSON with a valid slug and non-empty promptTemplate.');
  }
}

function handleRouteError(reply: FastifyReply, err: unknown) {
  if (err instanceof SkillHttpError) {
    return reply.code(err.statusCode).send({
      error: redactSecrets(err.message),
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
  }
  const message = redactSecrets((err as Error)?.message ?? String(err));
  const statusCode =
    message.includes('Invalid ') || message.includes('must ') ? 400 : 500;
  return reply.code(statusCode).send({ error: message });
}

export function registerSkillRoutes(app: FastifyInstance, deps: SkillRoutesDeps): void {
  const { skillsService } = deps;

  app.get('/api/skills', async (req, reply) => {
    try {
      const query = (req.query ?? {}) as { domain?: string };
      let domain: DomainName | undefined;
      if (query.domain) {
        const upper = String(query.domain).toUpperCase() as DomainName;
        if (!VALID_DOMAINS.has(upper)) {
          return reply.code(400).send({ error: `Invalid domain filter: "${query.domain}"` });
        }
        domain = upper;
      }
      return {
        skills: skillsService.listSkills(domain),
        sync: skillsService.getStatus(),
      };
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.get('/api/skills/status', async (_req, reply) => {
    try {
      return skillsService.getStatus();
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.get('/api/skills/config', async (_req, reply) => {
    try {
      return skillsService.getConfig();
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.put('/api/skills/config', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as Partial<SkillsConfigFile>;
      return skillsService.updateConfig(body);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post<{ Body: { specs?: string; existing?: SkillDraftExisting } }>('/api/skills/draft', async (req, reply) => {
    const specs = req.body?.specs;
    const existing = req.body?.existing;
    if ((existing === undefined && (typeof specs !== 'string' || specs.length > 16_000 || !specs.trim()))
      || (existing !== undefined && specs !== undefined && (typeof specs !== 'string' || specs.length > 16_000))) {
      return reply.code(400).send({ error: 'specs must be a non-empty string of at most 16,000 characters.' });
    }
    if (!deps.draftSkill) {
      return reply.code(422).send({ error: 'Configure a Research provider and model in Agent Routing to draft skills.' });
    }
    try {
      return await deps.draftSkill(typeof specs === 'string' ? specs.trim() : '', existing);
    } catch (err) {
      if (err instanceof SkillHttpError) return handleRouteError(reply, err);
      return reply.code(502).send({ error: 'Research could not draft the skill. Check the provider, model and credentials.' });
    }
  });

  app.post('/api/skills/verify', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as {
        slug?: string;
        promptTemplate?: string;
        domains?: DomainName[];
        requiredMcps?: string[];
      };
      return skillsService.verify({
        slug: body.slug,
        promptTemplate: body.promptTemplate ?? '',
        domains: Array.isArray(body.domains) ? body.domains : ['PERSONAL'],
        requiredMcps: Array.isArray(body.requiredMcps) ? body.requiredMcps : [],
      });
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/skills', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as CreateSkillInput;
      const result = await skillsService.createSkill({
        slug: body.slug,
        name: body.name,
        description: body.description,
        role: body.role || 'implementer',
        domains: Array.isArray(body.domains) ? body.domains : ['PERSONAL'],
        requiredMcps: Array.isArray(body.requiredMcps) ? body.requiredMcps : [],
        promptTemplate: body.promptTemplate ?? '',
        enabled: body.enabled,
      });
      return reply.code(201).send(result);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/skills/sync', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { flushMetrics?: boolean };
      return await skillsService.syncNow({ flushMetrics: Boolean(body.flushMetrics) });
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/skills/resolve-conflict', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { strategy?: string };
      if (body.strategy !== 'keep_local' && body.strategy !== 'accept_remote') {
        return reply
          .code(400)
          .send({ error: 'Invalid strategy. Expected "keep_local" or "accept_remote".' });
      }
      return await skillsService.resolveConflict(body.strategy);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/skills/run', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { slug?: string; ok?: boolean };
      if (!body.slug || !String(body.slug).trim()) {
        return reply.code(400).send({ error: 'Missing required "slug" field.' });
      }
      skillsService.recordRun(String(body.slug), body.ok !== false);
      return { ok: true };
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.patch('/api/skills/:name', async (req, reply) => {
    try {
      const { name } = req.params as { name: string };
      const body = (req.body ?? {}) as UpdateSkillInput;
      return await skillsService.updateSkill(decodeURIComponent(name), body);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.delete('/api/skills/:name', async (req, reply) => {
    try {
      const { name } = req.params as { name: string };
      return await skillsService.deleteSkill(decodeURIComponent(name));
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.get('/api/skills/:name/history', async (req, reply) => {
    try {
      const { name } = req.params as { name: string };
      const query = (req.query ?? {}) as { limit?: string };
      const limit = query.limit ? Number(query.limit) : 25;
      return await skillsService.getSkillHistory(
        decodeURIComponent(name),
        Number.isFinite(limit) ? limit : 25
      );
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.get('/api/skills/:name/history/:sha', async (req, reply) => {
    try {
      const { name, sha } = req.params as { name: string; sha: string };
      return await skillsService.getSkillRevision(decodeURIComponent(name), sha);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/skills/:name/restore', async (req, reply) => {
    try {
      const { name } = req.params as { name: string };
      const body = (req.body ?? {}) as { sha?: string };
      if (!body.sha || !String(body.sha).trim()) {
        return reply.code(400).send({ error: 'Missing required "sha" field.' });
      }
      return await skillsService.restoreSkill(decodeURIComponent(name), String(body.sha).trim());
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });
}
