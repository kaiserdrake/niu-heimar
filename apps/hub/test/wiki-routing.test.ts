import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentRouter, WIKI_CURATOR_ROLE } from '../src/routing.js';
import type { RoutingConfigFile } from '../src/types.js';

test('legacy routing configs and presets gain the curator and keep it hub-only on save', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-wiki-routing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'config'));
  const config: RoutingConfigFile = {
    version: 1, allowAgentOverride: true,
    defaultOrchestrator: { provider: 'codex', model: 'default' },
    researchDefault: { provider: 'claude', model: 'sonnet', autoDeleteDays: 7 },
    roles: {},
    presets: [{ id: 'old', name: 'Old', roles: {} }],
  };
  fs.writeFileSync(path.join(root, 'config/routing.json'), JSON.stringify(config));
  const router = new AgentRouter(root);
  const loaded = router.getConfig();
  assert.equal(loaded.roles[WIKI_CURATOR_ROLE].hubOnly, true);
  assert.equal(loaded.presets?.[0].roles[WIKI_CURATOR_ROLE].hubOnly, true);
  for (const complexity of ['low', 'medium', 'high'] as const) {
    const route = router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity });
    assert.equal(route.provider, 'gemini-neon');
    assert.equal(route.model, 'gemini-4-neon-low');
  }
  const { fallback } = router.resolveRoute({ role: WIKI_CURATOR_ROLE });
  assert.equal(fallback?.provider, 'opencode');
  assert.equal(fallback?.model, 'opencode/hy4-flash-free');
  assert.equal(router.isHubOnlyRole(' Wiki_Curator '), true);
  assert.doesNotMatch(router.renderDelegationPolicy('sess', 'http://localhost'), /wiki-curator|Project Wiki Curator/);

  loaded.roles[WIKI_CURATOR_ROLE].hubOnly = false;
  loaded.roles[WIKI_CURATOR_ROLE].byComplexity = { low: { provider: 'gemini-neon', model: 'custom-neon' } };
  loaded.taskRoutes = { [WIKI_CURATOR_ROLE]: { ...loaded.roles[WIKI_CURATOR_ROLE], keywords: ['wiki'] } };
  router.updateConfig(loaded);
  assert.equal(router.isHubOnlyRole(WIKI_CURATOR_ROLE), true);
  assert.equal(router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity: 'low' }).model, 'custom-neon');
  assert.notEqual(router.resolveRoute({ task: 'wiki' }).normalizedRole, WIKI_CURATOR_ROLE);
});

test('@route mentions name the model each route currently points to', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-mention-routing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'config'));
  const config: RoutingConfigFile = {
    version: 1, allowAgentOverride: true,
    defaultOrchestrator: { provider: 'codex', model: 'default' },
    researchDefault: { provider: 'claude', model: 'sonnet' },
    roles: { 'ui-design': { label: 'UI', description: 'UI work', default: { provider: 'gemini-neon', model: 'neon' } } },
  };
  fs.writeFileSync(path.join(root, 'config/routing.json'), JSON.stringify(config));
  const router = new AgentRouter(root);
  assert.match(router.mentionedRoutes('Ask @ui-design.'), /role "ui-design", currently gemini-neon\/neon/);
  assert.equal(router.mentionedRoutes('see @ui-design/index.ts, a@ui-design, @wiki-curator and @nobody'), '');
});
