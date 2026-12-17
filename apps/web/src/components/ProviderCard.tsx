import { copyTextToClipboard } from '../lib/clipboard';
import { useEffect, useId, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Loader2,
  LogIn,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Trash2,
} from 'lucide-react';
import { ProviderIcon } from '../HerdrChat';
import { errorMessage, HubHttpError, hubFetch } from '../api';
import { allProviderModels, displayModelName, isModelSentinel } from '../lib/providers';
import type { ThemeTokens } from '../theme';
import type { ProviderConfig, ProviderEntry } from '../types';

export interface ProviderCardProps {
  provider: ProviderEntry;
  checking?: boolean;
  fetching?: boolean;
  installing?: boolean;
  fetchError?: string | null;
  onToggleEnabled: (enabled: boolean) => Promise<void>;
  onUpdate: (patch: Partial<ProviderConfig>) => Promise<void>;
  onDelete?: () => Promise<void>;
  onFetchModels: () => Promise<void>;
  onInstallDep?: (depId: string) => Promise<void>;
  onSignIn?: () => void;
  t: ThemeTokens;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'not fetched yet';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 15) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h ago`;
}

export function ProviderCard({
  provider,
  checking = false,
  fetching = false,
  installing = false,
  fetchError = null,
  onToggleEnabled,
  onUpdate,
  onDelete,
  onFetchModels,
  onInstallDep,
  onSignIn,
  t,
}: ProviderCardProps) {
  const [modelsOpen, setModelsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [copiedHint, setCopiedHint] = useState(false);

  // Editable config draft
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl || '');
  const [command, setCommand] = useState(provider.command || '');
  const [modelsCmd, setModelsCmd] = useState(provider.modelsCmd || '');
  const [defaultModel, setDefaultModel] = useState(provider.defaultModel || '');
  const [allowInWorkDomain, setAllowInWorkDomain] = useState(provider.allowInWorkDomain);
  const [latestOnly, setLatestOnly] = useState(provider.latestOnly ?? false);
  const [savingLatestOnly, setSavingLatestOnly] = useState(false);
  const [latestOnlyError, setLatestOnlyError] = useState<string>();
  const [savingConfig, setSavingConfig] = useState(false);
  const defaultModelId = useId();
  const latestOnlyId = useId();
  const latestOnlyDisabled = !provider.supportsLatestOnly || savingLatestOnly || fetching;

  useEffect(() => {
    setBaseUrl(provider.baseUrl || '');
    setCommand(provider.command || '');
    setModelsCmd(provider.modelsCmd || '');
    setDefaultModel(provider.defaultModel || '');
    setAllowInWorkDomain(provider.allowInWorkDomain);
  }, [provider.baseUrl, provider.command, provider.modelsCmd, provider.defaultModel, provider.allowInWorkDomain]);

  useEffect(() => {
    setLatestOnly(provider.latestOnly ?? false);
  }, [provider.latestOnly]);

  const status = provider.status;
  const models = allProviderModels(provider);
  const canEditDefaultModel = !models.some((model) =>
    !isModelSentinel(model.value) && (provider.modelsSource === 'live' || model.value !== provider.defaultModel),
  );
  const filteredModels = modelQuery.trim()
    ? models.filter(
        (m) =>
          m.value.toLowerCase().includes(modelQuery.trim().toLowerCase()) ||
          m.label.toLowerCase().includes(modelQuery.trim().toLowerCase())
      )
    : models;

  const isHttp = provider.transport === 'ollama-http' || provider.transport === 'openai-http';

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const nextDefault = defaultModel.trim();
      await onUpdate({
        baseUrl: isHttp ? baseUrl.trim() : undefined,
        command: command.trim() || undefined,
        modelsCmd: modelsCmd.trim() || undefined,
        ...(canEditDefaultModel && nextDefault && nextDefault !== provider.defaultModel ? { defaultModel: nextDefault } : {}),
        allowInWorkDomain,
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleFetchClick = async () => {
    await onFetchModels();
    setModelsOpen(true);
  };

  const handleLatestOnlyChange = async (enabled: boolean) => {
    setSavingLatestOnly(true);
    setLatestOnlyError(undefined);
    try {
      await hubFetch(`/api/providers/${encodeURIComponent(provider.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ latestOnly: enabled }),
      });
      setLatestOnly(enabled);
      await onFetchModels();
    } catch (err) {
      setLatestOnlyError(err instanceof HubHttpError && err.code === 'latest-only-unsupported'
        ? provider.supportsLatestOnlyReason ?? 'Latest-version filtering is unavailable for this provider.'
        : errorMessage(err));
    } finally {
      setSavingLatestOnly(false);
    }
  };

  return (
    <div
      className="rounded-xl p-3.5 transition-colors"
      style={{
        backgroundColor: t.bgChrome,
        border: `1px solid ${provider.enabled ? t.border : t.borderSubtle}`,
      }}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-3">
        <div
          className="flex items-start gap-2.5 min-w-0 flex-1"
          style={{ opacity: provider.enabled ? 1 : 0.72 }}
        >
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
            style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}` }}
          >
            <ProviderIcon provider={provider.id} model={provider.defaultModel} size={16} t={t} />
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[13px]" style={{ color: t.textPrimary }}>
                {provider.name}
              </span>
              {!provider.builtIn && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                  style={{ backgroundColor: `${t.cyan}18`, color: t.cyan, border: `1px solid ${t.cyan}44` }}
                >
                  custom
                </span>
              )}

              {/* Runtime status pill */}
              {checking && !status ? (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono"
                  style={{ backgroundColor: t.bgElevated, color: t.textMuted }}
                >
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  Checking…
                </span>
              ) : status ? (
                <>
                  {isHttp && status.endpointReachable ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{
                        backgroundColor: `${t.green}20`,
                        color: t.green,
                        border: `1px solid ${t.green}44`,
                      }}
                    >
                      Reachable
                    </span>
                  ) : status.installed ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono truncate max-w-[190px]"
                      style={{
                        backgroundColor: `${t.green}20`,
                        color: t.green,
                        border: `1px solid ${t.green}44`,
                      }}
                      title={status.version || 'Installed'}
                    >
                      Installed{status.version ? ` · ${status.version.slice(0, 24)}` : ''}
                    </span>
                  ) : (
                    <span
                      title={status.error ?? undefined}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{
                        backgroundColor: provider.enabled ? `${t.red}18` : t.bgElevated,
                        color: provider.enabled ? t.red : t.textMuted,
                        border: `1px solid ${provider.enabled ? `${t.red}55` : t.borderSubtle}`,
                      }}
                    >
                      {!isHttp ? 'Not installed' : status.error?.startsWith('API key') ? status.error.split(':')[0].replace(/ \(.*/, '') : 'Unreachable'}
                    </span>
                  )}

                  {/* Auth status pill */}
                  {status.installed && status.authOk === true && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{
                        backgroundColor: `${t.green}20`,
                        color: t.green,
                        border: `1px solid ${t.green}44`,
                      }}
                    >
                      Signed in
                    </span>
                  )}
                  {status.installed && status.authOk === false && (
                    <button
                      type="button"
                      onClick={() => setConfigOpen(true)}
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer hover:opacity-90"
                      style={{
                        backgroundColor: `${t.yellow}20`,
                        color: t.yellow,
                        border: `1px solid ${t.yellow}44`,
                      }}
                      title={status.authHint || 'Authentication required — click for instructions'}
                    >
                      Not signed in
                    </button>
                  )}
                </>
              ) : null}
            </div>

            {/* Metadata subtitle */}
            <div className="text-[11px] font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5" style={{ color: t.textMuted }}>
              <span>{provider.id}</span>
              <span>·</span>
              <span>
                {models.length} models ({provider.modelsSource})
              </span>
              {provider.modelsFetchedAt && (
                <>
                  <span>·</span>
                  <span>{formatRelativeTime(provider.modelsFetchedAt)}</span>
                </>
              )}
              {isHttp && provider.baseUrl && (
                <>
                  <span>·</span>
                  <span className="truncate max-w-[240px]" title={provider.baseUrl}>
                    {provider.baseUrl}
                  </span>
                </>
              )}
            </div>

            {/* Action bar */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                disabled={fetching || savingLatestOnly}
                onClick={() => void handleFetchClick()}
                className="px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                style={{
                  backgroundColor: `${t.cyan}18`,
                  color: t.cyan,
                  border: `1px solid ${t.cyan}40`,
                }}
              >
                <RefreshCw className={`w-3 h-3 ${fetching ? 'animate-spin' : ''}`} />
                {fetching ? 'Fetching…' : 'Fetch models'}
              </button>

              <button
                type="button"
                aria-expanded={modelsOpen}
                onClick={() => setModelsOpen((o) => !o)}
                className="px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1 niu-hover-surface"
                style={{
                  backgroundColor: modelsOpen ? t.bgElevated : 'transparent',
                  color: t.textSecondary,
                  border: `1px solid ${t.borderSubtle}`,
                }}
              >
                Models ({models.length})
                {modelsOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>

              <button
                type="button"
                aria-expanded={configOpen}
                onClick={() => setConfigOpen((o) => !o)}
                className="px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1 niu-hover-surface"
                style={{
                  backgroundColor: configOpen ? t.bgElevated : 'transparent',
                  color: t.textSecondary,
                  border: `1px solid ${t.borderSubtle}`,
                }}
              >
                <Settings2 className="w-3 h-3" />
                Configure
                {configOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>

              {status?.canLogin && onSignIn && (
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1 niu-hover-surface"
                  style={{
                    backgroundColor: status.authOk === false ? `${t.yellow}20` : 'transparent',
                    color: status.authOk === false ? t.yellow : t.textSecondary,
                    border: `1px solid ${status.authOk === false ? `${t.yellow}44` : t.borderSubtle}`,
                  }}
                >
                  <LogIn className="w-3 h-3" />
                  {status.authOk === true ? 'Sign in again' : 'Sign in'}
                </button>
              )}

              {status && !status.installed && status.canInstall && provider.depId && onInstallDep && (
                <button
                  type="button"
                  disabled={installing}
                  onClick={() => void onInstallDep(provider.depId!)}
                  className="px-2 py-1 rounded-md text-[11px] font-mono inline-flex items-center gap-1 disabled:opacity-50"
                  style={{
                    backgroundColor: `${t.blue}20`,
                    color: t.blue,
                    border: `1px solid ${t.blue}44`,
                  }}
                >
                  {installing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                  {installing ? 'Installing…' : 'Install CLI'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right controls: custom delete + enable switch */}
        <div className="flex items-center gap-2 shrink-0">
          {!provider.builtIn && onDelete && (
            <button
              type="button"
              onClick={() => void onDelete()}
              className="p-1.5 rounded-lg niu-hover-surface"
              style={{ color: t.red }}
              title={`Delete custom provider ${provider.name}`}
              aria-label={`Delete ${provider.name}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={provider.enabled}
            aria-label={`Enable ${provider.name}`}
            onClick={() => void onToggleEnabled(!provider.enabled)}
            className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer"
            style={{
              backgroundColor: provider.enabled ? t.green : t.bgElevated,
              border: `1px solid ${provider.enabled ? t.green : t.border}`,
            }}
          >
            <span
              className="inline-block h-3.5 w-3.5 rounded-full transition-transform"
              style={{
                backgroundColor: '#fff',
                transform: provider.enabled ? 'translateX(17px)' : 'translateX(2px)',
              }}
            />
          </button>
        </div>
      </div>

      {/* Collapsible Models / Agents drawer */}
      {modelsOpen && (
        <div
          className="mt-3 pt-3 space-y-2"
          style={{ borderTop: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold" style={{ color: t.textSecondary }}>
              Available Models &amp; Agents{' '}
              <span className="font-normal font-mono" style={{ color: t.textMuted }}>
                ({provider.modelsSource})
              </span>
            </span>
            {models.length > 5 && (
              <div className="relative w-44">
                <Search
                  className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: t.textMuted }}
                />
                <input
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                  placeholder="Filter models…"
                  className="w-full rounded-md pl-6 pr-2 py-1 text-[11px] font-mono outline-none"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary }}
                />
              </div>
            )}
          </div>

          <p className="text-[11px]" style={{ color: t.textMuted }}>
            Manage in Agent Routing
          </p>

          {fetchError && (
            <div
              className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
              style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}44`, color: t.red }}
            >
              <span className="flex items-center gap-1.5 min-w-0 truncate">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{fetchError} (showing fallback presets)</span>
              </span>
              <button
                type="button"
                onClick={() => void onFetchModels()}
                className="underline shrink-0 font-semibold"
              >
                Retry
              </button>
            </div>
          )}

          <div
            className="max-h-44 overflow-y-auto rounded-lg p-2 space-y-1 font-mono text-[11px]"
            style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}` }}
          >
            {filteredModels.length === 0 ? (
              <div className="py-2 text-center" style={{ color: t.textMuted }}>
                No matching models.
              </div>
            ) : (
              filteredModels.map((m) => (
                <div
                  key={m.value}
                  className="flex items-center gap-2 px-2 py-1"
                  title={m.description ?? m.value}
                >
                  <span className="truncate min-w-0" style={{ color: t.textPrimary }}>
                    {displayModelName(m.value)}
                  </span>
                  {m.label && m.label !== m.value && (
                    <span className="truncate min-w-0 text-[10.5px]" style={{ color: t.textMuted }}>
                      {m.label}
                    </span>
                  )}
                  {m.kind === 'agent' && (
                    <span className="px-1 rounded text-[9.5px]" style={{ backgroundColor: `${t.purple}22`, color: t.purple }}>
                      agent
                    </span>
                  )}
                  {m.value === provider.defaultModel && (
                    <Star
                      className="w-3.5 h-3.5 shrink-0 ml-auto"
                      aria-label="Default model"
                      style={{ color: t.blue }}
                      fill="currentColor"
                    />
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Collapsible Configure / Auth drawer */}
      {configOpen && (
        <form
          onSubmit={(e) => void handleSaveConfig(e)}
          className="mt-3 pt-3 space-y-2.5 text-[11.5px]"
          style={{ borderTop: `1px solid ${t.borderSubtle}` }}
        >
          {status?.authHint && (
            <div
              className="rounded-lg p-2.5 flex items-start justify-between gap-2 text-[11px]"
              style={{
                backgroundColor: status.authOk === false ? `${t.yellow}18` : t.bgMain,
                border: `1px solid ${status.authOk === false ? `${t.yellow}44` : t.borderSubtle}`,
                color: status.authOk === false ? t.yellow : t.textSecondary,
              }}
            >
              <div className="min-w-0">
                <div className="font-semibold mb-0.5">Authentication Hint</div>
                <div className="font-mono break-words">{status.authHint}</div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!(await copyTextToClipboard(status.authHint || ''))) return;
                  setCopiedHint(true);
                  window.setTimeout(() => setCopiedHint(false), 1500);
                }}
                className="p-1 rounded niu-hover-surface shrink-0"
                title="Copy auth hint"
              >
                {copiedHint ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {isHttp && (
              <div className="space-y-1">
                <label className="block text-[10.5px] font-medium" style={{ color: t.textSecondary }}>
                  Base URL
                </label>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://127.0.0.1:11434"
                  className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-[10.5px] font-medium" style={{ color: t.textSecondary }}>
                CLI Command
              </label>
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={provider.id}
                className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor={defaultModelId} className="block text-[10.5px] font-medium" style={{ color: t.textSecondary }}>
                Default Model
              </label>
              <input
                id={defaultModelId}
                value={canEditDefaultModel ? defaultModel : provider.defaultModel}
                readOnly={!canEditDefaultModel}
                aria-describedby={canEditDefaultModel ? undefined : `${defaultModelId}-hint`}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
              />
              {!canEditDefaultModel && (
                <p id={`${defaultModelId}-hint`} className="text-[10.5px]" style={{ color: t.textMuted }}>
                  Change in Agent Routing &gt; Set Alias
                </p>
              )}
            </div>

            {!isHttp && (
              <div className="space-y-1">
                <label className="block text-[10.5px] font-medium" style={{ color: t.textSecondary }}>
                  Model List Command (optional)
                </label>
                <input
                  value={modelsCmd}
                  onChange={(e) => setModelsCmd(e.target.value)}
                  placeholder="e.g. agy models"
                  className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
              </div>
            )}
          </div>

          <div className="space-y-1 pt-1">
            <label className={`flex items-start gap-2 ${latestOnlyDisabled ? '' : 'cursor-pointer'}`}>
              <input
                type="checkbox"
                role="switch"
                checked={latestOnly}
                disabled={latestOnlyDisabled}
                aria-busy={savingLatestOnly}
                aria-labelledby={latestOnlyId}
                aria-describedby={`${latestOnlyId}-hint${latestOnlyError ? ` ${latestOnlyId}-error` : ''}`}
                onChange={(e) => void handleLatestOnlyChange(e.target.checked)}
                className="disabled:opacity-50"
              />
              <span>
                <span id={latestOnlyId} className="block" style={{ color: provider.supportsLatestOnly ? t.textSecondary : t.textMuted }}>
                  Fetch only latest version of each model
                </span>
                <span id={`${latestOnlyId}-hint`} className="block text-[10.5px]" style={{ color: t.textMuted }}>
                  {provider.supportsLatestOnly
                    ? "Hide older versions of the same model family. Models whose family can't be determined stay visible."
                    : provider.supportsLatestOnlyReason}
                </span>
              </span>
            </label>
            {latestOnlyError && (
              <p id={`${latestOnlyId}-error`} role="alert" className="text-[10.5px]" style={{ color: t.red }}>
                {latestOnlyError}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer text-[11px]" style={{ color: t.textSecondary }}>
              <input
                type="checkbox"
                checked={allowInWorkDomain}
                onChange={(e) => setAllowInWorkDomain(e.target.checked)}
              />
              Allow in WORK domain
            </label>
            <button
              type="submit"
              disabled={savingConfig}
              className="px-3 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: t.blue, color: '#fff' }}
            >
              {savingConfig && <Loader2 className="w-3 h-3 animate-spin" />}
              Save Changes
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
