// Every frame loads this page. The frame's address says which part to show.

import { connectPlugin, type PluginClient } from '@9hub/plugin-sdk/client';
import { add, background, readCounts, readStep, saveStep } from './plugin.js';

const app = document.getElementById('app')!;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

async function card(client: PluginClient) {
  const list = element('ul');
  async function draw() {
    const rows = Object.entries(await readCounts(client)).map(([name, count]) => {
      const row = element('li');
      const button = element('button', '+');
      button.addEventListener('click', () => void add(client, name).then(draw));
      row.append(element('span', `${name}: ${count}`), button);
      return row;
    });
    list.replaceChildren(...rows.length ? rows : [element('li', 'Type /tally coffee to start counting.')]);
  }
  client.on('storage.changed', () => void draw());
  app.replaceChildren(list);
  await draw();
}

async function settings(client: PluginClient) {
  const label = element('label', 'Count in steps of ');
  const input = element('input');
  input.type = 'number';
  input.min = '1';
  input.value = String(await readStep(client));
  input.addEventListener('change', () => void saveStep(client, Number(input.value)));
  label.append(input);
  app.replaceChildren(label);
}

async function main() {
  // Only the background frame receives commands and card actions; the handlers are idle elsewhere.
  const client = await connectPlugin(background);
  if (client.frame.role !== 'surface') return;
  await (client.frame.surface.type === 'settings' ? settings(client) : card(client));
}

void main();
