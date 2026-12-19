import type { FastifyInstance } from 'fastify';
import type { HubDatabase } from '../db.js';
import type { ResearchService } from '../research.js';
import type { AgentRouter } from '../routing.js';
import type { SkillsService } from '../skills/service.js';
import type { DomainName, McpServerConfig } from '../types.js';
import { validateCron } from './cron.js';
import {
  AutomationConflictError,
  AutomationNotFoundError,
  computeNextRunAt,
  parseLimiter,
  parseSteps,
  parseTrigger,
  type AutomationService,
} from './engine.js';
import { resolveTokenLimit } from './limiter.js';
import {
  redactObject,
  validateAutomationDefinition,
  type AutomationDefinitionInput,
  type SessionControlFacade,
} from './steps.js';
import { starterTemplates } from './templates.js';
import type {
  AutomationEventPayloads,
  AutomationLimiter,
  AutomationRecord,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationStepRunRecord,
} from './types.js';

export interface AutomationRouteDeps {
  db: HubDatabase;
  automationService: AutomationService;
  researchService: ResearchService;
  skillsService: SkillsService;
  getRouter: () => AgentRouter;
  getMcpServers: () => McpServerConfig[];
  sessions: SessionControlFacade;
  broadcastEvent: <K extends keyof AutomationEventPayloads>(event: K, payload: AutomationEventPayloads[K]) => void;
}

function normalizeDraft(raw: unknown, requestedProjectId: string | null, deps: AutomationRouteDeps): AutomationDefinitionInput {
  const draft = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const name = typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim() : 'New Automation';
  draft.name = name;
  draft.description = typeof draft.description === 'string' ? draft.description : '';
  draft.enabled = false;
  const draftId = typeof draft.projectId === 'string' ? draft.projectId.trim() : '';
  draft.projectId = draftId && deps.sessions.getProject(draftId) ? draftId : requestedProjectId;

  const trigger = draft.trigger && typeof draft.trigger === 'object' ? draft.trigger : {};
  if (!trigger.kind && trigger.type) trigger.kind = trigger.type;
  if (trigger.kind === 'cron') {
    trigger.expression = typeof trigger.expression === 'string'
      ? trigger.expression
      : (typeof trigger.cron === 'string' ? trigger.cron : (typeof trigger.schedule === 'string' ? trigger.schedule : ''));
    trigger.timezone = typeof trigger.timezone === 'string' && trigger.timezone ? trigger.timezone : 'local';
    draft.trigger = trigger;
  } else if (['manual', 'interval', 'event'].includes(trigger.kind)) {
    draft.trigger = trigger;
  } else {
    draft.trigger = { kind: 'manual' };
  }

  if (draft.limiter && typeof draft.limiter === 'object') {
    if (!['low', 'medium', 'high', 'custom'].includes(draft.limiter.preset)) draft.limiter.preset = 'medium';
    if (!['per_run', 'daily', 'weekly'].includes(draft.limiter.scope)) draft.limiter.scope = 'per_run';
  }
  const validId = /^[a-z][a-z0-9_-]{0,39}$/;
  const seen = new Set<string>();
  draft.steps = (Array.isArray(draft.steps) ? draft.steps : []).filter((s: unknown) => !!s && typeof s === 'object' && !Array.isArray(s)).map((step: Record<string, any>, idx: number) => {
    let id = typeof step.id === 'string' ? step.id.toLowerCase().replace(/[^a-z0-9_-]/g, '_') : '';
    if (!validId.test(id) || seen.has(id)) id = `step_${idx + 1}`;
    let suffix = 2;
    const base = id;
    while (seen.has(id)) id = `${base.slice(0, 36)}_${suffix++}`;
    seen.add(id);
    step.id = id;
    step.name = typeof step.name === 'string' && step.name.trim() ? step.name.trim() : `Step ${idx + 1}`;
    if (step.type === 'skill.invoke' && step.skillSlug === undefined && typeof step.skill === 'string') step.skillSlug = step.skill;
    if ((step.type === 'skill.invoke' || step.type === 'session.resume') && typeof step.skillSlug === 'string' && step.skillSlug.trim()) {
      const rawSlug = step.skillSlug.trim();
      step.skillSlug = rawSlug.startsWith('/') ? rawSlug : '/' + rawSlug;
    }
    if (['agent.run', 'research.ask'].includes(step.type) && step.promptTemplate === undefined) step.promptTemplate = step.prompt;
    if (['vault.write_note', 'notify.discord'].includes(step.type) && step.bodyTemplate === undefined) step.bodyTemplate = step.body ?? step.content ?? step.messageTemplate ?? step.message;
    if (['notify.discord', 'vault.write_note'].includes(step.type) && step.titleTemplate === undefined) step.titleTemplate = step.title;
    if (step.type === 'notify.discord') step.channel = step.channel === 'alerts' ? 'alerts' : 'briefs';
    if (step.type === 'agent.run' && !step.execution) step.execution = 'headless_http';
    if (step.type === 'vault.write_note') { step.folder ||= 'Notes'; step.targetMode ||= 'by_slug'; step.writeMode ||= 'upsert'; }
    if (step.type === 'research.ask' && !step.mode) step.mode = 'create';
    if ((step.type === 'session.resume' || step.type === 'session.stop') && typeof step.projectId === 'string' && step.projectId.trim() && !deps.sessions.getProject(step.projectId.trim())) {
      if (draft.projectId) step.projectId = draft.projectId; else delete step.projectId;
    }
    return step;
  });
  if (draft.trigger?.kind === 'event' && draft.trigger.filter) {
    const filterProjectId = draft.trigger.filter.projectId;
    if (typeof filterProjectId === 'string' && filterProjectId.trim() && !deps.sessions.getProject(filterProjectId.trim())) {
      if (draft.projectId) draft.trigger.filter.projectId = draft.projectId; else delete draft.trigger.filter.projectId;
    }
  }
  return draft as AutomationDefinitionInput;
}


