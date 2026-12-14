import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditorToolbar } from '../src/components/notes/EditorToolbar';
import {
  applyTextEdit,
  generateTableMarkdown,
  insertLink,
  insertTable,
  mixedPasteText,
  navigateTableCell,
  toggleBold,
  toggleCode,
  toggleItalic,
  toggleTaskList,
} from '../src/lib/editorTransforms';
import { ONE_DARK_PRO_THEMES } from '../src/theme';

test('bold wraps and unwraps selections and collapsed cursors', () => {
  const wrapped = applyTextEdit('hello world', toggleBold('hello world', 0, 5));
  assert.equal(wrapped.text, '**hello** world');
  assert.equal(wrapped.selectionStart, 2);
  assert.equal(wrapped.selectionEnd, 7);

  // Unwrap when markers sit immediately outside the selection.
  const unwrappedOut = applyTextEdit(
    wrapped.text,
    toggleBold(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd)
  );
  assert.equal(unwrappedOut.text, 'hello world');
  assert.equal(unwrappedOut.selectionStart, 0);
  assert.equal(unwrappedOut.selectionEnd, 5);

  // Unwrap when markers are included inside the selection.
  const unwrappedIn = applyTextEdit('**hello** world', toggleBold('**hello** world', 0, 9));
  assert.equal(unwrappedIn.text, 'hello world');
  assert.equal(unwrappedIn.selectionStart, 0);
  assert.equal(unwrappedIn.selectionEnd, 5);

  // Collapsed cursor inserts pair and places cursor in the middle.
  const empty = applyTextEdit('ab', toggleBold('ab', 1, 1));
  assert.equal(empty.text, 'a****b');
  assert.equal(empty.selectionStart, 3);
  assert.equal(empty.selectionEnd, 3);
});

test('italic wraps and unwraps without colliding with bold markers', () => {
  // Bold text should get wrapped into bold+italic, not have one * stripped from **.
  const boldAndItalic = applyTextEdit('**hello**', toggleItalic('**hello**', 2, 7));
  assert.equal(boldAndItalic.text, '***hello***');
  assert.equal(boldAndItalic.selectionStart, 3);
  assert.equal(boldAndItalic.selectionEnd, 8);

  // Calling italic again strips only the italic star, leaving **hello**.
  const backToBold = applyTextEdit(
    boldAndItalic.text,
    toggleItalic(boldAndItalic.text, boldAndItalic.selectionStart, boldAndItalic.selectionEnd)
  );
  assert.equal(backToBold.text, '**hello**');
  assert.equal(backToBold.selectionStart, 2);
  assert.equal(backToBold.selectionEnd, 7);

  // Selecting **hello** whole still wraps into ***hello*** rather than stripping bold.
  const wholeBold = applyTextEdit('**hello**', toggleItalic('**hello**', 0, 9));
  assert.equal(wholeBold.text, '***hello***');
});

test('code toggles inline backticks for single lines and fenced blocks for multi-line selections', () => {
  const inline = applyTextEdit('run cmd now', toggleCode('run cmd now', 4, 7));
  assert.equal(inline.text, 'run `cmd` now');
  assert.equal(inline.selectionStart, 5);
  assert.equal(inline.selectionEnd, 8);

  const inlineUnwrap = applyTextEdit(inline.text, toggleCode(inline.text, inline.selectionStart, inline.selectionEnd));
  assert.equal(inlineUnwrap.text, 'run cmd now');

  const multi = 'line 1\nline 2';
  const fenced = applyTextEdit(multi, toggleCode(multi, 0, multi.length));
  assert.equal(fenced.text, '```\nline 1\nline 2\n```');
  assert.equal(fenced.text.slice(fenced.selectionStart, fenced.selectionEnd), multi);

  // Unwrap fenced block when inner lines are selected.
  const unfenced = applyTextEdit(fenced.text, toggleCode(fenced.text, fenced.selectionStart, fenced.selectionEnd));
  assert.equal(unfenced.text, multi);
  assert.equal(unfenced.selectionStart, 0);
  assert.equal(unfenced.selectionEnd, multi.length);
});

