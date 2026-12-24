// What the plugin does, without any DOM, so that it runs under the SDK's test host.

import type { Hub, PluginOptions } from '@9hub/plugin-sdk/client';

export type Counts = Record<string, number>;

export const readCounts = async (hub: Hub) => await hub.storage.get<Counts>('counts') ?? {};
export const readStep = async (hub: Hub) => await hub.storage.get<number>('step') ?? 1;
export const saveStep = (hub: Hub, step: number) =>
  hub.storage.set('step', Math.min(1000, Math.max(1, Math.round(step) || 1)));

export async function add(hub: Hub, name: string) {
  const [counts, step] = [await readCounts(hub), await readStep(hub)];
  const current = Object.hasOwn(counts, name) ? counts[name] : 0;
  await hub.storage.set('counts', { ...counts, [name]: current + step });
}

async function publish(hub: Hub) {
  const total = Object.values(await readCounts(hub)).reduce((sum, n) => sum + n, 0);
  await hub.cards.publish({
    id: 'tally',
    title: 'Tally',
    icon: 'layers',
    badge: `${total} total`,
    defaultExpanded: true,
    actions: [{ id: 'reset', label: 'Reset', icon: 'refresh' }],
    surface: { id: 'card', height: 80 },
  });
}

async function reset(hub: Hub) {
  await hub.storage.delete('counts');
  await publish(hub);
}

export const background: PluginOptions = {
  commands: {
    async tally({ rawArgs }, hub) {
      const word = rawArgs.toLowerCase();
      if (word === 'reset') return reset(hub);
      if (word && word !== 'show') {
        const name = rawArgs.slice(0, 40);
        if (name === '__proto__') return hub.notify('Choose another name', 'warning');
        await add(hub, name);
      }
      await publish(hub);
    },
  },
  cardActions: {
    reset: (_, hub) => reset(hub),
  },
};
