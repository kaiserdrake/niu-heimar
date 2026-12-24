import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestHost } from '../src/v2/testHost.js';
import manifest from '../sample/public/manifest.json' with { type: 'json' };
import { background, readCounts, saveStep } from '../sample/src/plugin.js';

test('sample plugin: command, card, settings and storage', async () => {
  const host = createTestHost({ manifest });
  try {
    const client = await host.start(background);
    assert.equal(await host.runCommandText('/tally coffee'), true);
    const settings = await host.openSurface('settings');
    await saveStep(settings, 5);
    await host.runCommandText('/tally coffee');
    assert.deepEqual(await readCounts(client), { coffee: 6 });
    assert.equal(host.cards.get('tally')?.badge, '6 total');
    const card = await host.openSurface('card', {}, 'tally');
    assert.deepEqual(await readCounts(card), { coffee: 6 });
    await host.clickCardAction('tally', 'reset');
    assert.deepEqual(await readCounts(client), {});
    await host.runCommandText('/tally show');
    assert.equal(host.cards.get('tally')?.badge, '0 total');
    assert.deepEqual(host.refused, []);
  } finally {
    host.close();
  }
});
