import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { NewProviderInput, ProviderConfig, ProviderEntry, RouteTarget } from '../types';
import { ProviderCard } from './ProviderCard';
import { ProviderLoginDialog } from './ProviderLoginDialog';
import { RegisterProviderForm } from './RegisterProviderForm';

export interface ProvidersManagerProps {
  mode: 'settings' | 'onboarding';
  providers: ProviderEntry[];
  checkingAll: boolean;
  fetchingAll: boolean;
  fetchingById: Record<string, boolean>;
  fetchErrorById: Record<string, string | null>;
  installingById: Record<string, boolean>;
  defaultLead?: RouteTarget;
  onToggleEnabled: (id: string, enabled: boolean) => Promise<void>;
  onUpdateProvider: (id: string, patch: Partial<ProviderConfig>) => Promise<void>;
  onRegisterProvider: (input: NewProviderInput) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onRecheckAll: () => Promise<void>;
  onFetchModels: (id: string) => Promise<void>;
  onFetchAllModels: () => Promise<void>;
  onInstallDep: (depId: string) => Promise<void>;
  onProvidersChange?: (providers: ProviderEntry[]) => void;
  onOpenOnboarding?: () => void;
  t: ThemeTokens;
}

export function ProvidersManager({
  mode,
  providers,
  checkingAll,
  fetchingAll,
  fetchingById,
  fetchErrorById,
  installingById,
  defaultLead,
  onToggleEnabled,
  onUpdateProvider,
  onRegisterProvider,
  onDeleteProvider,
  onRecheckAll,
  onFetchModels,
  onFetchAllModels,
  onInstallDep,
  onProvidersChange,
  onOpenOnboarding,
  t,
}: ProvidersManagerProps) {
  const [showRegister, setShowRegister] = useState(false);
  const [signInProvider, setSignInProvider] = useState<ProviderEntry | null>(null);
  const [providersOverride, setProvidersOverride] = useState<ProviderEntry[] | null>(null);

  useEffect(() => {
    setProvidersOverride(null);
  }, [providers]);

  const activeProviders = providersOverride ?? providers;

  const applyProvidersUpdate = (next: ProviderEntry[]) => {
    if (onProvidersChange) {
      onProvidersChange(next);
    } else {
      setProvidersOverride(next);
      void onRecheckAll();
    }
  };

  const handleSaveApiKey = async (id: string, apiKey: string) => {
    const res = await hubFetch<{ provider: ProviderEntry; providers: ProviderEntry[] }>(
      `/api/providers/${encodeURIComponent(id)}/secret`,
      { method: 'PUT', body: JSON.stringify({ apiKey }) },
    );
    applyProvidersUpdate(res.providers);
  };

  const handleClearApiKey = async (id: string) => {
    const res = await hubFetch<{ provider: ProviderEntry; providers: ProviderEntry[] }>(
      `/api/providers/${encodeURIComponent(id)}/secret`,
      { method: 'DELETE' },
    );
    applyProvidersUpdate(res.providers);
  };

  const enabledCount = activeProviders.filter((p) => p.enabled).length;
  const readyCount = activeProviders.filter((p) => p.status?.ready).length;
  const authNeededCount = activeProviders.filter(
    (p) => (p.status?.installed && p.status.authOk === false) || (p.apiKey?.required && !p.apiKey.configured),
  ).length;

  const leadProviderDisabled =
    mode === 'settings' &&
    defaultLead &&
    activeProviders.some((p) => p.id === defaultLead.provider && !p.enabled);

  return (
    <div className="space-y-3.5">
      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checkingAll}
            onClick={() => void onRecheckAll()}
            className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            style={{
              backgroundColor: t.bgElevated,
              color: t.textPrimary,
              border: `1px solid ${t.borderSubtle}`,
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`} style={{ color: t.cyan }} />
            {checkingAll ? 'Checking…' : 'Recheck Status'}
          </button>

          <button
            type="button"
            disabled={fetchingAll || enabledCount === 0}
            onClick={() => void onFetchAllModels()}
            className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            style={{
              backgroundColor: `${t.cyan}18`,
              color: t.cyan,
              border: `1px solid ${t.cyan}40`,
            }}
          >
            <Sparkles className={`w-3.5 h-3.5 ${fetchingAll ? 'animate-spin' : ''}`} />
            {fetchingAll ? 'Fetching All…' : 'Fetch All Models'}
          </button>

          <button
            type="button"
            onClick={() => setShowRegister((s) => !s)}
            className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors"
            style={{
              backgroundColor: showRegister ? `${t.blue}22` : t.bgElevated,
              color: showRegister ? t.blue : t.textPrimary,
              border: `1px solid ${showRegister ? `${t.blue}55` : t.borderSubtle}`,
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            Register Provider
          </button>
        </div>

        {mode === 'settings' && onOpenOnboarding && (
          <button
            type="button"
            onClick={onOpenOnboarding}
            className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors"
            style={{
              backgroundColor: `${t.purple}1c`,
              color: t.purple,
              border: `1px solid ${t.purple}44`,
            }}
          >
            <Wand2 className="w-3.5 h-3.5" />
            Setup Wizard
          </button>
        )}
      </div>

      {/* Compact Summary Strip */}
      <div
        className="rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span style={{ color: t.textPrimary }}>
            <strong>{enabledCount}</strong> / {activeProviders.length} enabled
          </span>
          <span style={{ color: t.textMuted }}>·</span>
          <span style={{ color: readyCount > 0 ? t.green : t.yellow }}>
            {readyCount} ready
          </span>
          {authNeededCount > 0 && (
            <>
              <span style={{ color: t.textMuted }}>·</span>
              <span style={{ color: t.yellow }}>{authNeededCount} auth needed</span>
            </>
          )}
        </div>
        {defaultLead && (
          <div className="text-[11px] truncate" style={{ color: t.textSecondary }}>
            Main Lead:{' '}
            <span style={{ color: t.textPrimary }}>
              {defaultLead.provider}/{defaultLead.model}
            </span>
          </div>
        )}
      </div>

      {/* Warning banners */}
      {mode === 'onboarding' && !checkingAll && readyCount === 0 && (
        <div
          className="rounded-xl px-3.5 py-2.5 flex items-start gap-2 text-[11.5px]"
          style={{
            backgroundColor: `${t.yellow}18`,
            border: `1px solid ${t.yellow}44`,
            color: t.yellow,
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            No AI CLIs or HTTP endpoints were detected yet. You can install a CLI below, configure a remote Ollama URL, or skip to explore the workspace.
          </span>
        </div>
      )}

      {leadProviderDisabled && defaultLead && (
        <div
          className="rounded-xl px-3.5 py-2.5 flex items-start gap-2 text-[11.5px]"
          style={{
            backgroundColor: `${t.yellow}18`,
            border: `1px solid ${t.yellow}44`,
            color: t.yellow,
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Your default Main Lead provider (<strong>{defaultLead.provider}</strong>) is currently disabled. Re-enable it or switch your Main Lead in the Routing tab.
          </span>
        </div>
      )}

      {/* Inline Register Form */}
      {showRegister && (
        <RegisterProviderForm
          onRegister={onRegisterProvider}
          onProvidersUpdated={applyProvidersUpdate}
          onCancel={() => setShowRegister(false)}
          t={t}
        />
      )}

      {/* Provider Cards */}
      <div className="space-y-2.5">
        {activeProviders.map((p) => (
          <ProviderCard
            key={p.id}
            provider={p}
            checking={checkingAll}
            fetching={Boolean(fetchingById[p.id] || fetchingAll)}
            installing={Boolean(p.depId && installingById[p.depId])}
            fetchError={fetchErrorById[p.id] || null}
            onToggleEnabled={(enabled) => onToggleEnabled(p.id, enabled)}
            onUpdate={(patch) => onUpdateProvider(p.id, patch)}
            onDelete={!p.builtIn ? () => onDeleteProvider(p.id) : undefined}
            onFetchModels={() => onFetchModels(p.id)}
            onSaveApiKey={(apiKey) => handleSaveApiKey(p.id, apiKey)}
            onClearApiKey={() => handleClearApiKey(p.id)}
            onInstallDep={onInstallDep}
            // Onboarding is itself a modal that would trap focus and take Esc from the terminal.
            onSignIn={mode === 'settings' ? () => setSignInProvider(p) : undefined}
            t={t}
          />
        ))}
      </div>

      {signInProvider && (
        <ProviderLoginDialog
          provider={signInProvider}
          onClose={() => {
            setSignInProvider(null);
            void onRecheckAll();
          }}
          t={t}
        />
      )}
    </div>
  );
}
