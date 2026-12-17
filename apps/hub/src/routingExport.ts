import type { RoleRoutingRule, RouteTarget, RoutingConfigFile, RoutingModelInfo } from './types.js';

interface ExportModel {
  value: string;
  effort?: string;
  description?: string;
  usage?: string;
}

export function routingExportModels(catalog: Record<string, RoutingModelInfo[]>): Record<string, ExportModel[]> {
  return Object.fromEntries(Object.entries(catalog).map(([provider, models]) => [provider, models.map((model) => ({
    value: model.value,
    effort: model.variantId ? model.effort : undefined,
    description: model.variantId ? undefined : model.description,
    usage: model.usage,
  }))]));
}

// Keep this Markdown format in sync with apps/web/src/lib/routingTable.ts.
export function exportRoutingMarkdown(routing: RoutingConfigFile, models?: Record<string, ExportModel[]>): string {
  const escape = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const format = (provider: string, model: string, effort?: string) =>
    `${provider}/${model}${effort !== undefined ? `@${effort}` : ''}`;
  const targetText = (target?: RouteTarget) => target ? `\`${escape(format(target.provider, target.model, target.effort))}\`` : '';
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
  if (models) {
    lines.push('## Available models', '', 'Use only these:', '');
    const note = (s?: string) => s?.replace(/\s+/g, ' ').trim().replace(/[\\`*_\[\]<>~|&]/g, '\\$&');
    for (const [provider, entries] of Object.entries(models)) {
      for (const model of entries) {
        const description = note(model.description);
        const usage = note(model.usage);
        lines.push(`${model.effort !== undefined ? '  ' : ''}- \`${format(provider, model.value, model.effort)}\`${description ? ` — ${description}` : ''}${usage ? ` — usage: ${usage}` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}
