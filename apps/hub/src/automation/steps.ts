import { usesVault } from '../sessionContext.js';
import type { HubDatabase } from '../db.js';
import type { createDiscord } from '../discord.js';
import { redactSecrets } from '../guard.js';
import { withPickedSkill } from '../herdr.js';
import type { ResearchService } from '../research.js';
import { ResearchConflictError } from '../research.js';
import { RouteTargetError, type AgentRouter } from '../routing.js';
import type { SkillsService } from '../skills/service.js';
import type {
  DomainName,
  McpServerConfig,
  PermissionMode,
  ProviderId,
  SessionRecord,
  TaskComplexity,
} from '../types.js';
import { estimateTokens } from '../usageLimits.js';
import type { VaultService } from '../vault/service.js';
import { validateCron } from './cron.js';
import { runHeadlessCli, wrapUntrustedData } from './headlessRunner.js';
import { resolveTokenLimit, type RunTokenLedger } from './limiter.js';
import { renderTemplate, type TemplateContext } from './template.js';
import type {
  AutomationConfig,
  AutomationLimiter,
  AutomationStep,
  AutomationStepOutputs,
  AutomationTrigger,
  DryRunResult,
} from './types.js';

const STEP_ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const VALID_DOMAINS = new Set<DomainName>(['PERSONAL', 'WORK', 'EXTRAS']);
const VALID_EVENTS = new Set(['research:topic:refreshed', 'vault:proposal:approved', 'session:archived']);

export interface SessionControlFacade {
  getProject(projectId: string): { id: string; domain: DomainName; name?: string } | null;
  getSession(sessionId: string): SessionRecord | null;
  listSessionsForProject(projectId: string): SessionRecord[];
  listIdleSessions(idleMinutes: number): SessionRecord[];
  createSession(projectId: string, opts?: { title?: string; permissionMode?: PermissionMode }): Promise<SessionRecord>;
  unarchiveSession(sessionId: string): Promise<SessionRecord>;
  archiveSession(sessionId: string): Promise<void>;
  ensureSessionLeadTerminal(sessionId: string, opts?: { permissionMode?: PermissionMode }): Promise<string>;
  cleanupSessionProcesses(sessionId: string): Promise<void>;
  interruptSession(sessionId: string): Promise<void>;
  checkWorktree(sessionId: string): string | null;
  spawnWorker(
    sessionId: string,
    opts: {
      role?: string;
      taskType?: string;
      complexity?: TaskComplexity;
      provider?: string;
      model?: string;
      effort?: string;
      prompt: string;
      skillSlug?: string;
      domain: DomainName;
    },
  ): Promise<{ herdrId: string; provider: string; model: string; effort?: string; usedFallback: boolean }>;
  sendToAgent(
    sessionId: string,
    herdrId: string,
    opts: { message: string; skillSlug?: string; domain: DomainName },
  ): Promise<void>;
  waitForLeadReady(sessionId: string, herdrId: string, timeoutSec: number, signal?: AbortSignal): Promise<void>;
  waitForWorkerDone(
    sessionId: string,
    herdrId: string,
    opts: {
      timeoutSec: number;
      signal?: AbortSignal;
      onTokenDelta?: (tokensIn: number, tokensOut: number, source: 'exact' | 'estimated') => void;
      checkLimit?: () => boolean;
    },
  ): Promise<{
    status: 'done' | 'error' | 'blocked' | 'limit_reached' | 'timeout';
    summary: string;
    text: string;
    tokensIn: number;
    tokensOut: number;
    tokenSource: 'exact' | 'estimated';
  }>;
}

export interface StepExecutionDeps {
  db: HubDatabase;
  config: AutomationConfig;
  researchService: ResearchService;
  vaultService: VaultService;
  skillsService: SkillsService;
  getRouter: () => AgentRouter;
  getMcpServers: () => McpServerConfig[];
  sessions: SessionControlFacade;
  discord: ReturnType<typeof createDiscord>;
  isAgentsBlocked: () => boolean;
  getExhaustedProviders?: () => Set<string>;
}

export interface ValidationIssue {
  stepId?: string;
  field?: string;
  message: string;
  code: 'validation' | 'domain_isolation';
}

export interface ValidationResult {
  valid: boolean;
  statusCode: 400 | 403;
  errors: ValidationIssue[];
}

export interface AutomationDefinitionInput {
  name?: string;
  description?: string;
  domain?: DomainName;
  projectId?: string | null;
  enabled?: boolean;
  trigger?: AutomationTrigger;
  steps?: AutomationStep[];
  limiter?: AutomationLimiter | null;
  concurrencyPolicy?: 'skip' | 'queue' | 'cancel_previous';
  onLockPolicy?: 'skip' | 'defer' | 'run_non_agent';
  notifyPolicy?: 'never' | 'on_error' | 'on_change' | 'always';
}

export interface StepExecutionContext {
  automationId: string;
  automationName: string;
  domain: DomainName;
  projectId: string | null;
  runId: string;
  timezone: string;
  now: Date;
  stepsOutput: Record<string, unknown>;
  runMeta: Record<string, unknown>;
  ledger: RunTokenLedger;
  signal: AbortSignal;
  onLog?: (line: string) => void;
}

export interface StepExecutionResult<T = Record<string, unknown>> {
  output: T;
  inputPreview: Record<string, unknown>;
  logs: string[];
  provider?: string;
  model?: string;
  tokensIn: number;
  tokensOut: number;
  tokenSource: 'exact' | 'estimated';
  hasChanges: boolean;
  limitReached?: boolean;
}

export function isTokenConsumingStep(step: AutomationStep): boolean {
  switch (step.type) {
    case 'research.refresh':
    case 'research.ask':
    case 'skill.invoke':
    case 'agent.run':
      return true;
    case 'session.resume':
      return Boolean(step.initialPromptTemplate?.trim() || step.skillSlug?.trim());
    case 'vault.write_note':
    case 'session.stop':
    case 'notify.discord':
      return false;
  }
}

export function requiresAgentAccess(step: AutomationStep): boolean {
  switch (step.type) {
    case 'session.resume':
      return true;
    case 'agent.run':
      return step.execution === 'session_worker' || step.execution === 'headless_cli';
    case 'skill.invoke':
      return step.target === 'session_lead' || step.target === 'session_worker';
    case 'research.refresh':
    case 'research.ask':
    case 'vault.write_note':
    case 'session.stop':
    case 'notify.discord':
      return false;
  }
}

function sessionDomain(sessions: SessionControlFacade, session: SessionRecord): DomainName {
  return session.project_domain ?? sessions.getProject(session.project_id)?.domain ?? 'PERSONAL';
}