function computeWindowUsed(
  db: HubDatabase,
  automationId: string,
  limiter: AutomationLimiter | undefined,
): number {
  if (!limiter?.enabled) return 0;
  if (limiter.scope === 'daily' || limiter.scope === 'weekly') {
    const days = limiter.scope === 'weekly' ? 7 : 1;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    return db.sumAutomationTokensSince(automationId, since);
  }
  return 0;
}

function serializeAutomation(record: AutomationRecord, deps: AutomationRouteDeps) {
  const trigger = parseTrigger(record.trigger_json);
  const steps = parseSteps(record.steps_json);
  const limiter = parseLimiter(record.limiter_json) ?? null;
  const config = deps.automationService.getConfig();

  let resolvedLimit: ReturnType<typeof resolveTokenLimit> = null;
  if (limiter?.enabled) {
    try {
      resolvedLimit = resolveTokenLimit(limiter, config);
    } catch {
      resolvedLimit = null;
    }
  }

  const windowTokensUsed = computeWindowUsed(deps.db, record.id, limiter ?? undefined);
  const latestRun = record.last_run_id ? deps.db.getAutomationRun(record.last_run_id) : null;

  return {
    id: record.id,
    name: record.name,
    description: record.description,
    domain: record.domain,
    projectId: record.project_id,
    enabled: record.enabled === 1,
    trigger,
    steps,
    limiter,
    limiterSummary: resolvedLimit
      ? {
          preset: resolvedLimit.preset,
          scope: resolvedLimit.scope,
          maxTokens: resolvedLimit.maxTokens,
          dailyMaxTokens: resolvedLimit.dailyMaxTokens,
          windowTokensUsed,
        }
      : null,
    concurrencyPolicy: record.concurrency_policy,
    onLockPolicy: record.on_lock_policy,
    notifyPolicy: record.notify_policy,
    nextRunAt: record.next_run_at,
    lastRunAt: record.last_run_at,
    lastRunStatus: record.last_run_status,
    lastRunId: record.last_run_id,
    unreadFailures: record.unread_failures,
    running: deps.automationService.isRunning(record.id),
    latestRun: latestRun ? serializeRun(latestRun, record.name) : null,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function serializeRun(record: AutomationRunRecord, automationName?: string) {
  let triggerMeta: Record<string, unknown> = {};
  try {
    triggerMeta = redactObject(JSON.parse(record.trigger_meta_json || '{}'));
  } catch {
    triggerMeta = {};
  }
  return {
    id: record.id,
    automationId: record.automation_id,
    automationName,
    triggerKind: record.trigger_kind,
    triggerMeta,
    status: record.status,
    dryRun: record.dry_run === 1,
    hasChanges: record.has_changes === 1,
    summary: record.summary,
    error: record.error,
    totalTokensIn: record.total_tokens_in,
    totalTokensOut: record.total_tokens_out,
    totalTokens: record.total_tokens_in + record.total_tokens_out,
    tokenSource: record.token_source,
    tokenLimitPreset: record.token_limit_preset,
    tokenLimitScope: record.token_limit_scope,
    tokenLimitMax: record.token_limit_max,
    tokenLimitPriorUsed: record.token_limit_prior_used,
    limitReached: record.limit_reached === 1,
    limitReachedStepId: record.limit_reached_step_id,
    durationMs: record.duration_ms,
    startedAt: record.started_at,
    finishedAt: record.finished_at,
  };
}

function serializeStepRun(record: AutomationStepRunRecord) {
  let input: Record<string, unknown> = {};
  let output: Record<string, unknown> = {};
  try {
    input = JSON.parse(record.input_json || '{}');
  } catch {
    input = {};
  }
  try {
    output = JSON.parse(record.output_json || '{}');
  } catch {
    output = {};
  }
  return {
    id: record.id,
    runId: record.run_id,
    stepId: record.step_id,
    stepIndex: record.step_index,
    stepName: record.step_name,
    stepType: record.step_type,
    status: record.status,
    input,
    output,
    logsText: record.logs_text,
    provider: record.provider,
    model: record.model,
    tokensIn: record.tokens_in,
    tokensOut: record.tokens_out,
    tokenSource: record.token_source,
    durationMs: record.duration_ms,
    error: record.error,
    startedAt: record.started_at,
    finishedAt: record.finished_at,
  };
}

export function registerAutomationRoutes(app: FastifyInstance, deps: AutomationRouteDeps): void {
  const { db, automationService } = deps;

  // GET /api/automations
  app.get('/api/automations', async () => {
    const records = db.listAutomations();
    return {
      automations: records.map((r) => serializeAutomation(r, deps)),
    };
  });

  // GET /api/automations/config
  app.get('/api/automations/config', async () => {
    return automationService.getConfig();
  });

  // GET /api/automations/templates
  app.get('/api/automations/templates', async () => {
    return { templates: starterTemplates };
  });

  // POST /api/automations/validate-cron
  app.post('/api/automations/validate-cron', async (req) => {
    const body = (req.body || {}) as { expression?: string; timezone?: string };
    const expr = typeof body.expression === 'string' ? body.expression : '';
    const tz = typeof body.timezone === 'string' && body.timezone.trim()
      ? body.timezone.trim()
      : automationService.getConfig().timezone || 'local';
    return validateCron(expr, tz);
  });

  // POST /api/automations/draft
  app.post('/api/automations/draft', async (req, reply) => {
    const body = (req.body || {}) as { goal?: string; domain?: DomainName; projectId?: string };
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) return reply.code(400).send({ error: 'goal is required.' });
    const skills = deps.skillsService.listSkills('PERSONAL').map((s) => `${s.slug} (${s.name})`).slice(0, 30);
    const topics = db.listResearchTopics().map((t) => `${t.id}: ${t.title}`).slice(0, 30);

    const prompt = [
      `Draft a 9hub Automation JSON definition${body.projectId ? ` for projectId "${body.projectId}"; set projectId to exactly "${body.projectId}"` : '; set projectId to null and never invent a placeholder such as "default"'}.`,
      `Goal: ${goal}`,
      skills.length ? `Available skills: ${skills.join(', ')}` : '',
      topics.length ? `Available research topics: ${topics.join(', ')}` : '',
      `Return ONLY valid JSON with keys: name, description, projectId, enabled (false), trigger, limiter, concurrencyPolicy, onLockPolicy, notifyPolicy, steps.`,
      `Exact schema: trigger is {"kind":"manual"}, {"kind":"cron","expression":"<5-field cron>","timezone":"local","catchUp":"latest"}, {"kind":"interval","everyMinutes":60,"catchUp":"none"} (integer 5..10080), or {"kind":"event","event":"research:topic:refreshed"|"vault:proposal:approved"|"session:archived","filter":{}}.`,
      `limiter: {"enabled":true|false,"preset":"low"|"medium"|"high"|"custom","scope":"per_run"|"daily"|"weekly","allowZeroTokenCleanup":true}. Policies: concurrencyPolicy="skip"|"queue"|"cancel_previous"; onLockPolicy="skip"|"defer"|"run_non_agent"; notifyPolicy="never"|"on_error"|"on_change"|"always".`,
      `Every step needs id matching ^[a-z][a-z0-9_-]{0,39}$, non-empty name, type, and required fields. research.refresh: allTracked:true or topicIds/matchTags, optional concurrency 1..3. research.ask: mode create|resume, promptTemplate, topicId if resume. skill.invoke: skillSlug (ONLY use a slug listed in Available skills, including its leading "/"), target headless|session_lead|session_worker. agent.run: execution headless_http|headless_cli|session_worker, promptTemplate, optional role. vault.write_note: folder (e.g. Notes, never Wiki/Projects/*), targetMode by_slug|by_note_id, slugTemplate, titleTemplate, writeMode upsert|create|append, bodyTemplate. session.resume targetMode by_id|latest_for_project|create_new. session.stop targetMode by_id|all_in_project|idle_older_than. notify.discord: channel ("briefs"|"alerts" — use "briefs" for the built-in /brief Discord webhook command; /brief is NOT a skill), titleTemplate, and bodyTemplate.`,
    ].filter(Boolean).join('\n');

    try {
      const res = await deps.researchService.completeOnce(prompt, undefined, { domain: 'PERSONAL' });
      const cleaned = res.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      const requestedId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const requestedProjectId = requestedId && deps.sessions.getProject(requestedId) ? requestedId : null;
      const draft = normalizeDraft(JSON.parse(cleaned), requestedProjectId, deps);
      return { draft, provider: res.provider, model: res.model };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : 'Failed to draft automation.' });
    }
  });

  // GET /api/automations/runs
  app.get('/api/automations/runs', async (req) => {
    const q = (req.query || {}) as { automationId?: string; status?: string; limit?: string };
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const runs = db.listAutomationRuns({
      automationId: q.automationId || undefined,
      status: (q.status as AutomationRunStatus) || undefined,
      limit,
    });
    const nameById = new Map(db.listAutomations().map((a) => [a.id, a.name]));
    return { runs: runs.map((r) => serializeRun(r, nameById.get(r.automation_id))) };
  });

  // GET /api/automations/runs/:runId
  app.get('/api/automations/runs/:runId', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = db.getAutomationRun(runId);
    if (!run) return reply.code(404).send({ error: 'Automation run not found.' });
    const auto = db.getAutomation(run.automation_id);
    const steps = db.listAutomationStepRuns(runId);
    return {
      run: serializeRun(run, auto?.name),
      steps: steps.map(serializeStepRun),
    };
  });

  // POST /api/automations/runs/:runId/cancel
  app.post('/api/automations/runs/:runId/cancel', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const cancelled = automationService.cancelRun(runId);
    if (!cancelled) return reply.code(404).send({ error: 'Active automation run not found.' });
    return { ok: true, runId };
  });

  // GET /api/automations/:id
  app.get('/api/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query || {}) as { runsLimit?: string };
    const record = db.getAutomation(id);
    if (!record) return reply.code(404).send({ error: 'Automation not found.' });
    const runsLimit = Math.min(100, Math.max(1, Number(q.runsLimit) || 20));
    const runs = db.listAutomationRuns({ automationId: id, limit: runsLimit });
    return {
      automation: serializeAutomation(record, deps),
      runs: runs.map((r) => serializeRun(r, record.name)),
    };
  });

  // POST /api/automations
  app.post('/api/automations', async (req, reply) => {
    const body = (req.body || {}) as AutomationDefinitionInput;
    const validation = validateAutomationDefinition(body, {
      config: automationService.getConfig(),
      skillsService: deps.skillsService,
      getRouter: deps.getRouter,
      getMcpServers: deps.getMcpServers,
      sessions: deps.sessions,
    });
    if (!validation.valid) {
      return reply.code(validation.statusCode).send({
        error: validation.errors[0]?.message ?? 'Invalid automation definition.',
        errors: validation.errors,
      });
    }

    const enabled = body.enabled !== false;
    const trigger = body.trigger ?? { kind: 'manual' };
    const nextRunAt = enabled ? computeNextRunAt(trigger, automationService.getConfig().timezone) : null;

    const created = db.createAutomation({
      name: body.name!.trim(),
      description: typeof body.description === 'string' ? body.description.trim() : '',
      domain: body.domain ?? 'PERSONAL',
      project_id: body.projectId ?? null,
      enabled: enabled ? 1 : 0,
      trigger_json: JSON.stringify(trigger),
      steps_json: JSON.stringify(body.steps ?? []),
      limiter_json: JSON.stringify(body.limiter ?? {}),
      concurrency_policy: body.concurrencyPolicy ?? 'skip',
      on_lock_policy: body.onLockPolicy ?? 'run_non_agent',
      notify_policy: body.notifyPolicy ?? 'on_error',
      next_run_at: nextRunAt,
    });

    deps.broadcastEvent('automation:updated', { automationId: created.id, action: 'created' });
    return reply.code(201).send({ automation: serializeAutomation(created, deps) });
  });

  // PATCH /api/automations/:id
  app.patch('/api/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.getAutomation(id);
    if (!existing) return reply.code(404).send({ error: 'Automation not found.' });

    const body = (req.body || {}) as AutomationDefinitionInput & {
      clearUnreadFailures?: boolean;
      unreadFailures?: number;
    };
    const merged: AutomationDefinitionInput = {
      name: body.name !== undefined ? body.name : existing.name,
      description: body.description !== undefined ? body.description : existing.description,
      domain: body.domain !== undefined ? body.domain : existing.domain,
      projectId: body.projectId !== undefined ? body.projectId : existing.project_id,
      enabled: body.enabled !== undefined ? body.enabled : existing.enabled === 1,
      trigger: body.trigger !== undefined ? body.trigger : parseTrigger(existing.trigger_json),
      steps: body.steps !== undefined ? body.steps : parseSteps(existing.steps_json),
      limiter: body.limiter !== undefined ? body.limiter : parseLimiter(existing.limiter_json) ?? null,
      concurrencyPolicy: body.concurrencyPolicy ?? existing.concurrency_policy,
      onLockPolicy: body.onLockPolicy ?? existing.on_lock_policy,
      notifyPolicy: body.notifyPolicy ?? existing.notify_policy,
    };

    const validation = validateAutomationDefinition(merged, {
      config: automationService.getConfig(),
      skillsService: deps.skillsService,
      getRouter: deps.getRouter,
      getMcpServers: deps.getMcpServers,
      sessions: deps.sessions,
    });
    if (!validation.valid) {
      return reply.code(validation.statusCode).send({
        error: validation.errors[0]?.message ?? 'Invalid automation definition.',
        errors: validation.errors,
      });
    }

    const enabled = merged.enabled !== false;
    const trigger = merged.trigger ?? { kind: 'manual' };
    const scheduleChanged = body.trigger !== undefined || body.enabled !== undefined;
    const nextRunAt = scheduleChanged
      ? enabled
        ? computeNextRunAt(trigger, automationService.getConfig().timezone)
        : null
      : existing.next_run_at;
    const clearUnread = body.clearUnreadFailures === true || body.unreadFailures === 0;

    const updated = db.updateAutomation(id, {
      name: merged.name!.trim(),
      description: typeof merged.description === 'string' ? merged.description.trim() : '',
      domain: merged.domain ?? 'PERSONAL',
      project_id: merged.projectId ?? null,
      enabled: enabled ? 1 : 0,
      trigger_json: JSON.stringify(trigger),
      steps_json: JSON.stringify(merged.steps ?? []),
      limiter_json: JSON.stringify(merged.limiter ?? {}),
      concurrency_policy: merged.concurrencyPolicy,
      on_lock_policy: merged.onLockPolicy,
      notify_policy: merged.notifyPolicy,
      next_run_at: nextRunAt,
      ...(clearUnread ? { unread_failures: 0 } : {}),
    })!;

    const action = body.enabled !== undefined && Object.keys(body).length === 1 ? 'toggled' : 'updated';
    deps.broadcastEvent('automation:updated', { automationId: id, action });
    return { automation: serializeAutomation(updated, deps) };
  });

  // DELETE /api/automations/:id
  app.delete('/api/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.getAutomation(id);
    if (!existing) return reply.code(404).send({ error: 'Automation not found.' });
    automationService.abortAutomationRuns(id);
    db.deleteAutomation(id);
    deps.broadcastEvent('automation:updated', { automationId: id, action: 'deleted' });
    return { ok: true, id };
  });

  // POST /api/automations/:id/duplicate
  app.post('/api/automations/:id/duplicate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.getAutomation(id);
    if (!existing) return reply.code(404).send({ error: 'Automation not found.' });
    const copy = db.createAutomation({
      name: `${existing.name} (Copy)`,
      description: existing.description,
      domain: existing.domain,
      project_id: existing.project_id,
      enabled: 0,
      trigger_json: existing.trigger_json,
      steps_json: existing.steps_json,
      limiter_json: existing.limiter_json,
      concurrency_policy: existing.concurrency_policy,
      on_lock_policy: existing.on_lock_policy,
      notify_policy: existing.notify_policy,
      next_run_at: null,
    });
    deps.broadcastEvent('automation:updated', { automationId: copy.id, action: 'created' });
    return reply.code(201).send({ automation: serializeAutomation(copy, deps) });
  });

  // POST /api/automations/:id/run
  app.post('/api/automations/:id/run', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as {
      dryRun?: boolean;
      overrides?: Record<string, string>;
      ignoreLimiterOnce?: boolean;
    };

    try {
      if (body.dryRun) {
        const preview = automationService.dryRun(id, body.overrides);
        return reply.code(200).send({ dryRun: true, preview });
      }
      if (!automationService.getConfig().enabled) {
        return reply.code(503).send({ error: 'Automations are disabled in hub configuration.' });
      }
      const run = await automationService.triggerRun(id, {
        triggerKind: 'manual',
        overrides: body.overrides,
        ignoreLimiterOnce: Boolean(body.ignoreLimiterOnce),
      });
      const auto = db.getAutomation(id);
      return reply.code(202).send({ run: serializeRun(run, auto?.name) });
    } catch (err) {
      if (err instanceof AutomationNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      if (err instanceof AutomationConflictError) {
        return reply.code(409).send({ error: err.message });
      }
      throw err;
    }
  });
}
