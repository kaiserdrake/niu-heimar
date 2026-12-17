import type { DomainName, ModelVariant, ProviderEntry, ProviderId, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfig, RoutingModelInfo } from '../types';
import { isModelSentinel, providerRoutingModels, supportedModelEfforts } from './providers';

/** Markdown export / import of the workflow and task routing tables. */

export type RoutingModels = Record<string, RoutingModelInfo[]>;
export type ModelCatalog = Partial<Record<string, { enabled: boolean; models: RoutingModelInfo[] }>>;

export function buildModelCatalog(providers: ProviderEntry[], models: RoutingModels, domain?: DomainName): ModelCatalog {
  if (!providers.length) {
    return Object.fromEntries(Object.entries(models).map(([id, entries]) => [id, { enabled: domain !== 'WORK', models: entries }]));
  }
  return Object.fromEntries(providers.map((provider) => [provider.id, {
    enabled: provider.enabled && (domain !== 'WORK' || provider.allowInWorkDomain),
    models: Object.hasOwn(models, provider.id) ? models[provider.id] : providerRoutingModels(provider),
  }]));
}

export function resolveCatalogModel(models: RoutingModelInfo[], input: string): RoutingModelInfo | undefined {
  const value = input.trim();
  const exact = models.find((model) => !model.variantId && model.value === value);
  if (isModelSentinel(value)) return exact ?? { value, label: value === 'default' ? 'Default' : 'Auto', enabled: true };
  const name = value.toLowerCase();
  return exact ?? models.find((model) => !model.variantId && model.alias?.toLowerCase() === name);
}

function variantModel(model: RoutingModelInfo, variant: ModelVariant): RoutingModelInfo {
  return {
    ...model, label: variant.alias, alias: variant.alias, usage: variant.usage,
    enabled: model.enabled && variant.enabled, effort: variant.effort, variantId: variant.id, variants: undefined,
  };
}

export function resolveCatalogTarget(models: RoutingModelInfo[], input: string, explicitEffort?: string) {
  const name = input.trim().toLowerCase();
  let model = resolveCatalogModel(models, input);
  let effort = explicitEffort;
  if (!model) {
    model = models.find((base) => base.variants?.some((variant) => variant.alias.toLowerCase() === name));
    effort ??= model?.variants?.find((variant) => variant.alias.toLowerCase() === name)?.effort;
  }
  const variant = effort === undefined ? undefined : model?.variants?.find((item) => item.effort === effort);
  return { model, variant, effort };
}

export function selectableRoutingModels(provider: string, catalog: ModelCatalog): RoutingModelInfo[] {
  const entry = Object.hasOwn(catalog, provider) ? catalog[provider] : undefined;
  if (!entry?.enabled) return [];
  return entry.models.filter((model) => !model.variantId && model.enabled).flatMap((model) =>
    [model, ...(model.variants ?? []).filter((variant) => variant.enabled && supportsEffort(provider, model, variant.effort))
      .map((variant) => variantModel(model, variant))],
  );
}

function supportsEffort(provider: string, model: RoutingModelInfo, effort: string): boolean {
  const supported = supportedModelEfforts(provider, model);
  return /^[a-z][a-z0-9_-]{0,39}$/.test(effort) && (supported?.includes(effort) ?? true);
}

export function validateRouteTarget(target: RouteTarget, catalog: ModelCatalog): RouteTargetStatus {
  const entry = Object.hasOwn(catalog, target.provider) ? catalog[target.provider] : undefined;
  if (!entry?.enabled) return 'provider-disabled';
  if (typeof target.model !== 'string') return 'unknown-model';
  const { model, variant, effort } = resolveCatalogTarget(entry.models, target.model, target.effort);
  if (!model) return 'unknown-model';
  if (!model.enabled || variant?.enabled === false) return 'disabled';
  const effectiveEffort = effort ?? model.effort;
  if (effectiveEffort !== undefined && !supportsEffort(target.provider, model, effectiveEffort)) {
    return 'unsupported-effort';
  }
  return 'ok';
}

export function formatRouteTarget(target: RouteTarget): string {
  return `${target.provider}/${target.model}${target.effort !== undefined ? `@${target.effort}` : ''}`;
}