function staticSessionScope(sessions: SessionControlFacade, sessionId?: string) {
  const session = sessionId && !isTemplateString(sessionId) ? sessions.getSession(sessionId) : null;
  return {
    domain: session ? sessionDomain(sessions, session) : 'PERSONAL' as DomainName,
    vaultEnabled: !session || usesVault(session),
  };
}

function isTemplateString(value?: string): boolean {
  return Boolean(value && value.includes('{{'));
}

function isProviderAllowedInWork(provider: string | undefined, router: AgentRouter): boolean {
  if (!provider) return true;
  const cfg = router.getConfig();
  const providers = (cfg as unknown as { providers?: Record<string, { allowInWorkDomain?: boolean }> }).providers;
  if (providers && providers[provider]?.allowInWorkDomain === false) return false;
  // Provider settings live behind the router: ask it to route WORK content to this provider.
  try {
    router.resolveRoute({ provider: provider as ProviderId, model: 'default', domain: 'WORK' });
  } catch (err) {
    if (err instanceof RouteTargetError && err.reason === 'provider-disabled' && err.target.provider === provider) return false;
  }
  return true;
}

export function redactObject<T>(val: T): T {
  if (typeof val === 'string') return redactSecrets(val) as unknown as T;
  if (Array.isArray(val)) return val.map((item) => redactObject(item)) as unknown as T;
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = redactObject(v);
    }
    return out as T;
  }
  return val;
}

