import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, ChevronRight, Loader2, Search, Star } from 'lucide-react';
import { errorMessage, HubHttpError } from '../api';
import { ProviderIcon } from '../HerdrChat';
import { isModelSentinel } from '../lib/providers';
import { resolveCatalogModel, type ModelCatalog } from '../lib/routingTable';
import type { ThemeTokens } from '../theme';
import type { ProviderEntry, ProviderPatch, RoutingModelInfo } from '../types';

type SaveProviderModels = (provider: string, patch: Pick<ProviderPatch, 'defaultModel' | 'modelPrefs'>) => Promise<void>;

function matchesQuery(model: RoutingModelInfo, query: string): boolean {
  return [model.value, model.alias, model.description].some((text) => text?.toLowerCase().includes(query));
}

interface ModelAliasSectionProps {
  providers: ProviderEntry[];
  catalog: ModelCatalog;
  hasProblems: boolean;
  onSave: SaveProviderModels;
  t: ThemeTokens;
}

function ModelAliasRow({
  model,
  providerId,
  isDefault,
  saving,
  savingDefault,
  defaultError,
  onSetDefault,
  onToggle,
  onSave,
  t,
}: {
  model: RoutingModelInfo;
  providerId: string;
  isDefault: boolean;
  saving: boolean;
  savingDefault: boolean;
  defaultError?: string;
  onSetDefault: () => void;
  onToggle: () => void;
  onSave: SaveProviderModels;
  t: ThemeTokens;
}) {
  const [draft, setDraft] = useState<string>();
  const [savingAlias, setSavingAlias] = useState(false);
  const [error, setError] = useState<string>();
  const errorId = useId();
  const defaultErrorId = useId();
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
      await onSave(providerId, { modelPrefs: { [model.value]: { alias } } });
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

  const canToggle = !saving && (!isDefault || !model.enabled);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 rounded-md px-2 py-1 niu-hover-surface sm:gap-3">
      <div className="min-w-0 pt-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono">
          <span className="min-w-0 break-all" style={{ color: t.textPrimary }}>{model.value}</span>
          {isDefault ? (
            <Star
              className="w-3.5 h-3.5 shrink-0"
              role="img"
              aria-label="Default model"
              style={{ color: t.blue }}
              fill="currentColor"
            />
          ) : (
            <span className="inline-flex shrink-0" title={model.enabled ? `Set ${model.value} as default` : 'Enable the model first'}>
              <button
                type="button"
                aria-label={`Set ${model.value} as default`}
                aria-busy={savingDefault}
                aria-describedby={defaultError ? defaultErrorId : undefined}
                disabled={saving || !model.enabled}
                onClick={onSetDefault}
                className="inline-flex h-6 w-6 items-center justify-center rounded niu-hover-surface enabled:cursor-pointer disabled:pointer-events-none disabled:opacity-50"
                style={{ color: t.textSecondary }}
              >
                {savingDefault
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  : <Star className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            </span>
          )}
          {model.stale && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px]"
              style={{ backgroundColor: `${t.yellow}20`, color: t.yellow, border: `1px solid ${t.yellow}44` }}
            >
              Stale
            </span>
          )}
        </div>
        {savingDefault && <p role="status" className="mt-1 text-[11px]" style={{ color: t.textMuted }}>Saving default…</p>}
        {defaultError && (
          <p id={defaultErrorId} role="alert" className="mt-1 flex items-start gap-1.5 text-[11px]" style={{ color: t.red }}>
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{defaultError}</span>
          </p>
        )}
        {model.description && (
          <details className="group/description mt-0.5 text-[11px]" style={{ color: t.textMuted }}>
            <summary
              className="flex cursor-pointer list-none items-start gap-1 rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--niu-focus-ring)] [&::-webkit-details-marker]:hidden"
              title={model.description}
            >
              <ChevronRight className="mt-0.5 h-3 w-3 shrink-0 transition-transform group-open/description:rotate-90" aria-hidden="true" />
              <span className="min-w-0 truncate group-open/description:whitespace-normal group-open/description:break-words">
                {model.description}
              </span>
            </summary>
          </details>
        )}
      </div>
      <div className="min-w-0">
        <input
          aria-label={`Alias for ${providerId}/${model.value}`}
          aria-invalid={Boolean(error)}
          aria-busy={savingAlias}
          aria-describedby={error ? errorId : undefined}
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
          className="w-full rounded-lg px-2 py-1.5 text-[11.5px] font-mono placeholder:text-[color:var(--niu-text-muted)]"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${error ? t.red : t.border}`, color: t.textPrimary }}
        />
        {error && (
          <p id={errorId} role="alert" className="mt-1 flex items-start gap-1.5 text-[11px]" style={{ color: t.red }}>
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={model.enabled}
        aria-label={`Enable ${providerId}/${model.value}`}
        title={isDefault && model.enabled ? 'The provider default stays enabled' : undefined}
        disabled={!canToggle}
        onClick={onToggle}
        className="relative mt-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors enabled:cursor-pointer disabled:opacity-50"
        style={{
          backgroundColor: model.enabled ? t.green : t.bgElevated,
          border: `1px solid ${model.enabled ? t.green : t.border}`,
        }}
      >
        <span
          className="inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform"
          style={{ transform: model.enabled ? 'translateX(17px)' : 'translateX(2px)' }}
        />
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
  onSave: SaveProviderModels;
  t: ThemeTokens;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [defaultSave, setDefaultSave] = useState<{ value: string; error?: string }>();
  const [manuallyExpanded, setManuallyExpanded] = useState(false);
  const [searchExpansion, setSearchExpansion] = useState<boolean>();
  const modelListId = useId();
  const visible = models.filter((model) => matchesQuery(model, query));
  const defaultValue = resolveCatalogModel(models, provider.defaultModel)?.value ?? provider.defaultModel;
  const savingDefault = defaultSave !== undefined && defaultSave.error === undefined;
  const expanded = query ? searchExpansion ?? true : manuallyExpanded;
  useEffect(() => {
    if (!query) setSearchExpansion(undefined);
  }, [query]);

  const toggleExpanded = () => {
    setManuallyExpanded(!expanded);
    if (query) setSearchExpansion(!expanded);
  };

  const changeDefault = async (value: string) => {
    setDefaultSave({ value });
    try {
      await onSave(provider.id, { defaultModel: value });
      setDefaultSave(undefined);
    } catch (err) {
      setDefaultSave({ value, error: errorMessage(err) });
    }
  };

  const changeEnabled = async (selected: RoutingModelInfo[], next: boolean) => {
    const changes = selected.filter((model) => model.enabled !== next && (next || model.value !== defaultValue));
    if (!changes.length) return;
    setSaving(true);
    setError(undefined);
    try {
      await onSave(provider.id, { modelPrefs: Object.fromEntries(changes.map(({ value }) => [value, { enabled: next }])) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (!visible.length) return null;
  return (
    <section
      className="space-y-3 rounded-xl p-3.5"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${enabled ? t.border : t.borderSubtle}` }}
      aria-label={provider.name}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="min-w-0 flex-1 basis-56">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={modelListId}
            onClick={toggleExpanded}
            className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg text-left niu-hover-surface focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--niu-focus-ring)]"
            style={{ opacity: enabled ? 1 : 0.72 }}
          >
            <ChevronRight
              className={`h-4 w-4 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
              style={{ color: t.textSecondary }}
              aria-hidden="true"
            />
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}` }}
            >
              <ProviderIcon provider={provider.id} model={provider.defaultModel} size={16} t={t} />
            </span>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="min-w-0 break-words text-[13px] font-semibold" style={{ color: t.textPrimary }}>
                {provider.name}
              </span>
              {!enabled && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-mono"
                  style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
                >
                  Disabled
                </span>
              )}
              <span className="text-[11px] font-mono" style={{ color: t.textSecondary }}>
                {models.filter((model) => model.enabled).length} of {models.length} enabled
              </span>
              <span className="min-w-0 break-all text-[11px] font-mono" style={{ color: t.textMuted }}>
                Default: {defaultValue}
              </span>
            </span>
          </button>
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {[true, false].map((next) => (
            <button
              key={String(next)}
              type="button"
              disabled={saving || savingDefault || !visible.some((model) => model.enabled !== next && (next || model.value !== defaultValue))}
              onClick={() => void changeEnabled(visible, next)}
              className="inline-flex items-center rounded-md px-2 py-1 text-[11px] font-mono transition-colors niu-hover-surface enabled:cursor-pointer disabled:opacity-50"
              style={{ border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
            >
              {next ? 'Enable all' : 'Enable none'}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}44`, color: t.red }}
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
      <div id={modelListId} hidden={!expanded} className="space-y-1 rounded-lg p-2" style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}` }}>
        {visible.map((model) => (
          <ModelAliasRow
            key={model.value}
            model={model}
            providerId={provider.id}
            isDefault={model.value === defaultValue}
            saving={saving || savingDefault}
            savingDefault={savingDefault && defaultSave?.value === model.value}
            defaultError={defaultSave?.value === model.value ? defaultSave.error : undefined}
            onSetDefault={() => void changeDefault(model.value)}
            onToggle={() => void changeEnabled([model], !model.enabled)}
            onSave={onSave}
            t={t}
          />
        ))}
      </div>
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
    <details className="group/aliases rounded-xl" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
      <summary
        className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-4 py-4 text-xs niu-hover-surface focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--niu-focus-ring)] [&::-webkit-details-marker]:hidden"
        style={{ color: t.textPrimary }}
      >
        <ChevronRight
          className="h-4 w-4 shrink-0 transition-transform group-open/aliases:rotate-90"
          style={{ color: t.textSecondary }}
          aria-hidden="true"
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-semibold">Set Alias</span>
          <span className="text-[11px] font-mono" style={{ color: t.textSecondary }}>
            {enabled} of {models.length} models enabled
          </span>
        </span>
        {hasProblems && (
          <span className="inline-flex shrink-0" role="img" aria-label="Routing errors" title="Routing errors">
            <AlertCircle className="h-3.5 w-3.5" style={{ color: t.red }} aria-hidden="true" />
          </span>
        )}
      </summary>
      <div className="space-y-3 border-t p-4" style={{ borderColor: t.borderSubtle }}>
        <div className="relative max-w-md">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2"
            style={{ color: t.textMuted }}
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search models"
            placeholder="Search model IDs, aliases, and descriptions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-md py-1 pl-6 pr-2 text-[11px] font-mono placeholder:text-[color:var(--niu-text-muted)]"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary }}
          />
        </div>
        {!models.some((model) => matchesQuery(model, search)) && (
          <div
            className="rounded-lg p-2 text-center text-[11px] font-mono"
            style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
          >
            <p className="py-2">{search ? 'No matching models.' : 'No models available.'}</p>
          </div>
        )}
        {groups.map(({ provider, enabled, models }) => (
          <ModelAliasGroup key={provider.id} provider={provider} models={models} enabled={enabled} query={search} onSave={onSave} t={t} />
        ))}
      </div>
    </details>
  );
}
