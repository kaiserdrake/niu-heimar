import assert from 'node:assert/strict';
import test from 'node:test';
import { getXtermTheme, isLightTheme, THEMES } from '../src/theme.js';

test('every theme has its own id and colors that match its light or dark kind', () => {
  for (const [key, theme] of Object.entries(THEMES)) {
    assert.equal(theme.id, key);
    assert.equal(isLightTheme(theme), Boolean(theme.isLight), key);
    for (const [name, value] of Object.entries(theme)) {
      if (name.startsWith('bg') || name.startsWith('text')) assert.match(String(value), /^#[0-9a-f]{6}$/, `${key}.${name}`);
    }
  }
  assert.equal(Object.keys(THEMES).filter((id) => id.startsWith('catppuccin-')).length, 4);
});

test('a Catppuccin terminal uses its own colors and keeps caller overrides', () => {
  const mocha = getXtermTheme(THEMES['catppuccin-mocha']);
  assert.deepEqual([mocha.background, mocha.red, mocha.cursor], ['#11111b', '#f38ba8', '#f5e0dc']);
  assert.equal(getXtermTheme(THEMES['catppuccin-mocha'], { cursor: '#000000' }).cursor, '#000000');
});