export function validateAutomationDefinition(
  input: AutomationDefinitionInput,
  deps: Pick<StepExecutionDeps, 'config' | 'skillsService' | 'getRouter' | 'getMcpServers' | 'sessions'>,
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const router = deps.getRouter();

  if (!input.name || typeof input.name !== 'string' || !input.name.trim()) {
    errors.push({ field: 'name', message: 'Automation name is required.', code: 'validation' });
  }

  if (input.description !== undefined && typeof input.description !== 'string') {
    errors.push({ field: 'description', message: 'Automation description must be a string.', code: 'validation' });
  }

  const domain = input.domain ?? 'PERSONAL';
  if (!VALID_DOMAINS.has(domain)) {
    errors.push({ field: 'domain', message: `Invalid domain "${String(domain)}".`, code: 'validation' });
  }

  if (input.projectId) {
    const project = deps.sessions.getProject(input.projectId);
    if (!project) {
      errors.push({ field: 'projectId', message: `Project "${input.projectId}" not found.`, code: 'validation' });
    }
  }

  // Trigger validation
  const trigger = input.trigger;
  if (!trigger || typeof trigger !== 'object' || !('kind' in trigger)) {
    errors.push({ field: 'trigger', message: 'Trigger configuration is required.', code: 'validation' });
  } else if (trigger.kind === 'cron') {
    const tz = trigger.timezone || deps.config.timezone || 'local';
    const check = validateCron(trigger.expression ?? '', tz);
    if (!check.valid) {
      errors.push({ field: 'trigger.expression', message: check.error, code: 'validation' });
    }
  } else if (trigger.kind === 'interval') {
    if (
      typeof trigger.everyMinutes !== 'number' ||
      !Number.isSafeInteger(trigger.everyMinutes) ||
      trigger.everyMinutes < 5 ||
      trigger.everyMinutes > 10080
    ) {
      errors.push({
        field: 'trigger.everyMinutes',
        message: 'Interval everyMinutes must be an integer between 5 and 10080.',
        code: 'validation',
      });
    }
  } else if (trigger.kind === 'event') {
    if (!VALID_EVENTS.has(trigger.event)) {
      errors.push({ field: 'trigger.event', message: `Unsupported trigger event "${String(trigger.event)}".`, code: 'validation' });
    }
  } else if (trigger.kind !== 'manual') {
    errors.push({ field: 'trigger.kind', message: 'Invalid trigger kind.', code: 'validation' });
  }

  // Limiter validation
  if (input.limiter && input.limiter.enabled) {
    try {
      resolveTokenLimit(input.limiter, deps.config);
    } catch (err) {
      errors.push({
        field: 'limiter',
        message: err instanceof Error ? err.message : String(err),
        code: 'validation',
      });
    }
  }

  // Steps validation
  const steps = Array.isArray(input.steps) ? input.steps : [];
  const seenIds = new Set<string>();
  const mcpServers = deps.getMcpServers();

  for (const step of steps) {
    if (!step || typeof step !== 'object') {
      errors.push({ field: 'steps', message: 'Invalid step object.', code: 'validation' });
      continue;
    }
    if (typeof step.id !== 'string' || !STEP_ID_RE.test(step.id)) {
      errors.push({
        stepId: typeof step.id === 'string' ? step.id : undefined,
        field: 'id',
        message: `Step id "${String(step.id ?? '')}" must match ^[a-z][a-z0-9_-]{0,39}$.`,
        code: 'validation',
      });
    } else if (seenIds.has(step.id)) {
      errors.push({ stepId: step.id, field: 'id', message: `Duplicate step id "${step.id}".`, code: 'validation' });
    } else {
      seenIds.add(step.id);
    }

    if (typeof step.name !== 'string' || !step.name.trim()) {
      errors.push({ stepId: typeof step.id === 'string' ? step.id : undefined, field: 'name', message: 'Step name is required.', code: 'validation' });
    }

    switch (step.type) {
      case 'research.refresh': {
        if (step.concurrency !== undefined && (!Number.isSafeInteger(step.concurrency) || step.concurrency < 1 || step.concurrency > 3)) {
          errors.push({ stepId: step.id, field: 'concurrency', message: 'Concurrency must be between 1 and 3.', code: 'validation' });
        }
        if (!step.allTracked && !(step.topicIds?.length) && !(step.matchTags?.length)) {
          errors.push({
            stepId: step.id,
            message: 'Specify topicIds, matchTags, or allTracked: true.',
            code: 'validation',
          });
        }
        break;
      }
      case 'research.ask': {
        if (!step.promptTemplate?.trim()) {
          errors.push({ stepId: step.id, field: 'promptTemplate', message: 'promptTemplate is required.', code: 'validation' });
        }
        if (step.mode === 'resume' && !step.topicId?.trim()) {
          errors.push({ stepId: step.id, field: 'topicId', message: 'topicId is required when mode is "resume".', code: 'validation' });
        }
        break;
      }
      case 'skill.invoke': {
        if (!step.skillSlug?.trim()) {
          errors.push({ stepId: step.id, field: 'skillSlug', message: 'skillSlug is required.', code: 'validation' });
        } else {
          const scope = step.target === 'headless'
            ? { domain, vaultEnabled: true }
            : staticSessionScope(deps.sessions, step.sessionId);
          const { domain: skillDomain, vaultEnabled } = scope;
          const picked = withPickedSkill('', step.skillSlug, skillDomain, deps.skillsService.listSkills(skillDomain),
            mcpServers, undefined, step.target === 'headless', vaultEnabled);
          if (picked === null) {
            errors.push({
              stepId: step.id,
              field: 'skillSlug',
              message: `Skill "${step.skillSlug}" is unavailable, unverified, or requires an MCP blocked in domain "${skillDomain}".`,
              code: 'domain_isolation',
            });
          }
        }
        if (step.roleOverride && router.isHubOnlyRole(step.roleOverride)) {
          errors.push({
            stepId: step.id,
            field: 'roleOverride',
            message: `Role "${step.roleOverride}" is hub-only and cannot be invoked by automations.`,
            code: 'validation',
          });
        }
        break;
      }
      case 'agent.run': {
        if (step.role && router.isHubOnlyRole(step.role)) {
          errors.push({
            stepId: step.id,
            field: 'role',
            message: `Role "${step.role}" is hub-only and cannot be invoked by automations.`,
            code: 'validation',
          });
        }
        if (!step.promptTemplate?.trim()) {
          errors.push({ stepId: step.id, field: 'promptTemplate', message: 'promptTemplate is required.', code: 'validation' });
        }
        if (step.execution === 'session_worker') {
          if (!step.sessionId?.trim()) {
            errors.push({ stepId: step.id, field: 'sessionId', message: 'sessionId is required for session_worker execution.', code: 'validation' });
          } else if (staticSessionScope(deps.sessions, step.sessionId).domain === 'WORK' && !isProviderAllowedInWork(step.provider, router)) {
            errors.push({ stepId: step.id, field: 'provider', message: `Provider "${step.provider}" is not allowed in WORK domain.`, code: 'domain_isolation' });
          }
        } else if (domain === 'WORK' && !isProviderAllowedInWork(step.provider, router)) {
          errors.push({ stepId: step.id, field: 'provider', message: `Provider "${step.provider}" is not allowed in WORK domain.`, code: 'domain_isolation' });
        }
        break;
      }
      case 'vault.write_note': {
        const folder = (step.folder || 'Notes').trim().replace(/^\/+/, '');
        if (folder === 'Wiki/Projects' || folder.startsWith('Wiki/Projects/')) {
          errors.push({
            stepId: step.id,
            field: 'folder',
            message: 'Automations cannot write to protected Wiki/Projects/* paths.',
            code: 'domain_isolation',
          });
        }
        if (!step.bodyTemplate?.trim()) {
          errors.push({ stepId: step.id, field: 'bodyTemplate', message: 'bodyTemplate is required.', code: 'validation' });
        }
        if (step.domain !== undefined && !VALID_DOMAINS.has(step.domain)) {
          errors.push({ stepId: step.id, field: 'domain', message: 'Invalid Vault domain.', code: 'validation' });
        }
        break;
      }
      case 'session.resume': {
        if (step.targetMode === 'by_id' && !step.sessionId?.trim()) {
          errors.push({ stepId: step.id, field: 'sessionId', message: 'sessionId is required when targetMode is "by_id".', code: 'validation' });
        }
        const effectiveProjectId = step.projectId || input.projectId;
        if ((step.targetMode === 'latest_for_project' || step.targetMode === 'create_new') && !effectiveProjectId) {
          errors.push({ stepId: step.id, field: 'projectId', message: 'projectId is required for this targetMode.', code: 'validation' });
        }
        if (step.skillSlug) {
          const scope = step.targetMode === 'by_id' ? staticSessionScope(deps.sessions, step.sessionId) : undefined;
          const domain = scope?.domain || (effectiveProjectId && deps.sessions.getProject(effectiveProjectId)?.domain) || 'PERSONAL';
          const picked = withPickedSkill('', step.skillSlug, domain, deps.skillsService.listSkills(domain),
            mcpServers, undefined, false, scope?.vaultEnabled);
          if (picked === null) {
            errors.push({
              stepId: step.id,
              field: 'skillSlug',
              message: `Skill "${step.skillSlug}" is unavailable or blocked in domain "${domain}".`,
              code: 'domain_isolation',
            });
          }
        }
        break;
      }
      case 'session.stop': {
        if (step.targetMode === 'by_id' && !step.sessionId?.trim()) {
          errors.push({ stepId: step.id, field: 'sessionId', message: 'sessionId is required when targetMode is "by_id".', code: 'validation' });
        }
        break;
      }
      case 'notify.discord': {
        if (!step.titleTemplate?.trim() || !step.bodyTemplate?.trim()) {
          errors.push({ stepId: step.id, message: 'titleTemplate and bodyTemplate are required.', code: 'validation' });
        }
        break;
      }
      default:
        errors.push({ stepId: (step as AutomationStep).id, message: `Unknown step type.`, code: 'validation' });
    }
  }

  const hasDomainError = errors.some((e) => e.code === 'domain_isolation');
  return {
    valid: errors.length === 0,
    statusCode: hasDomainError ? 403 : 400,
    errors,
  };
}

function buildTemplateContext(ctx: StepExecutionContext): TemplateContext {
  return {
    now: ctx.now,
    timezone: ctx.timezone,
    automation: {
      id: ctx.automationId,
      name: ctx.automationName,
      domain: ctx.domain,
      projectId: ctx.projectId,
    },
    run: {
      id: ctx.runId,
      tokensUsed: ctx.ledger.tokensUsed,
      tokenLimit: ctx.ledger.limit?.maxTokens ?? 0,
      limitReached: ctx.ledger.isExceeded(),
      ...ctx.runMeta,
    },
    steps: ctx.stepsOutput,
  };
}

function render(source: string, ctx: StepExecutionContext, logs: string[]): string {
  const { text, warnings } = renderTemplate(source, buildTemplateContext(ctx));
  for (const w of warnings) logs.push(`[template] ${w}`);
  return text;
}

function resolveRefreshTopics(step: Extract<AutomationStep, { type: 'research.refresh' }>, db: HubDatabase) {
  const allTopics = db.listResearchTopics();
  if (step.topicIds?.length) {
    const wanted = new Set(step.topicIds);
    return allTopics.filter((t) => wanted.has(t.id));
  }
  if (step.matchTags?.length) {
    const wantedTags = new Set(step.matchTags.map((t) => t.toLowerCase()));
    return allTopics.filter(
      (t) => Array.isArray(t.tags) && t.tags.some((tag) => typeof tag === 'string' && wantedTags.has(tag.toLowerCase())),
    );
  }
  if (step.allTracked) {
    return allTopics.filter((t) => t.tracking_enabled === 1);
  }
  return [];
}

