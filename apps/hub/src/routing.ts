import fs from 'node:fs';
import path from 'node:path';
import type { ProviderRegistry } from './providers.js';
import type {
  DomainName, ProviderId, ResolvedRoute, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfigFile, TaskComplexity,
} from './types.js';

type AgentRoute = ResolvedRoute & { warnings: string[]; fromModel?: string };

export class ModelDisabledError extends Error {
  constructor(
    readonly target: RouteTarget,
    readonly role: string,
    reason: Exclude<RouteTargetStatus, 'ok'>,
    explicit: boolean,
  ) {
    const detail = reason === 'provider-disabled' ? 'the provider is disabled or unavailable in this domain'
      : reason === 'unknown-model' ? 'the model is unknown' : 'the model is disabled';
    const action = explicit ? 'Choose an enabled provider/model override.' : 'Configure an enabled model or fallback in Agent Routing.';
    super(`Cannot route ${role} to ${target.provider}/${target.model} because ${detail}. ${action}`);
  }

  toResponse() {
    return { error: 'model-disabled', provider: this.target.provider, model: this.target.model, role: this.role, message: this.message };
  }
}

const VALID_PROVIDERS = new Set<ProviderId>(['claude', 'gemini-neon', 'codex', 'opencode', 'ollama']);

const ROLE_ALIASES: Record<string, string> = {
  // The planner is a delegated worker, not the lead session. Its key used to be `lead-orchestrator`.
  'lead-orchestrator': 'planner',
  lead: 'planner',
  orchestrator: 'planner',
  planning: 'planner',
  plan: 'planner',
  system: 'planner',
  'system-design': 'planner',
  architect: 'planner',
  architecture: 'planner',
  ui: 'ui-design',
  'ui-designer': 'ui-design',
  frontend: 'ui-design',
  designer: 'ui-design',
  'implementer-high': 'implementer-complex',
  'implementor-complex': 'implementer-complex',
  'implementor-high': 'implementer-complex',
  'implementor-medium': 'implementer-medium',
  'implementor-low': 'implementer-low',
  implementer: 'implementer-medium',
  implementor: 'implementer-medium',
  impl: 'implementer-medium',
  feature: 'implementer-medium',
  review: 'reviewer',
  'code-reviewer': 'reviewer',
  audit: 'reviewer',
  test: 'tester',
  qa: 'tester',
  docs: 'doc-writer',
  documentation: 'doc-writer',
  explorer: 'repo-search',
  search: 'repo-search',
  grep: 'repo-search',
  bash: 'bash-build',
  build: 'bash-build',
  git: 'git-ops',
  lint: 'lint-format',
  format: 'lint-format',
  security: 'security-audit',
  debug: 'deep-debug',
  browser: 'visual-verify',
  visual: 'visual-verify',
};

function normalizeRole(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return ROLE_ALIASES[cleaned] || cleaned;
}

const OLD_PLANNER_DESCRIPTION = 'Spec breakdown, architecture planning, and cross-agent orchestration';

/** Renames the `lead-orchestrator` route to `planner`, keeping its position in the table. */
function renamePlannerRoute(roles: Record<string, RoleRoutingRule>): Record<string, RoleRoutingRule> {
  if (!roles['lead-orchestrator'] || roles.planner) return roles;
  return Object.fromEntries(
    Object.entries(roles).map(([key, rule]) => {
      if (key !== 'lead-orchestrator') return [key, rule];
      const description =
        rule.description === OLD_PLANNER_DESCRIPTION ? 'Spec breakdown and architecture planning' : rule.description;
      return ['planner', { ...rule, description }];
    })
  );
}

export const WIKI_CURATOR_ROLE = 'wiki-curator';

const wikiCurator: RoleRoutingRule = {
  label: 'Project Wiki Curator',
  description: 'Summarize approved decisions and completed work for project wiki pages',
  hubOnly: true,
  default: { provider: 'claude', model: 'sonnet' },
  fallback: { provider: 'gemini-neon', model: 'claude-sonnet-5-5-high' },
  byComplexity: {
    low: { provider: 'claude', model: 'sonnet' },
    medium: { provider: 'claude', model: 'sonnet' },
    high: { provider: 'claude', model: 'opus' },
  },
};

