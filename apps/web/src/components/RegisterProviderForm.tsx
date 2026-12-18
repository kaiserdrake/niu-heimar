import { useState } from 'react';
import { AlertCircle, Loader2, Plus, X } from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { NewProviderInput, ProviderEntry, ProviderTransport } from '../types';

export interface RegisterProviderFormProps {
  onRegister: (input: NewProviderInput) => Promise<void>;
  onProvidersUpdated?: (providers: ProviderEntry[]) => void;
  onCancel: () => void;
  t: ThemeTokens;
}

export function RegisterProviderForm({ onRegister, onProvidersUpdated, onCancel, t }: RegisterProviderFormProps) {
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [transport, setTransport] = useState<ProviderTransport>('ollama-http');
  const [command, setCommand] = useState('');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434');
  const [apiKey, setApiKey] = useState('');
  const [modelsCmd, setModelsCmd] = useState('');
  const [defaultModel, setDefaultModel] = useState('default');
  const [allowInWorkDomain, setAllowInWorkDomain] = useState(true);
  const [registeredProviderId, setRegisteredProviderId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registrationLocked = busy || registeredProviderId !== null;

  const handleNameChange = (val: string) => {
    setName(val);
    if (!idTouched) {
      const slug = val
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
      setId(slug);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const normalizedId = registeredProviderId ?? id.trim().toLowerCase();
      if (registeredProviderId === null) {
        await onRegister({
          id: normalizedId,
          name: name.trim(),
          transport,
          command: transport === 'cli' ? command.trim() : undefined,
          baseUrl: transport !== 'cli' ? baseUrl.trim() : undefined,
          modelsCmd: transport === 'cli' && modelsCmd.trim() ? modelsCmd.trim() : undefined,
          defaultModel: defaultModel.trim() || 'default',
          allowInWorkDomain,
        });
        setRegisteredProviderId(normalizedId);
      }
      const trimmedKey = apiKey.trim();
      if (transport !== 'cli' && trimmedKey) {
        try {
          const res = await hubFetch<{ provider: ProviderEntry; providers: ProviderEntry[] }>(
            `/api/providers/${encodeURIComponent(normalizedId)}/secret`,
            { method: 'PUT', body: JSON.stringify({ apiKey: trimmedKey }) },
          );
          onProvidersUpdated?.(res.providers);
        } catch (secretErr) {
          setError(`Provider registered, but saving API key failed: ${errorMessage(secretErr)}`);
          return;
        }
      }
      onCancel();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-xl p-4 space-y-3 text-xs"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold text-[12.5px]" style={{ color: t.textPrimary }}>
          Register Custom Provider
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="p-1 rounded-md niu-hover-surface disabled:opacity-40"
          style={{ color: t.textSecondary }}
          aria-label="Cancel registering provider"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
            Display Name
          </label>
          <input
            value={name}
            disabled={registrationLocked}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="e.g. Local vLLM or LAN Ollama"
            required
            className="w-full rounded-lg px-2.5 py-1.5 outline-none"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
            Provider ID (slug)
          </label>
          <input
            value={id}
            disabled={registrationLocked}
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
            placeholder="e.g. local-vllm"
            required
            className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
            Transport
          </label>
          <select
            value={transport}
            disabled={registrationLocked}
            onChange={(e) => setTransport(e.target.value as ProviderTransport)}
            className="w-full rounded-lg px-2.5 py-1.5 outline-none"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          >
            <option value="ollama-http">Ollama HTTP (/api/tags)</option>
            <option value="openai-http">OpenAI-compatible HTTP (/v1/models)</option>
            <option value="gemini-http">Google Gemini HTTP (/v1beta/models)</option>
            <option value="cli">Local CLI binary</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
            Default Model
          </label>
          <input
            value={defaultModel}
            disabled={registrationLocked}
            onChange={(e) => setDefaultModel(e.target.value)}
            placeholder="default"
            className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
        </div>
      </div>

      {transport === 'cli' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
              CLI Command
            </label>
            <input
              value={command}
              disabled={registrationLocked}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="e.g. aider or goose"
              required
              className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
              Model List Command (optional)
            </label>
            <input
              value={modelsCmd}
              disabled={registrationLocked}
              onChange={(e) => setModelsCmd(e.target.value)}
              placeholder="e.g. mycli models"
              className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
            />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
              Base URL
            </label>
            <input
              value={baseUrl}
              disabled={registrationLocked}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={
                transport === 'gemini-http'
                  ? 'https://generativelanguage.googleapis.com'
                  : transport === 'ollama-http'
                    ? 'http://192.168.1.50:11434'
                    : 'http://127.0.0.1:8000'
              }
              required
              className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium" style={{ color: t.textSecondary }}>
              API Key (optional)
            </label>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              disabled={busy}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Stored privately in Hub secret store"
              className="w-full rounded-lg px-2.5 py-1.5 font-mono outline-none"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
            />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pt-1">
        <label className="inline-flex items-center gap-2 cursor-pointer text-[11px]" style={{ color: t.textSecondary }}>
          <input
            type="checkbox"
            checked={allowInWorkDomain}
            disabled={registrationLocked}
            onChange={(e) => setAllowInWorkDomain(e.target.checked)}
          />
          Allow in WORK domain
        </label>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim() || !id.trim() || (registeredProviderId !== null && !apiKey.trim())}
            className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: '#fff' }}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            {registeredProviderId ? (busy ? 'Saving…' : 'Retry API key') : (busy ? 'Registering…' : 'Register')}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg px-2.5 py-2 flex items-start gap-2 text-[11px]"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{error}</span>
        </div>
      )}
    </form>
  );
}
