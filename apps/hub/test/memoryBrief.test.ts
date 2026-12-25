import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMemoryBootBrief } from '../src/vault/memoryBrief.js';
import type { VaultRetrievalService } from '../src/vault/retrieval.js';
import { doc, setup } from './vaultHelpers.js';

const meta = (id: string, extra: Record<string, unknown>) =>
  ({ id, title: id, domain: 'PERSONAL', project_id: 'p1', ...extra });

test('a preference saved as an invariant is loaded at start even before the memory index is rebuilt', async (t) => {
  const e = setup({ files: {
    'PERSONAL/Wiki/Projects/Project/_index.md': doc(meta('wiki-p1/_index', {}),
      '## Invariants\n- [[old-rule|old-rule]]: Old rule.'),
    'PERSONAL/Notes/old-rule.md': doc(meta('old-rule', { memory_type: 'invariant', summary: 'Old rule.' }), 'Old.'),
    'PERSONAL/Notes/pref-tabs.md': doc(meta('pref-tabs', {
      memory_type: 'invariant', memory_status: 'active', summary: 'Always indent with tabs.',
    }), 'Always indent with tabs.'),
  } });
  t.after(() => e.cleanup());
  const retrieval = {
    projectStaleness: async () => ({ 'old-rule': {}, 'pref-tabs': {} }),
  } as unknown as VaultRetrievalService;
  const brief = await buildMemoryBootBrief({
    vault: e.vault, retrieval, domain: 'PERSONAL', projectId: 'p1', sessionId: 's1', role: 'implementer',
  });
  assert.match(brief.text, /Always indent with tabs\./);
  assert.match(brief.text, /Old rule\./);
});

test('gotchas and modules are counted at start, not listed, unless they match the task paths', async (t) => {
  const e = setup({ files: {
    'PERSONAL/Wiki/Projects/Project/_index.md': doc(meta('wiki-p1/_index', {}),
      '## Invariants\n- [[rule|rule]]: Keep the rule.\n\n## Gotchas\n- [[trap|trap]]: Watch the trap.\n\n- *(+3 more active notes — query with `vault_search`)*'),
    'PERSONAL/Notes/rule.md': doc(meta('rule', { memory_type: 'invariant' }), 'Rule.'),
    'PERSONAL/Notes/trap.md': doc(meta('trap', { memory_type: 'gotcha' }), 'Trap.'),
  } });
  t.after(() => e.cleanup());
  const retrieval = { projectStaleness: async () => ({}) } as unknown as VaultRetrievalService;
  const brief = await buildMemoryBootBrief({
    vault: e.vault, retrieval, domain: 'PERSONAL', projectId: 'p1', sessionId: 's1', role: 'orchestrator',
  });
  assert.match(brief.text, /Keep the rule\./);
  assert.doesNotMatch(brief.text, /Watch the trap/);
  assert.match(brief.text, /\(\+4 more; use vault_search\)/);
});
