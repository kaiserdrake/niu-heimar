import fs from 'node:fs';
import path from 'node:path';
import type { ProviderRegistry } from './providers.js';
import type {
  DomainName, ProviderId, ResearchGroundingMode, ResearchRouteTarget, ResolvedRoute, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfigFile, TaskComplexity,
} from './types.js';

export interface ResolvedResearchRoute extends ResearchRouteTarget {
  grounding: ResearchGroundingMode;
  fallback?: ResearchRouteTarget;
  usedFallback?: boolean;
  fallbackReason?: string;
  source: 'override' | 'default' | 'fallback';
}

type AgentRoute = ResolvedRoute & { warnings: string[]; fromModel?: string };

function formatTarget(target: RouteTarget): string {
  return `${target.provider}/${target.model}${target.effort === undefined ? '' : ` @${target.effort}`}`;
}

function targetProblem(target: { provider: string; model: string; effort?: string }, reason: Exclude<RouteTargetStatus, 'ok'>): string {
  if (reason === 'unsupported-effort') return `the model does not support effort "${target.effort}"`;
  if (reason === 'provider-disabled') return 'the provider is disabled or unavailable in this domain';
  if (reason === 'research-unsupported') return 'the provider does not support Research';
  if (reason === 'api-key-missing') return 'an API key is required for this provider';
  return reason === 'unknown-model' ? 'the model is unknown' : 'the model is disabled';
}

export class RouteTargetError extends Error {
  constructor(
    readonly target: RouteTarget,
    readonly role: string,
    readonly reason: Exclude<RouteTargetStatus, 'ok'>,
    explicit: boolean,
    readonly supported?: string[],
  ) {
    const action = explicit ? 'Choose an enabled provider/model override.' : 'Configure an enabled model or fallback in Agent Routing.';
    super(`Cannot route ${role} to ${formatTarget(target)} because ${targetProblem(target, reason)}. ${action}`);
  }

