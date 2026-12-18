import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderApiKeyInfo } from './types.js';

export const DEFAULT_PROVIDER_ENV_MAPPINGS: ReadonlyArray<readonly [string, string]> = [
  ['gemini-api', 'GEMINI_API_KEY'],
  ['ollama', 'OLLAMA_API_KEY'],
];

const CUSTOM_ENV_PREFIX = 'NIU_PROVIDER_KEY_';

interface StoredSecretEntry {
  key: string;
  updatedAt: string;
}

interface StoredSecretsFile {
  version: 1;
  secrets: Record<string, StoredSecretEntry>;
}

export function resolveStateDir(raw?: string): string {
  const value = raw || process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide';
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
}

/**
 * Masks an API key for safe display in UI and API responses.
 * Never returns the full secret.
 */
export function maskSecret(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 10) {
    return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 4) {
    return `••••${trimmed.slice(-2)}`;
  }
  return '••••';
}

/**
 * Captures configured provider API keys from `env` into an in-memory map and
 * immediately deletes them from `env` so child processes / agent terminals
 * never inherit them.
 */
export function captureAndStripProviderEnvKeys(
  env: NodeJS.ProcessEnv,
  mappings: ReadonlyArray<readonly [string, string]> = DEFAULT_PROVIDER_ENV_MAPPINGS,
): Map<string, { key: string; envVar: string }> {
  const captured = new Map<string, { key: string; envVar: string }>();

  for (const [providerId, envVar] of mappings) {
    const raw = env[envVar];
    delete env[envVar];
    if (typeof raw === 'string' && raw.trim()) {
      captured.set(providerId, { key: raw.trim(), envVar });
    }
  }

  for (const envVar of Object.keys(env)) {
    if (!envVar.startsWith(CUSTOM_ENV_PREFIX)) continue;
    const suffix = envVar.slice(CUSTOM_ENV_PREFIX.length);
    const raw = env[envVar];
    delete env[envVar];
    if (!suffix || typeof raw !== 'string' || !raw.trim()) continue;
    const providerId = suffix.toLowerCase().replace(/_/g, '-');
    if (!captured.has(providerId)) {
      captured.set(providerId, { key: raw.trim(), envVar });
    }
  }

  return captured;
}

export class ProviderSecretStore {
  readonly filePath: string;
  private readonly envKeys: Map<string, { key: string; envVar: string }>;

  constructor(
    stateDir: string = resolveStateDir(),
    envKeys: Map<string, { key: string; envVar: string }> = new Map(),
  ) {
    this.filePath = path.join(stateDir, 'provider-secrets.json');
    this.envKeys = new Map(envKeys);
  }

  private readStore(): StoredSecretsFile {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, secrets: {} };
      }
      throw err;
    }
    try {
      const parsed = JSON.parse(text) as Partial<StoredSecretsFile>;
      if (parsed && typeof parsed === 'object' && parsed.secrets && typeof parsed.secrets === 'object') {
        return { version: 1, secrets: parsed.secrets as Record<string, StoredSecretEntry> };
      }
    } catch {
      // Treat malformed file as empty rather than crashing hub startup
    }
    return { version: 1, secrets: {} };
  }

  private writeStore(data: StoredSecretsFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.filePath);
  }

  /** Resolution precedence: Hub secret store ('store') > startup-captured .env ('env') > '' ('none'). */
  getKey(providerId: string): string {
    const store = this.readStore();
    const stored = store.secrets[providerId]?.key?.trim();
    if (stored) return stored;
    const fromEnv = this.envKeys.get(providerId)?.key?.trim();
    if (fromEnv) return fromEnv;
    return '';
  }

  setKey(providerId: string, rawKey: string): void {
    const trimmed = rawKey.trim();
    const store = this.readStore();
    store.secrets[providerId] = {
      key: trimmed,
      updatedAt: new Date().toISOString(),
    };
    this.writeStore(store);
  }

  deleteKey(providerId: string): boolean {
    const store = this.readStore();
    if (!Object.hasOwn(store.secrets, providerId)) return false;
    delete store.secrets[providerId];
    this.writeStore(store);
    return true;
  }

  getMetadata(
    providerId: string,
    opts: { supported: boolean; required: boolean; envVar?: string },
  ): ProviderApiKeyInfo {
    if (!opts.supported) {
      return {
        supported: false,
        required: false,
        configured: false,
        source: 'none',
      };
    }

    const store = this.readStore();
    const storedEntry = store.secrets[providerId];
    const envEntry = this.envKeys.get(providerId);
    const envVar = opts.envVar || envEntry?.envVar;

    if (storedEntry?.key?.trim()) {
      return {
        supported: true,
        required: opts.required,
        configured: true,
        source: 'store',
        masked: maskSecret(storedEntry.key),
        envVar,
        updatedAt: storedEntry.updatedAt ?? null,
      };
    }

    if (envEntry?.key?.trim()) {
      return {
        supported: true,
        required: opts.required,
        configured: true,
        source: 'env',
        masked: maskSecret(envEntry.key),
        envVar,
        updatedAt: null,
      };
    }

    return {
      supported: true,
      required: opts.required,
      configured: false,
      source: 'none',
      envVar,
      updatedAt: null,
    };
  }
}