function migrateRoles(config: RoutingConfigFile): RoutingConfigFile {
  for (const table of [config, ...(config.presets ?? [])]) {
    table.roles = renamePlannerRoute(table.roles);
    table.roles[WIKI_CURATOR_ROLE] = {
      ...structuredClone(wikiCurator),
      ...table.roles[WIKI_CURATOR_ROLE],
      hubOnly: true,
    };
  }
  return config;
}

export class AgentRouter {
  private config: RoutingConfigFile;
  private readonly primaryPath: string;
  private readonly fallbackPath: string;

  constructor(
    rootDir: string,
    private readonly onQuotaFallback?: (provider: ProviderId) => void,
    private readonly providers?: Pick<ProviderRegistry, 'resolveModel' | 'validateRouteTarget'>,
  ) {
    this.primaryPath = path.join(rootDir, 'config/routing.json');
    this.fallbackPath = path.join(rootDir, 'config/routing.example.json');
    const target = fs.existsSync(this.primaryPath) ? this.primaryPath : this.fallbackPath;
    // Saved configs may still name the removed `gemini` provider; it now maps to Antigravity.
    this.config = JSON.parse(fs.readFileSync(target, 'utf8'), (_key, value) => {
      if (value?.provider !== 'gemini') return value;
      const retiredModel = /^(default|auto|gemini-2\.)/.test(value.model || 'default');
      return { ...value, provider: 'gemini-neon', model: retiredModel ? 'gemini-4-hydrogen-medium' : value.model };
    }) as RoutingConfigFile;
    migrateRoles(this.config);
  }

  getConfig(): RoutingConfigFile {
    return structuredClone(this.config);
  }

