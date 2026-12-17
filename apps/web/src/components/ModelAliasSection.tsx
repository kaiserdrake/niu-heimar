import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { errorMessage, HubHttpError } from '../api';
import { isModelSentinel } from '../lib/providers';
import { resolveCatalogModel, type ModelCatalog } from '../lib/routingTable';
import type { ThemeTokens } from '../theme';
import type { ProviderEntry, ProviderModelPrefsPatch, RoutingModelInfo } from '../types';

type SaveModelPrefs = (provider: string, modelPrefs: ProviderModelPrefsPatch) => Promise<void>;

function matchesQuery(model: RoutingModelInfo, query: string): boolean {
  return [model.value, model.alias, model.description].some((text) => text?.toLowerCase().includes(query));
}

interface ModelAliasSectionProps {
  providers: ProviderEntry[];
  catalog: ModelCatalog;
  hasProblems: boolean;
  onSave: SaveModelPrefs;
  t: ThemeTokens;
}

function ModelAliasRow({
  model,
  providerId,
  isDefault,
  savingEnabled,
  onToggle,
  onSave,
  t,
}: {
  model: RoutingModelInfo;
  providerId: string;
  isDefault: boolean;
  savingEnabled: boolean;
  onToggle: () => void;
  onSave: SaveModelPrefs;
  t: ThemeTokens;
}) {
  const [draft, setDraft] = useState<string>();
  const [savingAlias, setSavingAlias] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);

  const saveAlias = useCallback(async () => {
    if (draft === undefined || inFlight.current) return;
    const alias = draft.trim();
    if (alias === (model.alias ?? '')) {
      setDraft(undefined);
      return;
    }
    if (alias && !/^[A-Za-z0-9._-]{1,40}$/.test(alias) && alias.toLowerCase() !== model.value.toLowerCase()) {
      setError('Use up to 40 letters, numbers, periods, underscores, or hyphens.');
      return;
    }
    inFlight.current = true;
    setSavingAlias(true);
    setError(undefined);
    try {
      await onSave(providerId, { [model.value]: { alias } });
    } catch (err) {
      setError(err instanceof HubHttpError && err.code === 'alias-conflict'
        ? (err.conflictWith ? `Alias is already in use by ${err.conflictWith}.` : 'Alias is already in use.')
        : errorMessage(err));
    } finally {
      setDraft((current) => current === draft ? undefined : current);
      setSavingAlias(false);
      inFlight.current = false;
    }
  }, [draft, model.alias, model.value, onSave, providerId]);

  useEffect(() => {
    if (draft === undefined || savingAlias) return;
    const timer = window.setTimeout(() => void saveAlias(), 600);
    return () => window.clearTimeout(timer);
  }, [draft, saveAlias, savingAlias]);

  const canToggle = !savingEnabled && (!isDefault || !model.enabled);
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 px-3 py-2 sm:gap-4"
      style={{ borderTop: `1px solid ${t.borderSubtle}` }}
    >
      <div className="min-w-0 self-center">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0 break-all font-mono text-xs" style={{ color: t.textMuted }}>{model.value}</span>
          {model.stale && (
            <span className="rounded px-1 text-[10px]" style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}>
              Stale
            </span>
          )}
        </div>
        {model.description && (
          <details className="group/description mt-0.5 text-[11px]" style={{ color: t.textMuted }}>
            <summary className="block cursor-pointer truncate group-open/description:whitespace-normal group-open/description:break-words" title={model.description}>
              {model.description}
            </summary>
          </details>
        )}
      </div>
      <div className="min-w-0">
        <input
          aria-label={`Alias for ${providerId}/${model.value}`}
          aria-invalid={Boolean(error)}
          aria-busy={savingAlias}
          placeholder={model.label}
          value={draft ?? model.alias ?? ''}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(undefined);
          }}
          onBlur={() => void saveAlias()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          className="w-full rounded-md px-2 py-1 text-xs"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${error ? t.red : t.borderSubtle}`, color: t.textPrimary }}
        />
        {error && <p role="alert" className="mt-1 break-words text-[11px]" style={{ color: t.red }}>{error}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={model.enabled}
        aria-label={`Enable ${providerId}/${model.value}`}
        title={isDefault && model.enabled ? 'The provider default stays enabled' : undefined}
        disabled={!canToggle}
        onClick={onToggle}
        className={`mt-1 flex h-4 w-7 shrink-0 rounded-full p-0.5 transition-colors disabled:opacity-55 ${model.enabled ? 'justify-end' : 'justify-start'}`}
        style={{ backgroundColor: model.enabled ? t.green : t.bgElevated, outline: `1px solid ${t.borderSubtle}` }}
      >
        <span className="h-3 w-3 rounded-full bg-white shadow-sm" />
      </button>
    </div>
  );
}

function ModelAliasGroup({
  provider,
  models,
  enabled,
  query,
  onSave,
  t,
}: {
  provider: ProviderEntry;
  models: RoutingModelInfo[];
  enabled: boolean;
  query: string;
  onSave: SaveModelPrefs;
  t: ThemeTokens;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const visible = models.filter((model) => matchesQuery(model, query));
  const defaultValue = resolveCatalogModel(models, provider.defaultModel)?.value ?? provider.defaultModel;
  const changeEnabled = async (selected: RoutingModelInfo[], next: boolean) => {
    const changes = selected.filter((model) => model.enabled !== next && (next || model.value !== defaultValue));
    if (!changes.length) return;
    setSaving(true);
    setError(undefined);
    try {
      await onSave(provider.id, Object.fromEntries(changes.map(({ value }) => [value, { enabled: next }])));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (!visible.length) return null;
  return (
    <section
      className="rounded-lg"
      style={{ border: `1px solid ${t.borderSubtle}`, opacity: enabled ? 1 : 0.65 }}
      aria-label={provider.name}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <h3 className="text-xs font-semibold" style={{ color: t.textPrimary }}>
          {provider.name}{!enabled && <span style={{ color: t.textMuted }}> (disabled)</span>}
        </h3>
        <div className="flex gap-2">
          {[true, false].map((next) => (
            <button
              key={String(next)}
              type="button"
              disabled={saving || !models.some((model) => model.enabled !== next && (next || model.value !== defaultValue))}
              onClick={() => void changeEnabled(visible, next)}
              className="rounded-md px-2 py-1 text-[11px] niu-hover-surface disabled:opacity-50"
              style={{ border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
            >
              {next ? 'Enable all' : 'Enable none'}
            </button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="px-3 pb-2 text-xs" style={{ color: t.red }}>{error}</p>}
      {visible.map((model) => (
        <ModelAliasRow
          key={model.value}
          model={model}
          providerId={provider.id}
          isDefault={model.value === defaultValue}
          savingEnabled={saving}
          onToggle={() => void changeEnabled([model], !model.enabled)}
          onSave={onSave}
          t={t}
        />
      ))}
    </section>
  );
}

export function ModelAliasSection({ providers, catalog, hasProblems, onSave, t }: ModelAliasSectionProps) {
  const [query, setQuery] = useState('');
  const groups = providers.map((provider) => ({
    provider,
    enabled: catalog[provider.id]?.enabled ?? provider.enabled,
    models: (catalog[provider.id]?.models ?? []).filter((model) => !isModelSentinel(model.value)),
  }));
  const models = groups.flatMap((group) => group.models);
  const enabled = models.filter((model) => model.enabled).length;
  const search = query.trim().toLowerCase();

  return (
    <details className="group rounded-xl" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs font-semibold" style={{ color: t.textPrimary }}>
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
        <span>Set Alias, {enabled} of {models.length} models enabled</span>
        {hasProblems && (
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.red }} role="img" aria-label="Routing errors" />
        )}
      </summary>
      <div className="space-y-3 px-4 pb-4">
        <input
          type="search"
          aria-label="Search models"
          placeholder="Search model IDs, aliases, and descriptions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full max-w-md rounded-lg px-3 py-1.5 text-xs"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary }}
        />
        {!models.some((model) => matchesQuery(model, search)) && (
          <p className="text-xs" style={{ color: t.textMuted }}>{search ? 'No matching models.' : 'No models available.'}</p>
        )}
        {groups.map(({ provider, enabled, models }) => (
          <ModelAliasGroup key={provider.id} provider={provider} models={models} enabled={enabled} query={search} onSave={onSave} t={t} />
        ))}
      </div>
    </details>
  );
}
