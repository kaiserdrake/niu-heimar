import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImageContext, MarkdownText } from '../src/components/notes/Markdown';
import { ONE_DARK_PRO_THEMES } from '../src/theme';

import assert from 'node:assert/strict';
import test from 'node:test';
import { tracePaths, traceImageUrl } from '../src/lib/traceImages';

test('trace finds quoted, absolute and relative paths without duplicating Markdown or fetching URLs', () => {
  assert.deepEqual(tracePaths('See `./one two.PNG` and /dir/x.jpg, also a.gif. ![a](a.png) https://example.org/b.png'),
    ['./one two.PNG', '/dir/x.jpg', 'a.gif']);
  assert.deepEqual(tracePaths('- image [att-abcdef]: paste.png (image/png, 1 KB) -> /stage/paste.png'),
    ['upload:att-abcdef/paste.png']);
  assert.equal(traceImageUrl('s', 'https://example.org/a.png'), null);
  assert.equal(traceImageUrl('s', '//example.org/a.png'), null);
  assert.equal(traceImageUrl('s', 'javascript:alert(1)'), null);
  assert.equal(traceImageUrl('s', 'file:///a%20b.png'), '/api/sessions/s/trace-image?src=%2Fa%20b.png');
});

test('Markdown renders bounded local previews and external links', () => {
  const html = renderToStaticMarkup(createElement(ImageContext.Provider, {
    value: { thumbnail: true, resolveImage: src => traceImageUrl('demo', src) },
  }, createElement(MarkdownText, {
    t: ONE_DARK_PRO_THEMES['one-dark-pro'],
    text: '![paste](upload:att-abc/paste.png) ![photo](b.webp) ![remote](https://host.test/c.gif)',
  })));
  assert.equal(html.match(/<img /g)?.length, 2);
  assert.match(html, /trace-image\?src=upload%3Aatt-abc%2Fpaste.png/);
  assert.match(html, /max-height:220px/);
  assert.match(html, /href="https:\/\/host.test\/c.gif"/);
  assert.doesNotMatch(html, /src="https:/);
});
