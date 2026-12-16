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
  assert.equal(router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity: 'low' }).model, 'sonnet');
  assert.equal(router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity: 'high' }).model, 'opus');
  assert.equal(router.resolveRoute({ role: WIKI_CURATOR_ROLE }).fallback?.provider, 'gemini-neon');
  assert.equal(router.isHubOnlyRole(' Wiki_Curator '), true);
  assert.doesNotMatch(router.renderDelegationPolicy('sess', 'http://localhost'), /wiki-curator|Project Wiki Curator/);

  loaded.roles[WIKI_CURATOR_ROLE].hubOnly = false;
  loaded.roles[WIKI_CURATOR_ROLE].byComplexity!.low!.model = 'custom-sonnet';
  loaded.taskRoutes = { [WIKI_CURATOR_ROLE]: { ...loaded.roles[WIKI_CURATOR_ROLE], keywords: ['wiki'] } };
  router.updateConfig(loaded);
  assert.equal(router.isHubOnlyRole(WIKI_CURATOR_ROLE), true);
  assert.equal(router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity: 'low' }).model, 'custom-sonnet');
  assert.notEqual(router.resolveRoute({ task: 'wiki' }).normalizedRole, WIKI_CURATOR_ROLE);
});
