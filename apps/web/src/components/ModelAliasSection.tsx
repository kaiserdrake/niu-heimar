import { Fragment, useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { AlertCircle, ChevronRight, Loader2, Search, Star, Trash2 } from 'lucide-react';
import { errorMessage, HubHttpError } from '../api';
import { ProviderIcon } from '../HerdrChat';
import { isModelSentinel, supportedModelEfforts } from '../lib/providers';
import { resolveCatalogTarget, type ModelCatalog } from '../lib/routingTable';
import type { ThemeTokens } from '../theme';
import type { ModelVariant, ProviderEntry, ProviderPatch, RoutingModelInfo } from '../types';

type SaveProviderModels = (provider: string, patch: Pick<ProviderPatch, 'defaultModel' | 'defaultEffort' | 'modelPrefs' | 'variants'>) => Promise<void>;

function preferenceError(err: unknown): string {
  if (err instanceof HubHttpError) {
    switch (err.code ?? err.message) {
      case 'alias-conflict': return err.conflictWith ? `Alias is already in use by ${err.conflictWith}.` : 'Alias is already in use.';
      case 'variant-conflict': return 'This model already has a variant at that effort.';
      case 'invalid-effort': return 'Choose an effort supported by this model.';
      case 'invalid-variants': return 'The variant could not be saved for this model.';
      case 'invalid-alias': return 'Use 1–40 letters, numbers, periods, underscores, or hyphens.';
      case 'invalid-usage': return 'Use up to 300 characters for usage.';
    }
  }
  return errorMessage(err);
}

function matchesQuery(model: RoutingModelInfo, query: string): boolean {
  return [model.value, model.alias, model.description, model.usage, model.effort]
    .some((text) => text?.toLowerCase().includes(query)) ||
    Boolean(model.variants?.some((variant) => [variant.alias, variant.usage, variant.effort]
      .some((text) => text?.toLowerCase().includes(query))));
}

const modelRowGrid = 'grid-cols-[minmax(0,1fr)_2.25rem_1.5rem] gap-x-2 gap-y-1 px-2 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)_minmax(0,1.5fr)_minmax(5.5rem,0.65fr)_2.75rem_2.75rem] @2xl:gap-x-3';
const aliasCell = 'col-start-1 col-end-4 row-start-2 min-w-0 @2xl:col-start-2 @2xl:col-end-3 @2xl:row-start-1';
const usageCell = 'col-start-1 col-end-4 row-start-3 min-w-0 @2xl:col-start-3 @2xl:col-end-4 @2xl:row-start-1';
const effortCell = 'col-start-1 col-end-4 row-start-4 min-w-0 @2xl:col-start-4 @2xl:col-end-5 @2xl:row-start-1';
const usageText = 'text-[10.5px] leading-tight';
const effortPattern = /^[a-z][a-z0-9_-]{0,39}$/;

function InlineError({ message, t }: { message?: string; t: ThemeTokens }) {
  return message && <p role="alert" className="mt-1 break-words text-[11px]" style={{ color: t.red }}>{message}</p>;
}

interface ModelAliasSectionProps {
  providers: ProviderEntry[];
  catalog: ModelCatalog;
  hasProblems: boolean;
  onSave: SaveProviderModels;
  t: ThemeTokens;
}

function ModelPreferenceField({ field, model, providerId, variant, onSave, disabled, t }: {
  field: 'alias' | 'usage' | 'effort';
  model: RoutingModelInfo;
  providerId: string;
  variant?: ModelVariant;
  onSave: SaveProviderModels;
  disabled?: boolean;
  t: ThemeTokens;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [editingUsage, setEditingUsage] = useState(false);
  const restoreUsageFocus = useRef(false);
  const errorId = useId();
  const inFlight = useRef(false);
  const saved = (variant ?? model)[field] ?? '';

  const save = useCallback(async () => {
    if (draft === undefined || inFlight.current) return;
    const value = draft.trim();
    if (value === saved) {
      setDraft(undefined);
      return;
    }
    if (field === 'alias' && (variant || value) && !/^[A-Za-z0-9._-]{1,40}$/.test(value) &&
        (variant || value.toLowerCase() !== model.value.toLowerCase())) {
      setError('Use up to 40 letters, numbers, periods, underscores, or hyphens.');
      return;
    }
    if (field === 'usage' && value.length > 300) {
      setError('Use up to 300 characters.');
      return;
    }
    if (field === 'effort' && (variant || value) && !effortPattern.test(value)) {
      setError('Start with a lowercase letter and use up to 40 lowercase letters, numbers, underscores, or hyphens.');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await onSave(providerId, variant
        ? { variants: { [variant.id]: { [field]: value } } }
        : { modelPrefs: { [model.value]: { [field]: value } } });
      setDraft((current) => current === draft ? undefined : current);
    } catch (err) {
      setError(preferenceError(err));
      if (!variant) setDraft((current) => current === draft ? undefined : current);
    } finally {
      setSaving(false);
      inFlight.current = false;
    }
  }, [draft, field, model.value, onSave, providerId, saved, variant]);

  useEffect(() => {
    if (draft === undefined || saving || variant || field === 'effort') return;
    const timer = window.setTimeout(() => void save(), 600);
    return () => window.clearTimeout(timer);
  }, [draft, field, save, saving, variant]);

  const label = field === 'alias' ? 'Alias' : field === 'effort' ? 'Effort' : 'Recommended Usage';
  const props = {
    'aria-label': `${label} for ${providerId}/${model.value}${variant ? `@${variant.effort}` : ''}`,
    'aria-invalid': Boolean(error),
    'aria-busy': saving,
    'aria-describedby': error ? errorId : undefined,
    value: draft ?? saved,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setDraft(e.target.value);
      setError(undefined);
    },
    onBlur: () => void save(),
    style: { backgroundColor: t.bgMain, border: `1px solid ${error ? t.red : t.border}`, color: t.textPrimary },
  };
  const inputClass = 'block w-full rounded-lg px-2 py-1.5 text-[11.5px] placeholder:text-[color:var(--niu-text-muted)]';

  return (
    <>
      {field !== 'alias' && <div className="mb-1 text-[11px] @2xl:hidden" style={{ color: t.textMuted }}>{label}</div>}
      {field !== 'usage' ? (
        <input
          {...props}
          placeholder={field === 'alias' ? model.label : 'Default'}
          disabled={disabled}
          maxLength={field === 'effort' ? 40 : undefined}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          className={`${inputClass} font-mono disabled:opacity-50`}
        />
      ) : editingUsage || draft !== undefined ? (
        <textarea
          {...props}
          autoFocus
          rows={1}
          placeholder="Add recommended usage"
          onFocus={() => setEditingUsage(true)}
          onBlur={() => {
            setEditingUsage(false);
            if (!restoreUsageFocus.current) void save();
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            restoreUsageFocus.current = true;
            setDraft(undefined);
            setError(undefined);
            setEditingUsage(false);
          }}
          className={`block w-full resize-none rounded-lg px-2 py-1.5 [field-sizing:content] placeholder:text-[color:var(--niu-text-muted)] ${usageText}`}
        />
      ) : (
        <button
          type="button"
          ref={(button) => {
            if (button && restoreUsageFocus.current) {
              restoreUsageFocus.current = false;
              button.focus();
            }
          }}
          aria-label={`${saved ? 'Edit' : 'Add'} ${props['aria-label']}${saved ? `. ${saved}` : ''}`}
          aria-busy={saving}
          aria-describedby={error ? errorId : undefined}
          onClick={() => setEditingUsage(true)}
          className={`block w-full cursor-text whitespace-pre-wrap rounded py-1.5 text-left [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--niu-focus-ring)] ${usageText}`}
          style={{ color: saved ? t.textSecondary : t.textMuted }}
        >
          {saved || 'Add recommended usage'}
        </button>
      )}
      {error && (
        <p id={errorId} role="alert" className="mt-1 flex items-start gap-1.5 text-[11px]" style={{ color: t.red }}>
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}
    </>
  );
}

function EffortSelect({ label, value, levels, base, disabled, onChange, t }: {
  label: string;
  value: string;
  levels: string[];
  base?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  t: ThemeTokens;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg px-2 py-1.5 text-[11.5px] disabled:opacity-50"
      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
    >
      {base && <option value="">Default</option>}
      {value && !levels.includes(value) && <option value={value} disabled>{value} (unavailable)</option>}
      {levels.map((level) => <option key={level} value={level}>{level}</option>)}
    </select>
  );
}

function NewVariantRow({ model, levels, providerId, onSave, onClose, t }: {
  model: RoutingModelInfo;
  levels?: string[];
  providerId: string;
  onSave: SaveProviderModels;
  onClose: () => void;
  t: ThemeTokens;
}) {
  const [id] = useState(() => `variant-${Array.from(crypto.getRandomValues(new Uint32Array(2)), (value) => value.toString(36)).join('-')}`);
  const [alias, setAlias] = useState('');
  const [usage, setUsage] = useState('');
  const [effort, setEffort] = useState(() =>
    levels?.find((level) => !model.variants?.some((variant) => variant.effort === level)) ?? levels?.[0] ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const fieldClass = 'w-full rounded-lg px-2 py-1.5 text-[11.5px]';
  const style = { backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary };
  const canSave = !saving && Boolean(alias.trim()) && (levels?.includes(effort) ?? effortPattern.test(effort));

  return (
    <form
      className={`${modelRowGrid} grid items-start rounded-md py-1 niu-hover-surface`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!canSave) return;
        setSaving(true);
        setError(undefined);
        try {
          await onSave(providerId, { variants: { [id]: { model: model.value, alias: alias.trim(), usage: usage.trim(), effort } } });
          onClose();
        } catch (err) {
          setError(preferenceError(err));
          setSaving(false);
        }
      }}
    >
      <span className="col-start-1 row-start-1 pl-4 pt-1 text-[11px]" style={{ color: t.textSecondary }}>New variant</span>
      <div className={aliasCell}>
        <input required maxLength={40} aria-label={`New alias for ${model.value}`} placeholder="Variant alias" value={alias}
          onChange={(e) => setAlias(e.target.value)} className={fieldClass} style={style} />
      </div>
      <div className={usageCell}>
        <textarea rows={1} maxLength={300} aria-label="New variant usage" placeholder="Recommended Usage"
          value={usage} onChange={(e) => setUsage(e.target.value)}
          className={`w-full resize-none rounded-lg px-2 py-1.5 [field-sizing:content] ${usageText}`} style={style} />
      </div>
      <div className={effortCell}>
        {levels === undefined ? (
          <>
            <input required maxLength={40} aria-label="New variant effort" placeholder="Effort level" value={effort}
              onChange={(e) => setEffort(e.target.value)} className={fieldClass} style={style} />
            <p className="mt-0.5 text-[10px]" style={{ color: t.textMuted }}>Effort levels not confirmed</p>
          </>
        ) : (
          <EffortSelect label="New variant effort" value={effort} levels={levels} onChange={setEffort} t={t} />
        )}
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-2 text-[11px]">
        <button type="submit" disabled={!canSave}
          className="rounded-md px-2 py-1 niu-hover-surface disabled:opacity-50" style={style}>
          {saving ? 'Saving…' : 'Save variant'}
        </button>
        <button type="button" disabled={saving} onClick={onClose} className="rounded-md px-2 py-1 niu-hover-surface" style={{ color: t.textSecondary }}>
          Cancel
        </button>
        <InlineError message={error} t={t} />
      </div>
    </form>
  );
}

function ModelAliasRow({
  model,
  variant,
  providerId,
  levels,
  isDefault,
  protectEnabled = isDefault,
  saving,
  savingDefault,
  defaultError,
  onSetDefault,
  onToggle,
  onSave,
  t,
}: {
  model: RoutingModelInfo;
  variant?: ModelVariant;
  providerId: string;
  levels: string[] | undefined;
  isDefault: boolean;
  protectEnabled?: boolean;
  saving: boolean;
  savingDefault: boolean;
  defaultError?: string;
  onSetDefault: () => void;
  onToggle?: () => void;
  onSave: SaveProviderModels;
  t: ThemeTokens;
}) {
  const defaultErrorId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const enabled = variant?.enabled ?? model.enabled;
  const label = variant ? `${model.value}@${variant.effort}` : model.value;
  const available = model.enabled && enabled;
  const canToggle = !saving && !pending && (!protectEnabled || !enabled);
  const canStar = available && (!variant || !levels || levels.includes(variant.effort));
  const changeRow = async (patch: Parameters<SaveProviderModels>[1]) => {
    setPending(true);
    setError(undefined);
    try {
      await onSave(providerId, patch);
    } catch (err) {
      setError(preferenceError(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className={`${modelRowGrid} grid items-start rounded-md py-1 niu-hover-surface`}>
      <div className={`col-start-1 row-start-1 min-w-0 pt-1 ${variant ? 'pl-4' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono">
          <span className="min-w-0 break-all" style={{ color: t.textPrimary }}>{variant ? `@${variant.effort}` : model.value}</span>
          {isDefault ? (
            <Star
              className="w-3.5 h-3.5 shrink-0"
              role="img"
              aria-label="Default model"
              style={{ color: t.blue }}
              fill="currentColor"
            />
          ) : (
            <span className="inline-flex shrink-0" title={canStar ? `Set ${label} as default` : 'Requires an enabled model and a supported effort'}>
              <button
                type="button"
                aria-label={`Set ${label} as default`}
                aria-busy={savingDefault}
                aria-describedby={defaultError ? defaultErrorId : undefined}
                disabled={saving || pending || !canStar}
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
          {model.stale && !variant && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px]"
              style={{ backgroundColor: `${t.yellow}20`, color: t.yellow, border: `1px solid ${t.yellow}44` }}
            >
              Stale
            </span>
          )}
          {model.notLatest && !variant && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px]"
              style={{ backgroundColor: t.bgElevated, color: t.textMuted, border: `1px solid ${t.borderSubtle}` }}
            >
              Not latest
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
        {model.description && !variant && (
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
      <div className={aliasCell}>
        <ModelPreferenceField field="alias" model={model} variant={variant} providerId={providerId} onSave={onSave} t={t} />
      </div>
      <div className={usageCell}>
        <ModelPreferenceField field="usage" model={model} variant={variant} providerId={providerId} onSave={onSave} t={t} />
      </div>
      {levels?.length !== 0 && (
        <div className={effortCell}>
          {levels === undefined ? (
            <ModelPreferenceField field="effort" model={model} variant={variant} providerId={providerId}
              onSave={onSave} disabled={saving || pending} t={t} />
          ) : (
            <>
              <div className="mb-1 text-[11px] @2xl:hidden" style={{ color: t.textMuted }}>Effort</div>
              <EffortSelect
                label={`Effort for ${providerId}/${label}`}
                value={variant?.effort ?? model.effort ?? ''}
                levels={levels}
                base={!variant}
                disabled={saving || pending}
                onChange={(effort) => void changeRow(variant
                  ? { variants: { [variant.id]: { effort } } }
                  : { modelPrefs: { [model.value]: { effort } } })}
                t={t}
              />
            </>
          )}
          {!variant && model.defaultEffort && (
            <div className="mt-0.5 text-[10px]" style={{ color: t.textMuted }}>Default: {model.defaultEffort}</div>
          )}
        </div>
      )}
      <div className="col-start-2 row-start-1 flex justify-center pt-1 @2xl:col-start-5">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`Enable ${providerId}/${label}`}
          title={protectEnabled && enabled ? 'The provider default stays enabled' : variant && !model.enabled ? 'The base model is disabled' : undefined}
          disabled={!canToggle}
          onClick={variant ? () => void changeRow({ variants: { [variant.id]: { enabled: !enabled } } }) : onToggle}
          className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors enabled:cursor-pointer disabled:opacity-50"
          style={{
            backgroundColor: available ? t.green : t.bgElevated,
            border: `1px solid ${available ? t.green : t.border}`,
          }}
        >
          <span
            className="inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform"
            style={{ transform: enabled ? 'translateX(17px)' : 'translateX(2px)' }}
          />
        </button>
      </div>
      <div className="col-start-3 row-start-1 flex justify-center pt-1 @2xl:col-start-6">
        {variant && (
          <button type="button" aria-label={`Delete ${variant.alias}`} title="Delete variant" disabled={pending || saving}
            onClick={() => void changeRow({ variants: { [variant.id]: null } })}
            className="rounded p-1 niu-hover-surface disabled:opacity-50" style={{ color: t.textSecondary }}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      {error && <div className="col-span-full"><InlineError message={error} t={t} /></div>}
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
  const [defaultSave, setDefaultSave] = useState<{ key: string; error?: string }>();
  const [adding, setAdding] = useState<string[]>([]);
  const [manuallyExpanded, setManuallyExpanded] = useState(false);
  const [searchExpansion, setSearchExpansion] = useState<boolean>();
  const modelListId = useId();
  const visible = models.filter((model) => matchesQuery(model, query));
  const defaultTarget = resolveCatalogTarget(models, provider.defaultModel, provider.defaultEffort);
  const defaultValue = defaultTarget.model?.value ?? provider.defaultModel;
  const defaultEffort = defaultTarget.effort;
  const savingDefault = defaultSave !== undefined && defaultSave.error === undefined;
  const expanded = query ? searchExpansion ?? true : manuallyExpanded;
  useEffect(() => {
    if (!query) setSearchExpansion(undefined);
  }, [query]);

  const toggleExpanded = () => {
    setManuallyExpanded(!expanded);
    if (query) setSearchExpansion(!expanded);
  };

  const changeDefault = async (key: string, model: string, effort?: string) => {
    setDefaultSave({ key });
    try {
      await onSave(provider.id, effort === undefined ? { defaultModel: model } : { defaultModel: model, defaultEffort: effort });
      setDefaultSave(undefined);
    } catch (err) {
      setDefaultSave({ key, error: preferenceError(err) });
    }
  };

  const defaultProps = (model: RoutingModelInfo, variant?: ModelVariant) => {
    const key = JSON.stringify([model.value, variant?.id]);
    return {
      isDefault: model.value === defaultValue && variant?.effort === defaultEffort,
      saving: saving || savingDefault,
      savingDefault: savingDefault && defaultSave?.key === key,
      defaultError: defaultSave?.key === key ? defaultSave.error : undefined,
      onSetDefault: () => void changeDefault(key, model.value, variant?.effort),
    };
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
                Default: {defaultTarget.variant?.alias ?? (defaultEffort ? `${defaultValue}@${defaultEffort}` : defaultValue)}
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
              {next ? 'Enable all' : 'Disable all'}
            </button>
          ))}
        </div>
      </div>
      {!provider.supportsEffort && (
        <p className="text-[11px]" style={{ color: t.textMuted }}>
          {provider.supportsEffortReason ?? 'Reasoning effort is unavailable for this provider.'}
        </p>
      )}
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
      <div id={modelListId} hidden={!expanded} className="@container space-y-1 rounded-lg p-2" style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}` }}>
        <div className={`${modelRowGrid} hidden pb-1 text-[11px] @2xl:grid`} style={{ color: t.textMuted }}>
          <span>Model</span>
          <span>Alias</span>
          <span>Recommended Usage</span>
          <span>{provider.supportsEffort && 'Effort'}</span>
          <span className="text-center">Enable</span>
          <span className="text-center">Actions</span>
        </div>
        {visible.map((model) => {
          const levels = supportedModelEfforts(provider, model);
          const canAddVariant = levels?.length !== 0;
          const creating = adding.includes(model.value);
          return (
            <Fragment key={model.value}>
              <ModelAliasRow model={model} providerId={provider.id} levels={levels} {...defaultProps(model)}
                protectEnabled={model.value === defaultValue} onToggle={() => void changeEnabled([model], !model.enabled)}
                onSave={onSave} t={t} />
              {(Boolean(model.variants?.length) || canAddVariant) && (
                <div className="space-y-1">
                  {model.variants?.map((variant) => {
                    const configured = provider.variants?.find((item) => item.id === variant.id) ?? variant;
                    return (
                      <ModelAliasRow key={variant.id} model={model} variant={configured} providerId={provider.id} levels={levels}
                        {...defaultProps(model, variant)} onSave={onSave} t={t} />
                    );
                  })}
                  {canAddVariant && (creating ? (
                    <NewVariantRow model={model} levels={levels} providerId={provider.id} onSave={onSave}
                      onClose={() => setAdding((current) => current.filter((value) => value !== model.value))} t={t} />
                  ) : (
                    <div className={`${modelRowGrid} grid`}>
                      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-1 pl-2">
                        <button type="button" aria-label={`Add variant for ${model.value}`}
                          onClick={() => setAdding((current) => [...current, model.value])}
                          className="rounded-md px-2 py-1 text-[11px] niu-hover-surface" style={{ color: t.blue }}>
                          Add variant
                        </button>
                        {levels === undefined && (
                          <span className="text-[10px]" style={{ color: t.textMuted }}>Effort levels not confirmed</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

export function ModelAliasSection({ providers, catalog, hasProblems, onSave, t }: ModelAliasSectionProps) {
  const [query, setQuery] = useState('');
  const groups = providers.map((provider) => ({
    provider,
    enabled: catalog[provider.id]?.enabled ?? provider.enabled,
    models: (catalog[provider.id]?.models ?? []).filter((model) => !model.variantId && !isModelSentinel(model.value)),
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
            placeholder="Search models, aliases, effort, or usage"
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
