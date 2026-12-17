import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyLatestOnly, parseModelFamily } from '../src/modelFamily.js';
import type { ModelFamilyInfo, ModelFamilyMetadata } from '../src/modelFamily.js';
import type { ProviderModelOption } from '../src/types.js';

const cases: Array<{
  provider: string;
  id: string;
  meta?: ModelFamilyMetadata;
  expected?: ModelFamilyInfo;
}> = [
  { provider: 'codex', id: 'gpt-6.3-astra', expected: { family: 'gpt-astra', version: [6, 3] } },
  { provider: 'codex', id: 'gpt-6.2-astra', expected: { family: 'gpt-astra', version: [6, 2] } },
  { provider: 'codex', id: 'gpt-6.2-sol', expected: { family: 'gpt-sol', version: [6, 2] } },
  { provider: 'codex', id: 'gpt-6.1-terra', expected: { family: 'gpt-terra', version: [6, 1] } },
  { provider: 'codex', id: 'gpt-6-luna', expected: { family: 'gpt-luna', version: [6] } },
  { provider: 'codex', id: 'gpt-reserve' },
  // A 4-digit snapshot is not a minor version: stay unsure so latest-only never hides the plain model.
  { provider: 'custom', id: 'gpt-4-0613' },
  { provider: 'gemini-neon', id: 'gemini-4-neon-medium', expected: { family: 'gemini-neon', version: [4], effortSuffix: 'medium' } },
  { provider: 'gemini-neon', id: 'gemini-4-carbon-low', expected: { family: 'gemini-carbon', version: [4], effortSuffix: 'low' } },
  { provider: 'gemini-neon', id: 'claude-opus-5-5-high', expected: { family: 'claude-opus', version: [5, 5], effortSuffix: 'high' } },
  { provider: 'gemini-neon', id: 'gemini-pro-orchestrator-neon' },
  {
    provider: 'claude', id: 'claude-opus-4-1-20250805', meta: { line: 'opus' },
    expected: { family: 'opus', version: [4, 1], qualifier: 'dated' },
  },
  {
    provider: 'claude', id: 'claude-3-5-sonnet-20241022',
    expected: { family: 'claude-sonnet', version: [3, 5], qualifier: 'dated' },
  },
  {
    provider: 'claude', id: 'claude-sonnet-4-20250514', meta: { line: 'sonnet', family: 'other', version: [4, 0] },
    expected: { family: 'sonnet', version: [4, 0], qualifier: 'dated' },
  },
  {
    provider: 'opencode', id: 'anthropic/claude-opus-5-5',
    expected: { family: 'anthropic/claude-opus', version: [5, 5] },
  },
  {
    provider: 'opencode', id: 'opencode/deepseek-v4.1-flash-free',
    expected: { family: 'opencode/deepseek-flash', version: [4, 1] },
  },
  { provider: 'opencode', id: 'opencode/big-pickle' },
  {
    provider: 'custom', id: 'gpt-4.1-2025-04-14',
    expected: { family: 'gpt', version: [4, 1], qualifier: 'dated' },
  },
  { provider: 'custom', id: 'gpt-4-mini-2' },
  { provider: 'custom', id: 'llama3.1' },
  { provider: 'ollama', id: 'qwen2.5-coder:32b' },
];

for (const { provider, id, meta, expected } of cases) {
  test(`parseModelFamily handles ${provider} ${id}`, () => {
    const parsed = parseModelFamily(provider, id, meta);
    assert.deepEqual(parsed && Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)), expected);
  });
}

function option(provider: string, value: string, meta?: ModelFamilyMetadata): ProviderModelOption {
  return { value, label: value, createdAt: meta?.createdAt, ...parseModelFamily(provider, value, meta) };
}

const selectionCases: Array<{ name: string; models: ProviderModelOption[]; hidden: string[] }> = [
  {
    name: 'only compares models within a family',
    models: [
      'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6.1-terra',
      'gpt-6-luna', 'gpt-5.6-luna', 'default', 'gpt-reserve',
    ].map((id) => option('codex', id)),
    hidden: ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-luna'],
  },
  {
    name: 'keeps the newest stable and every newer preview',
    models: ['gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.0-luna', 'gpt-6-luna-preview', 'gpt-6.1-luna-exp', 'gpt-6.2-luna-beta']
      .map((id) => option('codex', id)),
    hidden: ['gpt-5.6-luna', 'gpt-6-luna-preview'],
  },
  {
    name: 'keeps all efforts of the newest agy release as distinct IDs',
    models: ['gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-4-carbon-low', 'gemini-pro-orchestrator-neon']
      .map((id, index) => option('gemini-neon', id, { createdAt: `2026-01-0${index + 1}` })),
    hidden: [],
  },
  {
    name: 'uses dates for equal Claude versions when both dates are known',
    models: [
      option('claude', 'claude-3-5-sonnet-20240620', { line: 'sonnet', createdAt: '2024-06-20' }),
      option('claude', 'claude-3-5-sonnet-20241022', { line: 'sonnet', createdAt: '2024-10-22' }),
      option('claude', 'claude-sonnet-3-5', { line: 'sonnet' }),
    ],
    hidden: ['claude-3-5-sonnet-20240620'],
  },
  {
    name: 'compares versions derived from dates only with each other',
    models: [
      option('claude', 'claude-opus-20260115', { line: 'opus', createdAt: '2026-01-15' }),
      option('claude', 'claude-opus-20260215', { line: 'opus', createdAt: '2026-02-15' }),
      option('claude', 'claude-opus-4-1-20250805', { line: 'opus', createdAt: '2025-08-05' }),
    ],
    hidden: ['claude-opus-20260115'],
  },
];

for (const { name, models, hidden } of selectionCases) {
  test(`applyLatestOnly ${name}`, () => {
    const result = applyLatestOnly(models);
    assert.deepEqual(result.hidden.map(({ value }) => value), hidden);
    assert.deepEqual(result.keep, models.filter(({ value }) => !hidden.includes(value)));
  });
}
