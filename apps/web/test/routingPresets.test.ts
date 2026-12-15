import assert from 'node:assert/strict';
import test from 'node:test';
import { commitView, copyPreset, deletePreset, switchPreset, viewConfig } from '../src/lib/routingPresets';

const rule = (model: string) => ({ primary: { provider: 'claude', model }, fallback: { provider: 'codex', model: 'x' } });
const base: any = {
  roles: { planner: rule('opus') }, taskRoutes: {},
  activePresetId: 'a',
  presets: [
    { id: 'a', name: 'A', roles: { planner: rule('opus') }, taskRoutes: {} },
    { id: 'b', name: 'B', roles: { planner: rule('haiku') }, taskRoutes: {} },
  ],
};

test('viewing another preset shows its tables without changing what is active', () => {
  const view = viewConfig(base, 'b');
  assert.equal(view.roles.planner.primary.model, 'haiku');
  assert.equal(base.roles.planner.primary.model, 'opus');
  assert.equal(viewConfig(base, 'a'), base);
  assert.equal(viewConfig(base, 'gone'), base);
});

test('editing a viewed preset changes only that preset', () => {
  const view = viewConfig(base, 'b');
  const saved = commitView(base, 'b', { ...view, roles: { planner: rule('sonnet') } });
  assert.equal(saved.activePresetId, 'a');
  assert.equal(saved.roles.planner.primary.model, 'opus');
  assert.equal(saved.presets!.find(p => p.id === 'b')!.roles.planner.primary.model, 'sonnet');
  assert.equal(saved.presets!.find(p => p.id === 'a')!.roles.planner.primary.model, 'opus');
  const live = commitView(base, 'a', { ...base, roles: { planner: rule('fable') } });
  assert.equal(live.presets!.find(p => p.id === 'a')!.roles.planner.primary.model, 'fable');
});

test('activating the viewed preset swaps the live tables', () => {
  const next = switchPreset(base, 'b');
  assert.equal(next.activePresetId, 'b');
  assert.equal(next.roles.planner.primary.model, 'haiku');
});

test('copying the viewed preset does not activate it; deleting a non-active one keeps the active', () => {
  const { routing, id } = copyPreset(base, 'b', 'C');
  assert.equal(routing.activePresetId, 'a');
  assert.equal(routing.presets!.find(p => p.id === id)!.roles.planner.primary.model, 'haiku');
  assert.equal(deletePreset(routing, 'b').activePresetId, 'a');
  const gone = deletePreset(base, 'a');
  assert.equal(gone.activePresetId, 'b');
  assert.equal(gone.roles.planner.primary.model, 'haiku');
  assert.equal(deletePreset({ ...base, presets: [base.presets[0]] }, 'a').presets!.length, 1);
});
