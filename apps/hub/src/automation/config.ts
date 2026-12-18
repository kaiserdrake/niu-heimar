import fs from 'node:fs';
import path from 'node:path';
import { resolveConfigDir } from '../skills/config.js';
import type { AutomationConfig } from './types.js';

export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  schemaVersion: 1,
  enabled: true,
  timezone: 'local',
  maxConcurrentRuns: 3,
  defaultStepTimeoutSec: 300,
  runHistoryRetentionDays: 30,
  limiterPresets: { low: 50000, medium: 200000, high: 750000 },
  maxCustomTokenLimit: 10000000,
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected config object');
  return value as Record<string, unknown>;
}

export function validateAutomationConfig(value: unknown): AutomationConfig {
  const raw = object(value);
  const config = structuredClone(DEFAULT_AUTOMATION_CONFIG);
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) throw new Error('Unsupported automation schema');
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw new Error('Invalid enabled');
    config.enabled = raw.enabled;
  }
  if (raw.timezone !== undefined) {
    if (typeof raw.timezone !== 'string') throw new Error('Invalid timezone');
    if (raw.timezone !== 'local') new Intl.DateTimeFormat('en', { timeZone: raw.timezone });
    config.timezone = raw.timezone;
  }
  function positive(n: unknown, key: string, min = 1) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min) throw new Error(`Invalid ${key}`);
    return n;
  }
  for (const key of ['maxConcurrentRuns', 'defaultStepTimeoutSec', 'runHistoryRetentionDays', 'maxCustomTokenLimit'] as const) {
    if (raw[key] !== undefined) config[key] = positive(raw[key], key, key === 'maxCustomTokenLimit' ? 1000 : 1);
  }
  const presets = raw.limiterPresets === undefined ? {} : object(raw.limiterPresets);
  for (const key of ['low', 'medium', 'high'] as const) {
    if (presets[key] !== undefined) config.limiterPresets[key] = positive(presets[key], key);
  }
  return config;
}

export function loadAutomationConfig(configDir?: string): AutomationConfig {
  for (const file of ['automations.json', 'automations.example.json']) {
    const location = path.join(resolveConfigDir(configDir), file);
    if (!fs.existsSync(location)) continue;
    try {
      return validateAutomationConfig(JSON.parse(fs.readFileSync(location, 'utf8')));
    } catch {
      console.warn(`Cannot load ${location}, falling back to automation defaults`);
    }
  }
  return structuredClone(DEFAULT_AUTOMATION_CONFIG);
}
