import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, MarkdownText } from '../src/components/notes/Markdown';
import { parseMarkdownBlocks } from '../src/lib/markdownBlocks';
import { ONE_DARK_PRO_THEMES } from '../src/theme';

test('a table with one-dash separators can follow a paragraph directly', () => {
  assert.deepEqual(parseMarkdownBlocks('Intro\r\n| A |\r\n|-|\r\n| B |'), [
    { kind: 'para', lines: ['Intro'] },
    { kind: 'table', header: ['A'], alignments: [undefined], rows: [['B']] },
  ]);
});

test('table alignment is read per column and ragged rows use the header width', () => {
  const text = [
    'Left | Center | Right | Default',
    ':- | :-: | -: | -',
    '| short |',
    '| | mid | far | last | extra |',
    'Following paragraph',
  ].join('\n');
  assert.deepEqual(parseMarkdownBlocks(text), [
    {
      kind: 'table',
      header: ['Left', 'Center', 'Right', 'Default'],
      alignments: ['left', 'center', 'right', undefined],
      rows: [['short', '', '', ''], ['', 'mid', 'far', 'last']],
    },
    { kind: 'para', lines: ['Following paragraph'] },
  ]);
});

test('escaped pipes, code spans, and wikilink aliases stay within their cells', () => {
  const text = [
    '| Literal | Code | Link |',
    '|-|-|-|',
    '| a\\|b | `a|b` | [[note|alias]] |',
    '| tail\\| | `a\\|b` | [[note\\|alias]] |',
    '| ``a|`b`` | broken ` | [[broken |',
  ].join('\n');
  assert.deepEqual(parseMarkdownBlocks(text), [
    {
      kind: 'table',
      header: ['Literal', 'Code', 'Link'],
      alignments: [undefined, undefined, undefined],
      rows: [
        ['a|b', '`a|b`', '[[note|alias]]'],
        ['tail|', '`a|b`', '[[note|alias]]'],
        ['``a|`b``', 'broken `', '[[broken'],
      ],
    },
  ]);
});

test('a separator needs the same number of cells as the header', () => {
  assert.deepEqual(parseMarkdownBlocks('A | B\n|-|'), [
    { kind: 'para', lines: ['A | B', '|-|'] },
  ]);
  assert.deepEqual(parseMarkdownBlocks('[[note|alias]]\n|-|'), [
    { kind: 'para', lines: ['[[note|alias]]', '|-|'] },
  ]);
});

test('existing paragraph, list, quote, heading, and rule parsing is preserved', () => {
  const text = [
    '# Heading #',
    'One line',
    'Another line',
    '- [x] Task',
    '  continues',
    '  - Nested',
    '3. Ordered',
    '> Quote',
    '> second line',
    '',
    '---',
  ].join('\n');
  assert.deepEqual(parseMarkdownBlocks(text), [
    { kind: 'heading', level: 1, text: 'Heading' },
    { kind: 'para', lines: ['One line', 'Another line'] },
    {
      kind: 'list', ordered: false, start: 1,
      items: [
        { depth: 0, ordered: false, checked: true, text: 'Task continues' },
        { depth: 1, ordered: false, checked: undefined, text: 'Nested' },
      ],
    },
    {
      kind: 'list', ordered: true, start: 3,
      items: [{ depth: 0, ordered: true, checked: undefined, text: 'Ordered' }],
    },
    { kind: 'quote', lines: ['Quote', 'second line'] },
    { kind: 'rule' },
  ]);
});

test('MarkdownText renders alignment and inline content in table cells', () => {
  const markup = renderToStaticMarkup(createElement(MarkdownText, {
    text: 'Intro\n| Code | Note | Plain |\n|:-|:-:|-:|\n| `a|b` | [[note\\|alias]] | x\\|y |',
    t: ONE_DARK_PRO_THEMES['one-dark-pro'],
    wikilinks: { open: () => {} },
  }));
  assert.match(markup, /Intro<\/div>.*<table/);
  assert.match(markup, /<th [^>]*text-align:left[^>]*>Code<\/th>/);
  assert.match(markup, /<td [^>]*text-align:left[^>]*><code[^>]*>a\|b<\/code><\/td>/);
  assert.match(markup, /<td [^>]*text-align:center[^>]*><button[^>]*title="Open note"[^>]*>alias<\/button><\/td>/);
  assert.match(markup, /<td [^>]*text-align:right[^>]*>x\|y<\/td>/);
});

test('search markers preserve source lines through repeated text, fences, list continuations and tables', () => {
  const text = [
    '# Same', '', 'Same', 'continuation', '', '```', 'Same', '```', 'Same',
    '- first', '  continuation', '- second', '', '| Same |', '|- |', '| Same |', '> Same',
  ].join('\r\n');
  const html = renderToStaticMarkup(createElement(Markdown, { text, t: ONE_DARK_PRO_THEMES['one-dark-pro'] }));
  assert.deepEqual(Array.from(html.matchAll(/data-source-line="(\d+)"/g), (m) => Number(m[1])),
    [1, 3, 6, 9, 10, 12, 14, 16, 17]);
});