export async function executeStep(
  step: AutomationStep,
  ctx: StepExecutionContext,
  deps: StepExecutionDeps,
): Promise<StepExecutionResult> {
  const logs: string[] = [];
  const log = (msg: string) => {
    const clean = redactSecrets(msg);
    logs.push(clean);
    ctx.onLog?.(clean);
  };

  switch (step.type) {
    case 'research.refresh': {
      const topics = resolveRefreshTopics(step, deps.db);
      const concurrency = Math.max(1, Math.min(3, step.concurrency ?? 2));
      const queryOverride = step.queryOverride ? render(step.queryOverride, ctx, logs) : undefined;
      const results: AutomationStepOutputs['research.refresh']['topics'] = [];
      let tokensIn = 0;
      let tokensOut = 0;
      let limitReached = false;
      let idx = 0;

      const worker = async () => {
        while (idx < topics.length) {
          if (ctx.signal.aborted || ctx.ledger.isExceeded()) {
            limitReached = ctx.ledger.isExceeded();
            return;
          }
          const topic = topics[idx++];
          try {
            log(`Refreshing topic "${topic.title}" (${topic.id})...`);
            const res = await deps.researchService.refreshTopic(topic.id, {
              trigger: 'automation',
              queryOverride,
              provider: step.provider,
              model: step.model,
              originAutomationId: ctx.automationId,
              originAutomationRunId: ctx.runId,
            });
            const tin = res.run.tokens_in ?? 0;
            const tout = res.run.tokens_out ?? 0;
            tokensIn += tin;
            tokensOut += tout;
            ctx.ledger.recordUsage(tin, tout, 'exact');

            const hasNewInfo = res.run.has_new_info === 1;
            const parsedNewSources = (() => {
              try {
                const arr = JSON.parse(res.run.new_sources_json || '[]');
                return Array.isArray(arr) ? arr.length : 0;
              } catch {
                return 0;
              }
            })();
            results.push({
              topicId: res.topic.id,
              title: res.topic.title,
              runId: res.run.id,
              hasNewInfo,
              deltaSummary: res.run.delta_summary ?? '',
              briefMarkdown: res.topic.brief_markdown ?? '',
              newSourcesCount: parsedNewSources,
            });
            log(`Refreshed "${res.topic.title}": ${hasNewInfo ? 'new info' : 'no change'} (${tin + tout} tokens)`);
            if (ctx.ledger.isExceeded()) {
              limitReached = true;
              return;
            }
          } catch (err) {
            if (err instanceof ResearchConflictError) {
              log(`Skipped "${topic.title}" (${topic.id}): refresh already in progress (409).`);
              continue;
            }
            if (ctx.signal.aborted) return;
            throw err;
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, topics.length)) }, () => worker()));

      const combinedDeltaMarkdown = results
        .filter((r) => r.hasNewInfo && r.deltaSummary.trim())
        .map((r) => `## ${r.title}\n\n${r.deltaSummary}`)
        .join('\n\n');
      const combinedBriefMarkdown = results
        .filter((r) => r.briefMarkdown.trim())
        .map((r) => `## ${r.title}\n\n${r.briefMarkdown}`)
        .join('\n\n');
      const hasChanges = results.some((r) => r.hasNewInfo);

      return {
        output: {
          topics: results,
          combinedDeltaMarkdown,
          combinedBriefMarkdown,
          hasChanges,
        } satisfies AutomationStepOutputs['research.refresh'],
        inputPreview: { topicCount: topics.length, concurrency, queryOverride },
        logs,
        provider: step.provider,
        model: step.model,
        tokensIn,
        tokensOut,
        tokenSource: 'exact',
        hasChanges,
        limitReached,
      };
    }

    case 'research.ask': {
      const prompt = render(step.promptTemplate, ctx, logs);
      const turnId = `${ctx.runId}:${step.id}`;
      let streamed = '';

      if (step.mode === 'resume') {
        const topicId = render(step.topicId ?? '', ctx, logs).trim();
        if (!topicId) throw new Error('topicId is required for research.ask resume mode.');
        log(`Asking topic ${topicId}...`);
        const res = await deps.researchService.askTopicOnce(
          topicId,
          { prompt, provider: step.provider, model: step.model, grounding: step.grounding },
          ctx.signal,
          (chunk) => {
            streamed += chunk;
            ctx.ledger.updateEstimate(turnId, prompt, streamed);
          },
        );
        ctx.ledger.recordUsage(res.tokensIn, res.tokensOut, 'exact', turnId);
        return {
          output: {
            topicId: res.topicId,
            title: res.title,
            text: res.text,
            citations: res.citations,
            provider: res.provider,
            model: res.model,
            hasChanges: true,
          } satisfies AutomationStepOutputs['research.ask'],
          inputPreview: { mode: 'resume', topicId, promptLength: prompt.length },
          logs,
          provider: res.provider,
          model: res.model,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          tokenSource: 'exact',
          hasChanges: true,
          limitReached: ctx.ledger.isExceeded(),
        };
      }

      // mode === 'create'
      const title = step.titleTemplate ? render(step.titleTemplate, ctx, logs).trim() : undefined;
      log(`Creating research topic "${title || 'Untitled'}"...`);
      const promoted = deps.researchService.promoteToTopic({
        title,
        queryPrompt: prompt,
        tags: step.tags,
        trackingEnabled: step.trackingEnabled,
        provider: step.provider,
        model: step.model,
      });
      const res = await deps.researchService.askTopicOnce(
        promoted.topic.id,
        { prompt, provider: step.provider, model: step.model, grounding: step.grounding },
        ctx.signal,
        (chunk) => {
          streamed += chunk;
          ctx.ledger.updateEstimate(turnId, prompt, streamed);
        },
      );
      ctx.ledger.recordUsage(res.tokensIn, res.tokensOut, 'exact', turnId);
      return {
        output: {
          topicId: res.topicId,
          title: res.title,
          text: res.text,
          citations: res.citations,
          provider: res.provider,
          model: res.model,
          hasChanges: true,
        } satisfies AutomationStepOutputs['research.ask'],
        inputPreview: { mode: 'create', title: res.title, topicId: res.topicId },
        logs,
        provider: res.provider,
        model: res.model,
        tokensIn: res.tokensIn,
        tokensOut: res.tokensOut,
        tokenSource: 'exact',
        hasChanges: true,
        limitReached: ctx.ledger.isExceeded(),
      };
    }

    case 'skill.invoke': {
      const sessionId = step.target === 'headless' ? '' : render(step.sessionId ?? '', ctx, logs).trim();
      let domain: DomainName = ctx.domain;
      let vaultEnabled = true;
      if (step.target !== 'headless') {
        if (!sessionId) throw new Error(`sessionId is required for skill.invoke target "${step.target}".`);
        const sess = deps.sessions.getSession(sessionId);
        if (!sess) throw new Error(`Session "${sessionId}" not found.`);
        domain = sessionDomain(deps.sessions, sess);
        vaultEnabled = usesVault(sess);
      }
      const skills = deps.skillsService.listSkills(domain);
      const mcpServers = deps.getMcpServers();
      const basePrompt = step.promptTemplate ? render(step.promptTemplate, ctx, logs) : '';
      const composed = withPickedSkill(basePrompt, step.skillSlug, domain, skills, mcpServers, (_slug, ids) => {
        // Headless automations have no session selection and cannot prompt.
        const session = sessionId ? deps.sessions.getSession(sessionId) : null;
        const selected: unknown = JSON.parse(session?.mcp_connections_json ?? '[]');
        if (!session || session.status !== 'active' || !Array.isArray(selected) ||
            ids.some(id => !selected.includes(id))) {
          throw new Error('Automation skill requires an MCP connection outside the active session selection.');
        }
      }, step.target === 'headless', vaultEnabled);
      if (composed === null) {
        throw new Error(`Skill "${step.skillSlug}" is unavailable, unverified, or blocked in domain "${domain}".`);
      }
      const rawSlug = step.skillSlug.trim();
      const normalizedSlug = rawSlug.startsWith('/') ? rawSlug : '/' + rawSlug;
      const skill = skills.find((s) => s.slug === rawSlug || s.slug === normalizedSlug)!;
      const router = deps.getRouter();
      const role = step.roleOverride || skill.role || undefined;
      if (role && router.isHubOnlyRole(role)) {
        throw new Error(`Role "${role}" is hub-only and cannot be invoked.`);
      }

      let ok = false;
      try {
        if (step.target === 'headless') {
          const turnId = `${ctx.runId}:${step.id}`;
          let streamed = '';
          const res = await deps.researchService.completeOnce(composed, undefined, {
            domain,
            signal: ctx.signal,
            onDelta: (chunk) => {
              streamed += chunk;
              ctx.ledger.updateEstimate(turnId, composed, streamed);
            },
          });
          ctx.ledger.recordUsage(res.tokensIn, res.tokensOut, 'exact', turnId);
          ok = true;
          return {
            output: {
              text: res.text,
              summary: res.text.slice(0, 400),
              provider: res.provider,
              model: res.model,
              hasChanges: true,
            } satisfies AutomationStepOutputs['skill.invoke'],
            inputPreview: { skillSlug: step.skillSlug, target: 'headless' },
            logs,
            provider: res.provider,
            model: res.model,
            tokensIn: res.tokensIn,
            tokensOut: res.tokensOut,
            tokenSource: 'exact',
            hasChanges: true,
            limitReached: ctx.ledger.isExceeded(),
          };
        }

        if (step.target === 'session_lead') {
          const leadHerdrId = await deps.sessions.ensureSessionLeadTerminal(sessionId);
          if (deps.isAgentsBlocked()) throw new Error('Hub screen is locked (agentsBlocked=true).');
          await deps.sessions.sendToAgent(sessionId, leadHerdrId, {
            message: basePrompt || `Run skill ${step.skillSlug}`,
            skillSlug: step.skillSlug,
            domain,
          });
          ok = true;
          return {
            output: {
              text: `Dispatched skill "${step.skillSlug}" to session lead ${leadHerdrId}.`,
              summary: `Dispatched skill "${step.skillSlug}" to session lead.`,
              sessionId,
              herdrId: leadHerdrId,
              provider: 'session',
              model: 'lead',
              hasChanges: true,
            } satisfies AutomationStepOutputs['skill.invoke'],
            inputPreview: { skillSlug: step.skillSlug, target: 'session_lead', sessionId },
            logs,
            tokensIn: 0,
            tokensOut: 0,
            tokenSource: 'exact',
            hasChanges: true,
          };
        }

        // session_worker
        if (deps.isAgentsBlocked()) throw new Error('Hub screen is locked (agentsBlocked=true).');
        const spawned = await deps.sessions.spawnWorker(sessionId, {
          role,
          complexity: step.complexity,
          prompt: basePrompt || `Run skill ${step.skillSlug}`,
          skillSlug: step.skillSlug,
          domain,
        });
        let tokensIn = 0;
        let tokensOut = 0;
        let tokenSource: 'exact' | 'estimated' = 'exact';
        let text = `Spawned worker ${spawned.herdrId} for skill "${step.skillSlug}".`;
        let summary = text;
        let limitReached = false;

        if (step.waitForDone) {
          const waited = await deps.sessions.waitForWorkerDone(sessionId, spawned.herdrId, {
            timeoutSec: step.timeoutSec ?? deps.config.defaultStepTimeoutSec,
            signal: ctx.signal,
            onTokenDelta: (tin, tout, src) => ctx.ledger.recordUsage(tin, tout, src),
            checkLimit: () => ctx.ledger.isExceeded(),
          });
          tokensIn = waited.tokensIn;
          tokensOut = waited.tokensOut;
          tokenSource = waited.tokenSource;
          text = waited.text || summary;
          summary = waited.summary || summary;
          if (waited.status === 'limit_reached') limitReached = true;
          else if (waited.status === 'error' || waited.status === 'blocked' || waited.status === 'timeout') {
            throw new Error(`Worker ${spawned.herdrId} ended with status "${waited.status}": ${waited.summary}`);
          }
        }
        ok = true;
        return {
          output: {
            text,
            summary,
            sessionId,
            herdrId: spawned.herdrId,
            provider: spawned.provider,
            model: spawned.model,
            hasChanges: true,
          } satisfies AutomationStepOutputs['skill.invoke'],
          inputPreview: { skillSlug: step.skillSlug, target: 'session_worker', sessionId },
          logs,
          provider: spawned.provider,
          model: spawned.model,
          tokensIn,
          tokensOut,
          tokenSource,
          hasChanges: true,
          limitReached,
        };
      } finally {
        deps.skillsService.recordRun(step.skillSlug, ok);
      }
    }

    case 'agent.run': {
      const router = deps.getRouter();
      if (step.role && router.isHubOnlyRole(step.role)) {
        throw new Error(`Role "${step.role}" is hub-only and cannot be invoked by automations.`);
      }
      const renderedPrompt = render(step.promptTemplate, ctx, logs);
      const wrappedPrompt = wrapUntrustedData(renderedPrompt);

      if (step.execution === 'headless_http') {
        const turnId = `${ctx.runId}:${step.id}`;
        let streamed = '';
        const res = await deps.researchService.completeOnce(wrappedPrompt, undefined, {
          systemPrompt: step.systemPrompt,
          provider: step.provider,
          model: step.model,
          domain: ctx.domain,
          signal: ctx.signal,
          onDelta: (chunk) => {
            streamed += chunk;
            ctx.ledger.updateEstimate(turnId, wrappedPrompt, streamed);
          },
        });
        ctx.ledger.recordUsage(res.tokensIn, res.tokensOut, 'exact', turnId);
        return {
          output: {
            text: res.text,
            summary: res.text.slice(0, 400),
            provider: res.provider,
            model: res.model,
            usedFallback: false,
            hasChanges: Boolean(res.text.trim()),
          } satisfies AutomationStepOutputs['agent.run'],
          inputPreview: { execution: 'headless_http', role: step.role, provider: res.provider, model: res.model },
          logs,
          provider: res.provider,
          model: res.model,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          tokenSource: 'exact',
          hasChanges: Boolean(res.text.trim()),
          limitReached: ctx.ledger.isExceeded(),
        };
      }

      if (step.execution === 'headless_cli') {
        if (deps.isAgentsBlocked()) throw new Error('Hub screen is locked (agentsBlocked=true).');
        const resolved = router.resolveRoute({
          role: step.role,
          taskType: step.taskType,
          complexity: step.complexity,
          provider: step.provider as ProviderId | undefined,
          model: step.model,
          effort: step.effort,
          domain: ctx.domain,
          exhaustedProviders: deps.getExhaustedProviders?.() as Set<ProviderId> | undefined,
        });
        const timeoutMs = (step.timeoutSec ?? deps.config.defaultStepTimeoutSec) * 1000;
        const res = await runHeadlessCli(
          { provider: resolved.provider, model: resolved.model, effort: resolved.effort },
          wrappedPrompt,
          { systemPrompt: step.systemPrompt, signal: ctx.signal, timeoutMs },
        );
        const tokenSource: 'exact' | 'estimated' = res.estimatedTokens > 0 ? 'estimated' : 'exact';
        ctx.ledger.recordUsage(res.tokensIn, res.tokensOut, tokenSource);
        return {
          output: {
            text: res.text,
            summary: res.text.slice(0, 400),
            provider: res.provider,
            model: res.model,
            effort: resolved.effort,
            usedFallback: Boolean(resolved.usedFallback),
            hasChanges: Boolean(res.text.trim()),
          } satisfies AutomationStepOutputs['agent.run'],
          inputPreview: { execution: 'headless_cli', role: step.role, provider: res.provider, model: res.model },
          logs,
          provider: res.provider,
          model: res.model,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          tokenSource,
          hasChanges: Boolean(res.text.trim()),
          limitReached: ctx.ledger.isExceeded(),
        };
      }

      // session_worker
      const sessionId = render(step.sessionId ?? '', ctx, logs).trim();
      if (!sessionId) throw new Error('sessionId is required for agent.run session_worker execution.');
      const sess = deps.sessions.getSession(sessionId);
      if (!sess) throw new Error(`Session "${sessionId}" not found.`);
      const domain = sessionDomain(deps.sessions, sess);
      if (domain === 'WORK' && !isProviderAllowedInWork(step.provider, router)) {
        throw new Error(`Provider "${step.provider}" is not allowed in WORK domain.`);
      }
      const worktreeErr = deps.sessions.checkWorktree(sessionId);
      if (worktreeErr) throw new Error(worktreeErr);
      if (deps.isAgentsBlocked()) throw new Error('Hub screen is locked (agentsBlocked=true).');

      const spawned = await deps.sessions.spawnWorker(sessionId, {
        role: step.role,
        taskType: step.taskType,
        complexity: step.complexity,
        provider: step.provider,
        model: step.model,
        effort: step.effort,
        prompt: renderedPrompt,
        domain,
      });

      let tokensIn = 0;
      let tokensOut = 0;
      let tokenSource: 'exact' | 'estimated' = 'exact';
      let text = `Spawned worker ${spawned.herdrId} in session ${sessionId}.`;
      let summary = text;
      let limitReached = false;

      if (step.waitForDone) {
        const waited = await deps.sessions.waitForWorkerDone(sessionId, spawned.herdrId, {
          timeoutSec: step.timeoutSec ?? deps.config.defaultStepTimeoutSec,
          signal: ctx.signal,
          onTokenDelta: (tin, tout, src) => ctx.ledger.recordUsage(tin, tout, src),
          checkLimit: () => ctx.ledger.isExceeded(),
        });
        tokensIn = waited.tokensIn;
        tokensOut = waited.tokensOut;
        tokenSource = waited.tokenSource;
        text = waited.text || summary;
        summary = waited.summary || summary;
        if (waited.status === 'limit_reached') limitReached = true;
        else if (waited.status === 'error' || waited.status === 'blocked' || waited.status === 'timeout') {
          throw new Error(`Worker ${spawned.herdrId} ended with status "${waited.status}": ${waited.summary}`);
        }
      }

      return {
        output: {
          text,
          summary,
          sessionId,
          herdrId: spawned.herdrId,
          provider: spawned.provider,
          model: spawned.model,
          effort: spawned.effort,
          usedFallback: spawned.usedFallback,
          hasChanges: true,
        } satisfies AutomationStepOutputs['agent.run'],
        inputPreview: { execution: 'session_worker', sessionId, role: step.role },
        logs,
        provider: spawned.provider,
        model: spawned.model,
        tokensIn,
        tokensOut,
        tokenSource,
        hasChanges: true,
        limitReached,
      };
    }

    case 'vault.write_note': {
      const folder = (step.folder || (step.isProposal ? 'Proposals' : 'Notes')).trim().replace(/^\/+/, '');
      if (folder === 'Wiki/Projects' || folder.startsWith('Wiki/Projects/')) {
        throw new Error('Automations cannot write to protected Wiki/Projects/* paths.');
      }
      const slug = step.slugTemplate ? render(step.slugTemplate, ctx, logs).trim() : undefined;
      const title = step.titleTemplate ? render(step.titleTemplate, ctx, logs).trim() : undefined;
      const body = render(step.bodyTemplate, ctx, logs);
      const domain = step.domain ?? 'PERSONAL';
      // Vault project links must belong to the selected root.
      const projectId = step.projectId || (ctx.projectId && deps.sessions.getProject(ctx.projectId)?.domain === domain
        ? ctx.projectId : undefined);

      const result = deps.vaultService.upsertAutomationNote({
        domain,
        folder,
        targetMode: step.targetMode,
        noteId: step.noteId,
        slug,
        title,
        writeMode: step.writeMode,
        sectionHeading: step.sectionHeading,
        body,
        tags: step.tags,
        isProposal: Boolean(step.isProposal),
        projectId,
      });

      log(`${result.created ? 'Created' : result.updated ? 'Updated' : 'Unchanged'} vault note ${result.relPath} (v${result.version})`);
      return {
        output: {
          ...result,
          hasChanges: result.created || result.updated,
        } satisfies AutomationStepOutputs['vault.write_note'],
        inputPreview: { folder, targetMode: step.targetMode, slug, noteId: step.noteId, writeMode: step.writeMode },
        logs,
        tokensIn: 0,
        tokensOut: 0,
        tokenSource: 'exact',
        hasChanges: result.created || result.updated,
      };
    }

    case 'session.resume': {
      const effectiveProjectId = step.projectId || ctx.projectId || undefined;
      let session: SessionRecord | null = null;
      let wasArchived = false;

      if (step.targetMode === 'by_id') {
        const sid = render(step.sessionId ?? '', ctx, logs).trim();
        session = deps.sessions.getSession(sid);
        if (!session) throw new Error(`Session "${sid}" not found.`);
      } else if (step.targetMode === 'latest_for_project') {
        if (!effectiveProjectId) throw new Error('projectId is required for latest_for_project.');
        const list = deps.sessions.listSessionsForProject(effectiveProjectId);
        session = list[0] ?? null;
        if (!session) throw new Error(`No sessions found for project "${effectiveProjectId}".`);
      } else if (step.targetMode === 'create_new') {
        if (!effectiveProjectId) throw new Error('projectId is required for create_new.');
        const proj = deps.sessions.getProject(effectiveProjectId);
        if (!proj) throw new Error(`Project "${effectiveProjectId}" not found.`);
        session = await deps.sessions.createSession(effectiveProjectId, {
          permissionMode: step.permissionMode ?? 'ask',
        });
      }

      if (!session) throw new Error('Could not resolve target session.');

      if (session.status === 'archived') {
        if (!step.unarchiveIfArchived) {
          throw new Error(`Session "${session.id}" is archived and unarchiveIfArchived is false.`);
        }
        wasArchived = true;
        session = await deps.sessions.unarchiveSession(session.id);
      }

      const worktreeErr = deps.sessions.checkWorktree(session.id);
      if (worktreeErr) throw new Error(worktreeErr);

      const leadHerdrId = await deps.sessions.ensureSessionLeadTerminal(session.id, {
        permissionMode: step.permissionMode ?? 'ask',
      });

      let promptSent = false;
      if (step.initialPromptTemplate?.trim() || step.skillSlug?.trim()) {
        await deps.sessions.waitForLeadReady(session.id, leadHerdrId, step.waitForReadySec ?? 20, ctx.signal);
        if (deps.isAgentsBlocked()) throw new Error('Hub screen is locked (agentsBlocked=true).');
        const message = step.initialPromptTemplate ? render(step.initialPromptTemplate, ctx, logs) : `Run skill ${step.skillSlug}`;
        await deps.sessions.sendToAgent(session.id, leadHerdrId, {
          message,
          skillSlug: step.skillSlug,
          domain: sessionDomain(deps.sessions, session),
        });
        promptSent = true;
      }

      log(`Resumed session ${session.id} (lead: ${leadHerdrId}, promptSent: ${promptSent})`);
      return {
        output: {
          sessionId: session.id,
          projectId: session.project_id,
          leadHerdrId,
          wasArchived,
          promptSent,
          hasChanges: true,
        } satisfies AutomationStepOutputs['session.resume'],
        inputPreview: { targetMode: step.targetMode, sessionId: session.id, projectId: session.project_id },
        logs,
        tokensIn: 0,
        tokensOut: 0,
        tokenSource: 'exact',
        hasChanges: true,
      };
    }

    case 'session.stop': {
      const targets: SessionRecord[] = [];
      if (step.targetMode === 'by_id') {
        const sid = render(step.sessionId ?? '', ctx, logs).trim();
        const sess = deps.sessions.getSession(sid);
        if (sess) {
          targets.push(sess);
        }
      } else if (step.targetMode === 'all_in_project') {
        const pid = step.projectId || ctx.projectId;
        if (!pid) throw new Error('projectId is required for all_in_project.');
        for (const s of deps.sessions.listSessionsForProject(pid)) {
          if (s.status === 'active') targets.push(s);
        }
      } else if (step.targetMode === 'idle_older_than') {
        const idleMin = step.idleMinutes ?? 120;
        targets.push(...deps.sessions.listIdleSessions(idleMin));
      }

      const stoppedSessionIds: string[] = [];
      for (const sess of targets) {
        if (step.stopMode === 'interrupt') {
          await deps.sessions.interruptSession(sess.id);
        } else if (step.stopMode === 'terminate') {
          await deps.sessions.cleanupSessionProcesses(sess.id);
        } else if (step.stopMode === 'archive') {
          await deps.sessions.archiveSession(sess.id);
        }
        stoppedSessionIds.push(sess.id);
      }

      log(`Stopped ${stoppedSessionIds.length} session(s) using mode "${step.stopMode}".`);
      return {
        output: {
          stoppedSessionIds,
          count: stoppedSessionIds.length,
          stopMode: step.stopMode,
          hasChanges: stoppedSessionIds.length > 0,
        } satisfies AutomationStepOutputs['session.stop'],
        inputPreview: { targetMode: step.targetMode, stopMode: step.stopMode, count: stoppedSessionIds.length },
        logs,
        tokensIn: 0,
        tokensOut: 0,
        tokenSource: 'exact',
        hasChanges: stoppedSessionIds.length > 0,
      };
    }

    case 'notify.discord': {
      const workDetails = process.env.DISCORD_WORK_DETAILS === '1';
      const rawTitle = render(step.titleTemplate, ctx, logs);
      const rawBody = render(step.bodyTemplate, ctx, logs);
      const title = ctx.domain === 'WORK' && !workDetails ? `WORK Automation (${ctx.automationId})` : redactSecrets(rawTitle);
      const summary = ctx.domain === 'WORK' && !workDetails ? 'WORK automation notification (details redacted).' : redactSecrets(rawBody);
      const res = await deps.discord.postBrief({
        title,
        summary,
        source: `automation:${ctx.automationId}`,
        domain: ctx.domain,
        channel: step.channel === 'alerts' ? 'alerts' : 'briefs',
      });
      log(`Discord notification (${step.channel}): ${res.ok ? 'sent' : 'not sent / unconfigured'}`);
      return {
        output: {
          sent: Boolean(res.ok),
          hasChanges: false,
        } satisfies AutomationStepOutputs['notify.discord'],
        inputPreview: { channel: step.channel, title },
        logs,
        tokensIn: 0,
        tokensOut: 0,
        tokenSource: 'exact',
        hasChanges: false,
      };
    }
  }
}

