import assert from 'node:assert/strict';
import test from 'node:test';
import { createUpdatesStore, updateActions } from '../src/lib/updates';
import type { DepStatusItem } from '../src/types';

function dep(id: string, changes: Partial<DepStatusItem> = {}): DepStatusItem {
  return { id, name: id, version: '1', category: '', authOk: null, installed: true,
    required: false, canInstall: true, canUpdate: true, updateAvailable: true, ...changes };
}

test('actions wait for status and exclude optional missing and unknown updates', () => {
  const hidden = { installMissing: false, updates: [], selfUpdate: false };
  assert.deepEqual(updateActions(null), hidden);
  const dependencies = [dep('optional', { installed: false }), dep('unknown', { updateAvailable: null }),
    dep('current', { updateAvailable: false })];
  assert.deepEqual(updateActions({ dependencies, selfUpdateAvailable: false }), hidden);
  dependencies.push(dep('required', { required: true, installed: false }));
  assert.deepEqual(updateActions({ dependencies, selfUpdateAvailable: null }),
    { ...hidden, selfUpdate: true, installMissing: true });
});

test('batch survives unsubscribe, blocks overlap and combines returned and thrown failures', async () => {
  const dependencies = [dep('a'), dep('unknown', { updateAvailable: null }), dep('b'), dep('c')];
  const calls: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  const store = createUpdatesStore(async <T>(url: string, init?: RequestInit) => {
    if (!init) {
      reads++;
      return { dependencies } as T;
    }
    assert.equal(url, '/api/deps/install');
    const body = JSON.parse(String(init.body));
    calls.push(body);
    if (body.id === 'a') await gate;
    if (body.id === 'b') throw new Error('offline');
    return { ok: body.id === 'c', output: 'output-' + body.id } as T;
  });
  await store.refresh();
  const leave = store.subscribe(() => {});
  const running = store.run('updates', () => {});
  leave();
  await store.run('self', () => {});
  await store.refresh();
  assert.equal(reads, 1);
  assert.equal(calls.length, 1);
  assert.equal(store.getSnapshot().busy, 'updates');
  assert.match(store.getSnapshot().progress, /1\/3/);
  release();
  await running;
  await store.refresh();
  assert.deepEqual(calls, ['a', 'b', 'c'].map(id => ({ id, upgrade: true })));
  const result = store.getSnapshot();
  assert.equal(result.busy, null);
  assert.match(result.log, /output-a.*offline.*output-c/s);
  assert.equal(result.error, 'Failed: Update a, Update b');
});

test('checking is reported while the status request is in flight', async () => {
  let finish: (value: unknown) => void = () => {};
  const store = createUpdatesStore((() => new Promise((resolve) => { finish = resolve; })) as never);
  const pending = store.refresh();
  assert.equal(store.getSnapshot().checking, true);
  finish({ dependencies: [] });
  await pending;
  assert.equal(store.getSnapshot().checking, false);
});