export function routeProblemLabel(status: RouteTargetStatus, model: string, effort?: string): string | undefined {
  switch (status) {
    case 'disabled': return 'Model or variant disabled';
    case 'unknown-model': return 'Model not found';
    case 'provider-disabled': return 'Provider disabled or unavailable';
    case 'unsupported-effort': return effort === undefined
      ? `${model} has an unsupported effort`
      : `${model} does not support effort "${effort}"`;
  }
}

export function* routingTargets(routing: RoutingConfig): Generator<[string, RouteTarget]> {
  if (routing.defaultOrchestrator) yield ['defaultOrchestrator', routing.defaultOrchestrator];
  if (routing.defaultOrchestratorFallback) yield ['defaultOrchestratorFallback', routing.defaultOrchestratorFallback];
  if (routing.researchDefault) yield ['researchDefault', routing.researchDefault];
  const tables = [['', routing], ...(routing.presets ?? []).map((preset, i) => [`presets.${i}.`, preset] as const)] as const;
  for (const [prefix, table] of tables) {
    for (const section of ['roles', 'taskRoutes'] as const) {
      for (const [key, rule] of Object.entries(table[section] ?? {})) {
        const path = `${prefix}${section}.${key}`;
        if (rule.default) yield [`${path}.default`, rule.default];
        if (rule.fallback) yield [`${path}.fallback`, rule.fallback];
        for (const [level, target] of Object.entries(rule.byComplexity ?? {})) {
          if (target) yield [`${path}.byComplexity.${level}`, target];
        }
      }
    }
  }
}

export interface ImportCell {
  text: string;
  /** Set only when the model is available. */
  target?: RouteTarget;
  problem?: string;
}

export interface ImportRow {
  key: string;
  section?: 'roles' | 'taskRoutes';
  primary?: ImportCell;
  fallback?: ImportCell;
}

const PROVIDER_ALIASES = new Map<string, ProviderId>([
  ['claude-code', 'claude'],
  ['antigravity', 'gemini-neon'],
  ['gemini-cli', 'gemini-neon'],
  ['codex-cli', 'codex'],
]);

