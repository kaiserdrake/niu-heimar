import type { DomainName, ProviderEntry, ProviderId, RoleRoutingRule, RouteTarget, RouteTargetStatus, RoutingConfig, RoutingModelInfo } from '../types';
import { isModelSentinel, providerRoutingModels } from './providers';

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
  if (isModelSentinel(value)) return { value, label: value === 'default' ? 'Default' : 'Auto', enabled: true };
  return models.find((m) => m.value === value) ?? models.find((m) => m.alias?.toLowerCase() === value.toLowerCase());
}

export function validateRouteTarget(target: RouteTarget, catalog: ModelCatalog): RouteTargetStatus {
  const entry = Object.hasOwn(catalog, target.provider) ? catalog[target.provider] : undefined;
  if (!entry?.enabled) return 'provider-disabled';
  if (typeof target.model !== 'string') return 'unknown-model';
  const model = resolveCatalogModel(entry.models, target.model);
  if (!model) return 'unknown-model';
  return model.enabled ? 'ok' : 'disabled';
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
  const table = (title: string, rules: Record<string, RoleRoutingRule>) => [
    `## ${title}`,
    '',
    '| Key | Name | Description | Primary | Fallback |',
    '| --- | --- | --- | --- | --- |',
    ...Object.entries(rules).map(
      ([key, r]) => `| ${key} | ${escape(r.label || '')} | ${escape(r.description || '')} |  |  |`
    ),
    '',
  ];
  const lines = [
    '# Agent routing table',
    '',
    'Suggest a model for each row. Fill in the **Primary** and **Fallback** columns as `provider/model`,',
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
      for (const m of entry.models) {
        if (m.enabled) lines.push(`- \`${provider}/${m.value}\``);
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
  const entries = Object.entries(catalog) as Array<[ProviderId, NonNullable<ModelCatalog[ProviderId]>]>;
  const findModel = (models: RoutingModelInfo[], name: string) => {
    const wanted = name.toLowerCase();
    return (
      resolveCatalogModel(models, name)
      ?? models.find((m) => m.value.toLowerCase() === wanted)
      ?? models.find((m) => m.label.toLowerCase() === wanted)
    );
  };
  const check = (provider: ProviderId, model: RoutingModelInfo): ImportCell => {
    const target = { provider, model: model.value };
    const status = validateRouteTarget(target, catalog);
    if (status === 'provider-disabled') return { text, problem: `Provider ${provider} is not enabled` };
    if (status === 'disabled') return { text, problem: `${provider}/${model.value} is disabled` };
    return { text, target };
  };

  const slash = text.indexOf('/');
  if (slash > 0) {
    const head = text.slice(0, slash).trim().toLowerCase().replace(/\s+/g, '-');
    const provider = PROVIDER_ALIASES.get(head) ?? head;
    const match = entries.find(([id]) => id === provider);
    if (match) {
      const [id, entry] = match;
      const name = text.slice(slash + 1).trim();
      if (!entry.enabled) return { text, problem: `Provider ${id} is not enabled` };
      const model = findModel(entry.models, name);
      return model
        ? check(id, model)
        : { text, problem: `${id} has no model "${name}"` };
    }
  }

  // No known provider prefix: accept a model name that only one enabled provider offers.
  const hits = entries.flatMap(([id, entry]) => {
    const model = entry.enabled ? findModel(entry.models, text) : undefined;
    return model ? [check(id, model)] : [];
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
      rule.default = row.primary.target;
      // Complexity tiers would override the imported primary.
      delete rule.byComplexity;
    }
    if (row.fallback?.target) rule.fallback = row.fallback.target;
  }
  return next;
}