  updateConfig(next: RoutingConfigFile): RoutingConfigFile {
    next = migrateRoles(structuredClone(next));
    fs.mkdirSync(path.dirname(this.primaryPath), { recursive: true });
    fs.writeFileSync(this.primaryPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    this.config = next;
    return this.getConfig();
  }

  isHubOnlyRole(role?: string): boolean {
    const key = normalizeRole(role);
    return this.config.roles[key]?.hubOnly === true || this.config.taskRoutes?.[key]?.hubOnly === true;
  }

  private classifyTask(task?: string): { key: string; rule: RoleRoutingRule } | null {
    const text = (task || '').trim().toLowerCase();
    if (!text || !this.config.taskRoutes) return null;
    let best: { key: string; rule: RoleRoutingRule; score: number } | null = null;
    for (const [key, rule] of Object.entries(this.config.taskRoutes)) {
      if (this.isHubOnlyRole(key)) continue;
      const kws = rule.keywords || [];
      let score = 0;
      for (const kw of kws) {
        const needle = kw.toLowerCase();
        if (text.includes(needle)) {
          score += needle.length >= 6 ? 2 : 1;
        }
      }
      if (score > 0 && (!best || score > best.score)) {
        best = { key, rule, score };
      }
    }
    return best ? { key: best.key, rule: best.rule } : null;
  }

  private pickTargetForComplexity(
    rule: RoleRoutingRule,
    complexity?: TaskComplexity
  ): { target: RouteTarget; usedComplexity: boolean } {
    const level: TaskComplexity = complexity || 'medium';
    const tierTarget = rule.byComplexity?.[level];
    if (tierTarget) {
      return { target: tierTarget, usedComplexity: Boolean(complexity) };
    }
    return { target: rule.byComplexity?.medium || rule.default, usedComplexity: false };
  }

  private pickFallbackTarget(
    rule: RoleRoutingRule,
    primary: RouteTarget,
    domain?: DomainName,
    explicitOnly = false,
  ): RouteTarget | undefined {
    const fallback = this.enabledTarget(rule.fallback, domain);
    if (explicitOnly || (fallback && fallback.provider !== primary.provider)) return fallback;
    const candidates = [
      rule.byComplexity?.high,
      rule.byComplexity?.medium,
      rule.byComplexity?.low,
      this.config.defaultOrchestratorFallback,
    ];
    for (const candidate of candidates) {
      if (candidate && candidate.provider !== primary.provider) {
        const enabled = this.enabledTarget(candidate, domain);
        if (enabled) return enabled;
      }
    }
    return fallback;
  }

  private targetStatus(target: RouteTarget, domain?: DomainName): RouteTargetStatus {
    return this.providers?.validateRouteTarget(target, domain) ?? 'ok';
  }

  private canonicalTarget(target: RouteTarget): RouteTarget {
    if (!this.providers || typeof target.model !== 'string') return target;
    return { provider: target.provider, model: this.providers.resolveModel(target.provider, target.model).value };
  }

  private enabledTarget(target?: RouteTarget, domain?: DomainName): RouteTarget | undefined {
    return target && this.targetStatus(target, domain) === 'ok' ? this.canonicalTarget(target) : undefined;
  }

  private resolveTarget(
    route: ResolvedRoute,
    params: { domain?: DomainName; exhaustedProviders?: Set<ProviderId> },
    rule?: RoleRoutingRule,
  ): AgentRoute {
    const status = this.targetStatus(route, params.domain);
    const primary = this.canonicalTarget(route);
    const fallback = rule
      ? this.pickFallbackTarget(rule, primary, params.domain, status !== 'ok')
      : this.enabledTarget(route.fallback, params.domain);
    const explicit = route.source === 'override';
    if (status !== 'ok') {
      if (explicit || !fallback) throw new ModelDisabledError(primary, route.normalizedRole, status, explicit);
      const fallbackReason = `${route.model} disabled`;
      return {
        ...route,
        ...fallback,
        fallback: undefined,
        fromModel: route.model,
        usedFallback: true,
        fallbackReason,
        warnings: [`${fallbackReason}. Using ${fallback.provider}/${fallback.model}.`],
      };
    }
    const resolved: AgentRoute = {
      ...route,
      ...primary,
      fallback: fallback?.provider === primary.provider && fallback.model === primary.model ? undefined : fallback,
      fromModel: primary.model !== route.model ? route.model : undefined,
      warnings: [],
    };
    return explicit ? resolved : this.applyQuotaFallback(resolved, params.exhaustedProviders);
  }

  private applyQuotaFallback(
    route: AgentRoute,
    exhaustedProviders?: Set<ProviderId>
  ): AgentRoute {
    if (
      this.config.autoFallbackOnQuota === false ||
      !exhaustedProviders ||
      !exhaustedProviders.has(route.provider) ||
      !route.fallback ||
      exhaustedProviders.has(route.fallback.provider)
    ) {
      return route;
    }
    this.onQuotaFallback?.(route.provider);
    const fallbackReason = `${route.provider} quota near limit`;
    return {
      ...route,
      provider: route.fallback.provider,
      model: route.fallback.model,
      fallback: undefined,
      fromModel: route.fromModel ?? route.model,
      usedFallback: true,
      fallbackReason,
      warnings: [...route.warnings, `${fallbackReason}. Using ${route.fallback.provider}/${route.fallback.model}.`],
    };
  }

  resolveRoute(params: {
    role?: string;
    taskType?: string;
    task?: string;
    complexity?: TaskComplexity;
    provider?: ProviderId;
    model?: string;
    domain?: DomainName;
    exhaustedProviders?: Set<ProviderId>;
  }): AgentRoute {
    const rawRole = params.taskType || params.role;
    let normalizedRole = normalizeRole(rawRole);
    if (normalizedRole === 'implementer-medium' && params.complexity) {
      const mapped =
        params.complexity === 'high'
          ? 'implementer-complex'
          : params.complexity === 'low'
            ? 'implementer-low'
            : 'implementer-medium';
      if (this.config.roles[mapped]) normalizedRole = mapped;
    }

    if (
      this.config.allowAgentOverride &&
      params.provider &&
      VALID_PROVIDERS.has(params.provider) &&
      typeof params.model === 'string' &&
      params.model.trim()
    ) {
      return this.resolveTarget({
        provider: params.provider,
        model: params.model.trim(),
        normalizedRole: normalizedRole || 'custom',
        matchedRouteType: 'override',
        complexity: params.complexity,
        source: 'override',
      }, params);
    }

    // 1. Explicit granular task route match
    if (normalizedRole && normalizedRole !== 'auto' && normalizedRole !== WIKI_CURATOR_ROLE && this.config.taskRoutes?.[normalizedRole]) {
      const rule = this.config.taskRoutes[normalizedRole];
      const { target } = this.pickTargetForComplexity(rule, params.complexity);
      return this.resolveTarget(
        {
          provider: target.provider,
          model: target.model,
          normalizedRole,
          matchedRouteType: 'task',
          complexity: params.complexity || 'medium',
          source: 'task',
        },
        params,
        rule,
      );
    }

    // 2. Explicit workflow stage role match
    if (normalizedRole && normalizedRole !== 'auto' && this.config.roles[normalizedRole]) {
      const rule = this.config.roles[normalizedRole];
      const { target, usedComplexity } = this.pickTargetForComplexity(rule, params.complexity);
      return this.resolveTarget(
        {
          provider: target.provider,
          model: target.model,
          normalizedRole,
          matchedRouteType: 'workflow',
          complexity: params.complexity || 'medium',
          source: usedComplexity ? 'role+complexity' : 'role',
        },
        params,
        rule,
      );
    }

    // 3. Auto-classify granular task route from prompt text
    const classified = this.classifyTask(params.task);
    if (classified) {
      const { target } = this.pickTargetForComplexity(classified.rule, params.complexity);
      return this.resolveTarget(
        {
          provider: target.provider,
          model: target.model,
          normalizedRole: classified.key,
          matchedRouteType: 'task',
          complexity: params.complexity || 'medium',
          source: 'task-auto',
        },
        params,
        classified.rule,
      );
    }

    // 4. Default orchestrator fallback
    return this.resolveTarget(
      {
        provider: this.config.defaultOrchestrator.provider,
        model: this.config.defaultOrchestrator.model,
        fallback: this.config.defaultOrchestratorFallback,
        normalizedRole: normalizedRole || 'implementer-medium',
        matchedRouteType: 'fallback',
        complexity: params.complexity || 'medium',
        source: 'fallback',
      },
      params,
    );
  }

  renderDelegationPolicy(sessionId: string, hubUrl: string, domain?: DomainName): string {
    const formatRule = ([k, r]: [string, RoleRoutingRule]) => {
      const tiers = r.byComplexity && (r.byComplexity.low || r.byComplexity.medium || r.byComplexity.high);
      const targets: [string, RouteTarget | undefined][] = tiers
        ? [
            ['Low', this.pickTargetForComplexity(r, 'low').target],
            ['Medium', this.pickTargetForComplexity(r, 'medium').target],
            ['High', this.pickTargetForComplexity(r, 'high').target],
          ]
        : [['Primary', r.default]];
      targets.push(['Fallback', r.fallback]);
      const enabled = targets.flatMap(([label, target]) => {
        const model = this.enabledTarget(target, domain);
        return model ? [`${label} \`${model.provider}/${model.model}\``] : [];
      });
      return enabled.length ? [`- \`${k}\` (${r.label}): ${enabled.join(' | ')}`] : [];
    };
    const workflowLines = Object.entries(this.config.roles).filter(([key]) => !this.isHubOnlyRole(key)).flatMap(formatRule);
    const taskLines = Object.entries(this.config.taskRoutes || {}).filter(([key]) => !this.isHubOnlyRole(key)).flatMap(formatRule);
    return [
      `# niu-heimar Agent Routing & Delegation Policy (Session ${sessionId})`,
      '',
      'To delegate work using the enforced routing table (with complexity tiers and automatic quota fallback), call:',
      '```bash',
      `curl -sS -X POST ${hubUrl}/api/sessions/${sessionId}/delegate \\`,
      `  -H 'Content-Type: application/json' \\`,
      `  -d '{"role":"<route-key-or-auto>","complexity":"low|medium|high","task":"<clear task description>"}'`,
      '```',
      'Then monitor or steer workers with `hc wait <herdr_id>`, `hc read <herdr_id>`, and `hc send <herdr_id> "<msg>"`.',
      'Check `resolved.warnings` for fallback details. A 422 `model-disabled` response identifies the route that needs an enabled model.',
      '',
      '## Workflow Stage Routes',
      ...workflowLines,
      '',
      '## Granular Task Routes',
      ...taskLines,
    ].join('\n');
  }
}
