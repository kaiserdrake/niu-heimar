import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';

test('/ui-audit upgrades the original seed and preserves user edits', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'niu-ui-audit-'));
  let hub = new HubDatabase(dir);
  t.after(() => {
    hub.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const read = () => ({ ...hub.db.prepare("SELECT name, prompt_template FROM skills WHERE slug = '/ui-audit'").get() });
  const reopenWith = (name: string, prompt: string) => {
    hub.db.prepare("UPDATE skills SET name = ?, prompt_template = ? WHERE slug = '/ui-audit'").run(name, prompt);
    hub.db.close();
    hub = new HubDatabase(dir);
    return read();
  };
  const seed = read();
  assert.equal(seed.name, 'Screenshot UI Audit');
  assert.equal(seed.prompt_template, 'Address each numbered mark in the attached annotated screenshot.');
  const name = 'Live Preview UI Audit';
  const prompt = 'Inspect annotated DOM pins from Live Browser Preview and propose One Dark Pro refinements.';
  assert.deepEqual(reopenWith(name, prompt), seed);
  assert.deepEqual(reopenWith(name, 'Custom prompt'), { name, prompt_template: 'Custom prompt' });
  assert.deepEqual(reopenWith('Custom name', prompt), { name: 'Custom name', prompt_template: prompt });
});