export function exportRoutingMarkdown(routing: RoutingConfig, catalog: ModelCatalog, includeModels: boolean): string {
  const escape = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const targetText = (target?: RouteTarget) => target ? `\`${escape(formatRouteTarget(target))}\`` : '';
  const table = (title: string, rules: Record<string, RoleRoutingRule>) => [
    `## ${title}`,
    '',
    '| Key | Name | Description | Primary | Fallback |',
    '| --- | --- | --- | --- | --- |',
    ...Object.entries(rules).map(
      ([key, r]) => `| ${key} | ${escape(r.label || '')} | ${escape(r.description || '')} | ${targetText(r.default)} | ${targetText(r.fallback)} |`
    ),
    '',
  ];
  const lines = [
    '# Agent routing table',
    '',
    'Suggest a model for each row. Use `provider/model` or `provider/model@effort` in **Primary** and **Fallback**,',
    'keep the Key column unchanged, prefer a different provider for the fallback, and reply with the',
    'complete tables in this Markdown format.',
    '',
    'These rows are worker agents that a lead session delegates to. `planner` is such a worker (spec breakdown',
    'and architecture planning). It is not the lead session orchestrator, which runs the session and delegates',
    'the work; that one is already preset separately, so do not suggest a model for it.',
    '',
    ...table('Development Workflow', routing.roles || {}),
    ...table('Granular Task & Tool Execution', routing.taskRoutes || {}),
  ];
  if (includeModels) {
    lines.push('## Available models', '', 'Use only these:', '');
    for (const [provider, entry] of Object.entries(catalog)) {
      if (!entry?.enabled) continue;
      for (const m of selectableRoutingModels(provider, catalog)) {
        const usage = m.usage?.replace(/\s+/g, ' ').trim().replace(/[\\`*_\[\]<>~|&]/g, '\\$&');
        const target = { provider: provider as ProviderId, model: m.value, effort: m.variantId ? m.effort : undefined };
        lines.push(`${m.variantId ? '  ' : ''}- \`${formatRouteTarget(target)}\`${m.alias ? ` — \`${m.alias}\`` : ''}${usage ? ` — usage: ${usage}` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Strips Markdown decoration that chat apps add around cell values. */
function plain(cell: string): string {
  return cell
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\\\|/g, '|')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/[`*]/g, '')
    .trim();
}

function checkModel(text: string, catalog: ModelCatalog): ImportCell | undefined {
  if (!text || /^(-+|—|–|n\/a|none|tbd)$/i.test(text)) return undefined;
  const suffix = /^(.+?)\s*@\s*([a-z0-9_-]+)$/i.exec(text);
  const reference = suffix ? suffix[1].trim() : text;
  const explicitEffort = suffix?.[2];
  const entries = Object.entries(catalog) as Array<[ProviderId, NonNullable<ModelCatalog[ProviderId]>]>;
  const check = (provider: ProviderId, models: RoutingModelInfo[], name: string): ImportCell | undefined => {
    const wanted = name.toLowerCase();
    const resolved = resolveCatalogTarget(models, name, explicitEffort);
    const model = resolved.model ?? models.find((m) => !m.variantId &&
      (m.value.toLowerCase() === wanted || m.label.toLowerCase() === wanted));
    if (!model) return;
    const target: RouteTarget = { provider, model: model.value };
    if (resolved.effort !== undefined) target.effort = resolved.effort;
    const status = validateRouteTarget(target, catalog);
    const problem = routeProblemLabel(status, model.value, target.effort ?? model.effort);
    return problem ? { text, problem } : { text, target };
  };

  const slash = reference.indexOf('/');
  if (slash > 0) {
    const head = reference.slice(0, slash).trim().toLowerCase().replace(/\s+/g, '-');
    const provider = PROVIDER_ALIASES.get(head) ?? head;
    const match = entries.find(([id]) => id === provider);
    if (match) {
      const [id, entry] = match;
      const name = reference.slice(slash + 1).trim();
      if (!entry.enabled) return { text, problem: `Provider ${id} is not enabled` };
      return check(id, entry.models, name) ?? { text, problem: `${id} has no model "${name}"` };
    }
  }

  // No known provider prefix: accept a model name that only one enabled provider offers.
  const hits = entries.flatMap(([id, entry]) => {
    const cell = entry.enabled ? check(id, entry.models, reference) : undefined;
    return cell ? [cell] : [];
  });
  const available = hits.filter((cell) => cell.target);
  if (available.length === 1) return available[0];
  if (hits.length === 1) return hits[0];
  return { text, problem: hits.length ? 'Offered by several providers; write provider/model' : 'Model not available' };
}

/** Reads every table that has a Key column and a Primary or Fallback column. */
export function parseRoutingMarkdown(markdown: string, routing: RoutingConfig, catalog: ModelCatalog): ImportRow[] {
  const rows = new Map<string, ImportRow>();
  let columns: { key: number; primary: number; fallback: number } | null = null;

  for (const line of markdown.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      columns = null;
      continue;
    }
    const cells = trimmed.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(plain);
    const names = cells.map((c) => c.toLowerCase());
    const header = {
      key: names.indexOf('key'),
      primary: names.findIndex((n) => n.startsWith('primary')),
      fallback: names.findIndex((n) => n.startsWith('fallback')),
    };
    if (header.key >= 0 && (header.primary >= 0 || header.fallback >= 0)) {
      columns = header;
      continue;
    }
    if (!columns || cells.every((c) => /^:?-*:?$/.test(c))) continue;

    const key = cells[columns.key];
    if (!key) continue;
    const section = Object.hasOwn(routing.roles || {}, key)
      ? 'roles'
      : Object.hasOwn(routing.taskRoutes || {}, key)
        ? 'taskRoutes'
        : undefined;
    rows.set(key, {
      key,
      section,
      primary: checkModel(cells[columns.primary] ?? '', catalog),
      fallback: checkModel(cells[columns.fallback] ?? '', catalog),
    });
  }
  return [...rows.values()];
}

/** Applies available models only; blank, unavailable and unknown entries keep their current value. */
export function applyImport(routing: RoutingConfig, rows: ImportRow[]): RoutingConfig {
  const next = structuredClone(routing);
  for (const row of rows) {
    const rule = row.section ? next[row.section]?.[row.key] : undefined;
    if (!rule) continue;
    if (row.primary?.target) {
      const primary = row.primary.target;
      if (rule.default.provider !== primary.provider || rule.default.model !== primary.model || rule.default.effort !== primary.effort) {
        rule.default = primary;
        // Complexity tiers would override a changed primary.
        delete rule.byComplexity;
      }
    }
    if (row.fallback?.target) rule.fallback = row.fallback.target;
  }
  return next;
}