  toResponse() {
    const { provider, model, effort } = this.target;
    if (this.reason === 'unsupported-effort') {
      return { error: 'unsupported-effort', provider, model, effort, supported: this.supported };
    }
    return { error: 'model-disabled', provider, model, effort, role: this.role, message: this.message };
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
  default: { provider: 'gemini-neon', model: 'gemini-4-neon-low' },
  fallback: { provider: 'opencode', model: 'opencode/hy4-flash-free' },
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
    private readonly providers?: Pick<ProviderRegistry,
      'resolveModel' | 'validateRouteTarget' | 'supportedEfforts' | 'defaultEffort' | 'getProvider'>,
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
    excludedProvider?: ProviderId,
  ): RouteTarget | undefined {
    const fallback = this.enabledTarget(rule.fallback, domain, excludedProvider);
    if (explicitOnly || (fallback && fallback.provider !== primary.provider)) return fallback;
    const candidates = [
      rule.byComplexity?.high,
      rule.byComplexity?.medium,
      rule.byComplexity?.low,
      this.config.defaultOrchestratorFallback,
    ];
    for (const candidate of candidates) {
      if (candidate && candidate.provider !== primary.provider) {
        const enabled = this.enabledTarget(candidate, domain, excludedProvider);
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
    const { provider } = target;
    const model = this.providers.resolveModel(provider, target.model);
    return {
      provider,
      model: model.value,
      effort: target.effort === undefined ? model.effort ?? this.providers.defaultEffort(provider, model.value) : target.effort,
    };
  }

  effortWarnings(target: RouteTarget): string[] {
    if (target.effort === undefined || !this.providers ||
        this.providers.supportedEfforts(target.provider, target.model) !== undefined) return [];
    const provider = this.providers.getProvider(target.provider);
    if (provider?.supportsEffort && (target.provider === 'opencode' || target.provider === 'ollama')) {
      return [`Effort levels are unverified for ${target.provider}/${target.model}; launching without "${target.effort}".`];
    }
    return [`Effort levels are unknown for ${target.provider}/${target.model}; using "${target.effort}".`];
  }

  private enabledTarget(target?: RouteTarget, domain?: DomainName, excludedProvider?: ProviderId): RouteTarget | undefined {
    return target && target.provider !== excludedProvider && this.targetStatus(target, domain) === 'ok' ? this.canonicalTarget(target) : undefined;
  }

  private resolveTarget(
    route: ResolvedRoute,
    params: { domain?: DomainName; effort?: string; exhaustedProviders?: Set<ProviderId>; excludedProvider?: ProviderId },
    rule?: RoleRoutingRule,
  ): AgentRoute {
    const effortOverride = this.config.allowAgentOverride ? params.effort : undefined;
    if (effortOverride !== undefined) route = { ...route, effort: effortOverride };
    const excluded = route.provider === params.excludedProvider;
    const status = excluded ? 'disabled' : this.targetStatus(route, params.domain);
    const primary = this.canonicalTarget(route);
    const fallback = rule
      ? this.pickFallbackTarget(rule, primary, params.domain, !excluded && status !== 'ok', params.excludedProvider)
      : this.enabledTarget(route.fallback, params.domain, params.excludedProvider);
    const explicit = route.source === 'override' || effortOverride !== undefined;
    if (status !== 'ok') {
      if ((explicit && !excluded) || !fallback) {
        const supported = status === 'unsupported-effort' ? this.providers?.supportedEfforts(primary.provider, primary.model) : undefined;
        throw new RouteTargetError(primary, route.normalizedRole, status, explicit, supported);
      }
      const fallbackReason = excluded ? `${route.provider} unavailable for this session`
        : status === 'disabled' ? `${route.model} disabled`
        : `${formatTarget(primary)} unavailable because ${targetProblem(primary, status)}`;
      return {
        ...route,
        ...fallback,
        effort: fallback.effort,
        fallback: undefined,
        fromModel: route.model,
        usedFallback: true,
        fallbackReason,
        warnings: [`${fallbackReason}. Using ${formatTarget(fallback)}.`, ...this.effortWarnings(fallback)],
      };
    }
    const resolved: AgentRoute = {
      ...route,
      ...primary,
      fallback: fallback?.provider === primary.provider && fallback.model === primary.model &&
        fallback.effort === primary.effort ? undefined : fallback,
      fromModel: primary.model !== route.model ? route.model : undefined,
      warnings: this.effortWarnings(primary),
    };
    return route.source === 'override' ? resolved : this.applyQuotaFallback(resolved, params.exhaustedProviders);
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
      effort: route.fallback.effort,
      fallback: undefined,
      fromModel: route.fromModel ?? route.model,
      usedFallback: true,
      fallbackReason,
      warnings: [`${fallbackReason}. Using ${formatTarget(route.fallback)}.`, ...this.effortWarnings(route.fallback)],
    };
  }

  resolveRoute(params: {
    role?: string;
    taskType?: string;
    task?: string;
    complexity?: TaskComplexity;
    provider?: ProviderId;
    model?: string;
    effort?: string;
    domain?: DomainName;
    excludedProvider?: ProviderId;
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

    if (this.config.allowAgentOverride && params.provider && params.provider !== params.excludedProvider && VALID_PROVIDERS.has(params.provider)) {
      const model = typeof params.model === 'string' ? params.model.trim() : '';
      if (model) {
        return this.resolveTarget({
          provider: params.provider,
          model,
          normalizedRole: normalizedRole || 'custom',
          matchedRouteType: 'override',
          complexity: params.complexity,
          source: 'override',
        }, params);
      }
    }

    // 1. Explicit granular task route match
    if (normalizedRole && normalizedRole !== 'auto' && normalizedRole !== WIKI_CURATOR_ROLE && this.config.taskRoutes?.[normalizedRole]) {
      const rule = this.config.taskRoutes[normalizedRole];
      const { target } = this.pickTargetForComplexity(rule, params.complexity);
      return this.resolveTarget(
        {
          ...target,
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
          ...target,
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
          ...target,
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
        ...this.config.defaultOrchestrator,
        fallback: this.config.defaultOrchestratorFallback,
        normalizedRole: normalizedRole || 'implementer-medium',
        matchedRouteType: 'fallback',
        complexity: params.complexity || 'medium',
        source: 'fallback',
      },
      params,
    );
  }

  resolveResearchRoute(
    override?: { provider?: string; model?: string; grounding?: ResearchGroundingMode },
    domain?: DomainName,
  ): ResolvedResearchRoute {
    const cfg = this.config.researchDefault;
    const grounding: ResearchGroundingMode = override?.grounding ?? cfg?.grounding ?? 'auto';

    const validateResearch = (target: ResearchRouteTarget): RouteTargetStatus => {
      if (!target.provider) return 'research-unsupported';
      return this.providers?.validateRouteTarget(target, domain, { capability: 'research' }) ?? 'ok';
    };

    const resolveModelValue = (provider: string, model: string): string => {
      if (!this.providers) return model;
      return this.providers.resolveModel(provider, model).value;
    };

    const provider = override?.provider?.trim();
    const primary = provider
      ? { provider, model: (override?.model || this.providers?.getProvider(provider)?.defaultModel || '').trim() }
      : cfg?.provider ? { provider: cfg.provider, model: cfg.model } : undefined;
    const fallback = cfg?.fallback && validateResearch(cfg.fallback) === 'ok'
      ? { provider: cfg.fallback.provider, model: resolveModelValue(cfg.fallback.provider, cfg.fallback.model) }
      : undefined;

    if (primary) {
      const status = validateResearch(primary);
      if (status === 'ok') {
        const model = resolveModelValue(primary.provider, primary.model);
        return {
          provider: primary.provider,
          model,
          grounding,
          fallback: fallback?.provider === primary.provider && fallback.model === model ? undefined : fallback,
          source: provider ? 'override' : 'default',
        };
      }
      if (fallback) {
        return {
          ...fallback,
          grounding,
          usedFallback: true,
          fallbackReason: `${primary.provider}/${primary.model} unavailable (${targetProblem(primary, status)})`,
          source: 'fallback',
        };
      }
      if (provider) {
        throw new Error(
          `Cannot route research to ${provider}/${primary.model || '(none)'} because ${targetProblem(primary, status)}. Choose an enabled Research provider and model.`,
        );
      }
      throw new Error(
        `Research default ${primary.provider}/${primary.model} is unavailable because ${targetProblem(primary, status)}. Configure a Research provider (e.g. Google Gemini API or Ollama) in Providers and Agent Routing.`,
      );
    }

    throw new Error('No Research default provider is configured. Select a Research provider in Agent Routing.');
  }

  /** Names the current model for each `@route-key` in a prompt, so the lead delegates to it. Empty when there is none. */
  mentionedRoutes(text: string, domain?: DomainName, excludedProvider?: ProviderId): string {
    const lines = new Map<string, string>();
    for (const [, , name] of text.matchAll(/(^|[\s(])@([\w-]+)(?![\w/-]|\.\w)/g)) {
      const key = name.toLowerCase();
      if (!(this.config.roles[key] ?? this.config.taskRoutes?.[key]) || this.isHubOnlyRole(key)) continue;
      try {
        const route = this.resolveRoute({ role: key, domain, excludedProvider });
        lines.set(key, `- @${name}: delegate with role "${key}", currently ${formatTarget(route)}.`);
      } catch (err) {
        if (!(err instanceof RouteTargetError)) throw err;
        lines.set(key, `- @${name}: ${err.message}`);
      }
    }
    return lines.size ? ['The user named these Agent Routing routes. Hand the matching work to them:', ...lines.values()].join('\n') : '';
  }

  renderDelegationPolicy(sessionId: string, hubUrl: string, domain?: DomainName, excludedProvider?: ProviderId): string {
    const formatRule = ([k, r]: [string, RoleRoutingRule]) => {
      const tiers = r.byComplexity && (r.byComplexity.low || r.byComplexity.medium || r.byComplexity.high);
      const targets: [string, RouteTarget | undefined][] = tiers
        ? [
            ['low ', this.pickTargetForComplexity(r, 'low').target],
            ['medium ', this.pickTargetForComplexity(r, 'medium').target],
            ['high ', this.pickTargetForComplexity(r, 'high').target],
          ]
        : [['', r.default]];
      targets.push(['fallback ', r.fallback]);
      const enabled = targets.flatMap(([label, target]) => {
        const model = this.enabledTarget(target, domain, excludedProvider);
        return model ? [`${label}${formatTarget(model)}`] : [];
      });
      return enabled.length ? [`- ${k}: ${enabled.join('; ')}`] : [];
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
      'Optionally include `"activePaths":["path/to/file.ts"]` in the request body for role-scoped gotchas matching the target files.',
      'Then monitor or steer workers with `hc wait <herdr_id>`, `hc read <herdr_id>`, and `hc send <herdr_id> "<msg>"`.',
      'Check `resolved.warnings` for fallback details. A 422 `model-disabled` response identifies the route that needs an enabled model.',
      ...(this.config.allowAgentOverride
        // The model list is not sent: it would be in every lead's boot context, and the routes already name their models.
        ? ['Optional `provider` + `model`, or `effort` (e.g. `high`), in the delegate body override the route. A 422 `unsupported-effort` response lists the supported levels.',
          `Only when overriding, look up models and their usage notes: \`curl -sS '${hubUrl}/api/models?enabled=true${domain ? `&domain=${domain}` : ''}&provider=<id>'\`.`]
        : []),
      '',
      '## Routes (role key: target; fallback)',
      ...workflowLines,
      ...taskLines,
    ].join('\n');
  }
}