export function dryRunAutomation(
  automation: {
    id: string;
    name: string;
    domain: DomainName;
    projectId: string | null;
    trigger: AutomationTrigger;
    steps: AutomationStep[];
    limiter?: AutomationLimiter | null;
  },
  overrides: Record<string, string> | undefined,
  deps: StepExecutionDeps,
): DryRunResult {
  const warnings: string[] = [];
  const validation = validateAutomationDefinition(
    {
      name: automation.name,
      domain: automation.domain,
      projectId: automation.projectId,
      trigger: automation.trigger,
      steps: automation.steps,
      limiter: automation.limiter,
    },
    deps,
  );
  for (const err of validation.errors) {
    warnings.push(err.stepId ? `[${err.stepId}] ${err.message}` : err.message);
  }

  const tz = automation.trigger.kind === 'cron' && automation.trigger.timezone
    ? automation.trigger.timezone
    : deps.config.timezone || 'local';
  const now = new Date();
  const baseCtx: TemplateContext = {
    now,
    timezone: tz,
    automation: { id: automation.id, name: automation.name, domain: automation.domain },
    run: { id: 'dry-run', tokensUsed: 0, tokenLimit: 0, limitReached: false, ...(overrides ?? {}) },
    steps: {},
  };

  let totalEstimated = 0;
  const stepPreviews: DryRunResult['steps'] = [];

  for (const step of automation.steps) {
    if (step.enabled === false) continue;
    const stepWarnings: string[] = [];
    let target = '';
    let estimatedTokens = 0;
    const preview: Record<string, unknown> = {};

    const safeRender = (tpl?: string) => {
      if (!tpl) return '';
      try {
        const r = renderTemplate(tpl, baseCtx);
        stepWarnings.push(...r.warnings);
        return redactSecrets(r.text);
      } catch (err) {
        stepWarnings.push(err instanceof Error ? err.message : String(err));
        return redactSecrets(tpl);
      }
    };

    switch (step.type) {
      case 'research.refresh': {
        const topics = resolveRefreshTopics(step, deps.db);
        target = `${topics.length} topic(s)`;
        estimatedTokens = topics.length * 8000;
        preview.topics = topics.map((t) => ({ id: t.id, title: t.title }));
        break;
      }
      case 'research.ask': {
        const prompt = safeRender(step.promptTemplate);
        target = step.mode === 'resume' ? `topic:${step.topicId ?? ''}` : `new topic`;
        estimatedTokens = estimateTokens(prompt) + 4000;
        preview.prompt = prompt.slice(0, 300);
        break;
      }
      case 'skill.invoke': {
        const prompt = safeRender(step.promptTemplate);
        target = `${step.skillSlug} (${step.target})`;
        estimatedTokens = estimateTokens(prompt) + 6000;
        preview.skillSlug = step.skillSlug;
        preview.prompt = prompt.slice(0, 300);
        break;
      }
      case 'agent.run': {
        const prompt = safeRender(step.promptTemplate);
        target = `${step.execution}${step.role ? `:${step.role}` : ''}`;
        estimatedTokens = estimateTokens(prompt) + 6000;
        preview.prompt = prompt.slice(0, 300);
        break;
      }
      case 'vault.write_note': {
        const slug = safeRender(step.slugTemplate);
        const title = safeRender(step.titleTemplate);
        const body = safeRender(step.bodyTemplate);
        target = `${step.domain ?? 'PERSONAL'}/${step.folder || 'Notes'}/${slug || step.noteId || 'note'}.md`;
        preview.title = title;
        preview.writeMode = step.writeMode;
        preview.bodyPreview = body.slice(0, 300);
        break;
      }
      case 'session.resume': {
        target = step.sessionId || step.projectId || automation.projectId || step.targetMode;
        if (step.initialPromptTemplate) {
          const prompt = safeRender(step.initialPromptTemplate);
          preview.initialPrompt = prompt.slice(0, 300);
          estimatedTokens = estimateTokens(prompt) + 2000;
        }
        break;
      }
      case 'session.stop': {
        target = `${step.targetMode} (${step.stopMode})`;
        break;
      }
      case 'notify.discord': {
        target = `discord:${step.channel}`;
        preview.title = safeRender(step.titleTemplate);
        preview.body = safeRender(step.bodyTemplate).slice(0, 300);
        break;
      }
    }

    if (deps.isAgentsBlocked() && requiresAgentAccess(step)) {
      stepWarnings.push('Hub screen is currently locked (agentsBlocked=true).');
    }

    totalEstimated += estimatedTokens;
    stepPreviews.push({
      stepId: step.id,
      type: step.type,
      target,
      preview,
      estimatedTokens,
      warnings: stepWarnings,
    });
  }

  let tokenLimitMax: number | undefined;
  let priorWindowTokens = 0;
  if (automation.limiter?.enabled) {
    try {
      const resolved = resolveTokenLimit(automation.limiter, deps.config);
      if (resolved) {
        tokenLimitMax = resolved.maxTokens;
        if (resolved.scope === 'daily' || resolved.scope === 'weekly') {
          const days = resolved.scope === 'weekly' ? 7 : 1;
          const since = new Date(now.getTime() - days * 86400000).toISOString();
          priorWindowTokens = deps.db.sumAutomationTokensSince(automation.id, since);
        }
      }
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    automationId: automation.id,
    steps: stepPreviews,
    estimatedTokens: totalEstimated,
    tokenLimitMax,
    priorWindowTokens,
    wouldExceedLimit: tokenLimitMax !== undefined && priorWindowTokens + totalEstimated >= tokenLimitMax,
    warnings,
  };
}