test('link inserts [sel](url) with url selected, or uses a clipboard URL', () => {
  const placeholder = applyTextEdit('see docs here', insertLink('see docs here', 4, 8));
  assert.equal(placeholder.text, 'see [docs](url) here');
  assert.equal(placeholder.text.slice(placeholder.selectionStart, placeholder.selectionEnd), 'url');

  const withClip = applyTextEdit('see docs here', insertLink('see docs here', 4, 8, 'https://example.com/a'));
  assert.equal(withClip.text, 'see [docs](https://example.com/a) here');
  assert.equal(withClip.selectionStart, 'see [docs](https://example.com/a)'.length);
  assert.equal(withClip.selectionEnd, withClip.selectionStart);

  // Empty selection with clipboard URL puts cursor inside [].
  const emptyWithClip = applyTextEdit('', insertLink('', 0, 0, 'https://example.com'));
  assert.equal(emptyWithClip.text, '[](https://example.com)');
  assert.equal(emptyWithClip.selectionStart, 1);
  assert.equal(emptyWithClip.selectionEnd, 1);

  // Non-URL clipboard text is ignored.
  const nonUrlClip = applyTextEdit('docs', insertLink('docs', 0, 4, 'not a url'));
  assert.equal(nonUrlClip.text, '[docs](url)');
  assert.equal(nonUrlClip.text.slice(nonUrlClip.selectionStart, nonUrlClip.selectionEnd), 'url');
});

test('task list toggles - [ ] on selected lines, preserving indent and blank lines', () => {
  const src = 'alpha\n  - beta\n\ngamma';
  const added = applyTextEdit(src, toggleTaskList(src, 0, src.length));
  assert.equal(added.text, '- [ ] alpha\n  - [ ] beta\n\n- [ ] gamma');

  // Toggle again removes task prefixes (including checked items).
  const checked = '- [x] alpha\n  - [ ] beta\n\n- [X] gamma';
  const removed = applyTextEdit(checked, toggleTaskList(checked, 0, checked.length));
  assert.equal(removed.text, 'alpha\n  beta\n\ngamma');

  // Single line with collapsed cursor toggles cleanly.
  const single = applyTextEdit('todo item', toggleTaskList('todo item', 4, 4));
  assert.equal(single.text, '- [ ] todo item');
  assert.equal(single.selectionStart, 10);
});

test('table generation and insertion places a blank GFM table on its own lines', () => {
  assert.equal(generateTableMarkdown(2, 1), '|  |  |\n| --- | --- |\n|  |  |');
  assert.equal(generateTableMarkdown(3, 2), '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |');

  const midLine = applyTextEdit('Intro tail', insertTable('Intro tail', 5, 5, 2, 1));
  assert.equal(midLine.text, 'Intro\n|  |  |\n| --- | --- |\n|  |  |\n tail');
  // Cursor lands inside the first header cell between the two spaces: `| ` + cursor + ` |`.
  assert.equal(midLine.selectionStart, 8);
  assert.equal(midLine.selectionEnd, 8);
  assert.equal(midLine.text.slice(midLine.selectionStart - 2, midLine.selectionStart + 2), '|  |');
});

test('Tab and Shift+Tab navigate table cells, skipping separator rows and respecting escapes/code/wikilinks', () => {
  const table = [
    '| H1 | H2 |',
    '| --- | --- |',
    '| a\\|b | `x|y` |',
    '| [[note|alias]] |  |',
  ].join('\n');

  // Start in H1 -> Tab -> H2
  const h1Pos = table.indexOf('H1');
  const toH2 = navigateTableCell(table, h1Pos, 'next');
  assert.ok(toH2);
  assert.equal(table.slice(toH2.selectionStart, toH2.selectionEnd), 'H2');

  // H2 -> Tab -> skips separator row -> lands on `a\|b`
  const toRow1Col1 = navigateTableCell(table, toH2.selectionStart, 'next');
  assert.ok(toRow1Col1);
  assert.equal(table.slice(toRow1Col1.selectionStart, toRow1Col1.selectionEnd), 'a\\|b');

  // `a\|b` -> Tab -> `` `x|y` ``
  const toRow1Col2 = navigateTableCell(table, toRow1Col1.selectionStart, 'next');
  assert.ok(toRow1Col2);
  assert.equal(table.slice(toRow1Col2.selectionStart, toRow1Col2.selectionEnd), '`x|y`');

  // `` `x|y` `` -> Tab -> `[[note|alias]]`
  const toRow2Col1 = navigateTableCell(table, toRow1Col2.selectionStart, 'next');
  assert.ok(toRow2Col1);
  assert.equal(table.slice(toRow2Col1.selectionStart, toRow2Col1.selectionEnd), '[[note|alias]]');

  // `[[note|alias]]` -> Tab -> empty cell (collapsed cursor between spaces)
  const toRow2Col2 = navigateTableCell(table, toRow2Col1.selectionStart, 'next');
  assert.ok(toRow2Col2);
  assert.equal(toRow2Col2.selectionStart, toRow2Col2.selectionEnd);
  assert.equal(table.slice(toRow2Col2.selectionStart - 2, toRow2Col2.selectionStart + 2), '|  |');

  // Shift+Tab from `a\|b` skips separator row back to H2.
  const backToH2 = navigateTableCell(table, toRow1Col1.selectionStart, 'prev');
  assert.ok(backToH2);
  assert.equal(table.slice(backToH2.selectionStart, backToH2.selectionEnd), 'H2');

  // Outside a table returns null so Tab keeps its default behaviour.
  assert.equal(navigateTableCell('normal text line', 4, 'next'), null);
  assert.equal(navigateTableCell('plain a | b text', 4, 'next'), null);
});

test('EditorToolbar shows the Image button and shortcut tooltips', () => {
  const html = renderToStaticMarkup(
    createElement(EditorToolbar, {
      t: ONE_DARK_PRO_THEMES['one-dark-pro'],
      tablePickerOpen: false,
      onToggleTablePicker: () => {},
      onCloseTablePicker: () => {},
      onBold: () => {},
      onItalic: () => {},
      onCode: () => {},
      onLink: () => {},
      onInsertTable: () => {},
      onImage: () => {},
      onTaskList: () => {},
    })
  );
  assert.match(html, /Alt\+Shift\+B/);
  assert.match(html, /Alt\+Shift\+I/);
  assert.match(html, /Alt\+Shift\+C/);
  assert.match(html, /Alt\+Shift\+K/);
  assert.match(html, /Alt\+Shift\+T/);
  assert.match(html, /Alt\+Shift\+X/);
  assert.match(html, /Insert image.*Alt\+Shift\+G/);

  const withPicker = renderToStaticMarkup(
    createElement(EditorToolbar, {
      t: ONE_DARK_PRO_THEMES['one-dark-pro'],
      tablePickerOpen: true,
      onToggleTablePicker: () => {},
      onCloseTablePicker: () => {},
      onBold: () => {},
      onItalic: () => {},
      onCode: () => {},
      onLink: () => {},
      onInsertTable: () => {},
      onImage: () => {},
      onTaskList: () => {},
    })
  );
  const cellMatches = withPicker.match(/columns by \d+ rows/g) ?? [];
  assert.equal(cellMatches.length, 36);
});

test('mixed paste replaces the selection and leaves the image insertion point after the text', () => {
  const result = applyTextEdit('a OLD b', mixedPasteText('one\r\ntwo', 2, 5));
  assert.deepEqual(result, { text: 'a one\ntwo b', selectionStart: 9, selectionEnd: 9 });
});
