import assert from 'node:assert/strict';
import test from 'node:test';
import { convertMarkdown } from '../../../scripts/build-help.mjs';

test('renders headings with unique anchors, paragraphs, and inline formatting', () => {
  const html = convertMarkdown([
    '## Plugin & tools',
    'Use **bold**, *italics*, and `<id>&`.',
    'Continue the paragraph.',
    '',
    '### Plugin & tools',
  ].join('\r\n'));

  assert.equal(html, [
    '<h2 id="plugin-tools">Plugin &amp; tools</h2>',
    '<p>Use <strong>bold</strong>, <em>italics</em>, and <code>&lt;id&gt;&amp;</code>. Continue the paragraph.</p>',
    '<h3 id="plugin-tools-2">Plugin &amp; tools</h3>',
  ].join('\n'));
});

test('escapes HTML in paragraphs, fenced code, and link labels', () => {
  const html = convertMarkdown([
    '<script>alert("hello")</script>',
    '',
    '```html',
    '<button>1 > 0 & 2 < 3</button>',
    '</code></pre><script>alert(1)</script>',
    '',
    '```',
    '',
    '[<img>](./plugins.html#setup) [query](./plugins.html?part=1&view=all)',
    '',
    '[unsafe](javascript:alert) [external](https://example.org) [network](//example.org) [root](/help/)',
  ].join('\n'));

  assert.match(html, /<p>&lt;script&gt;alert\(&quot;hello&quot;\)&lt;\/script&gt;<\/p>/);
  assert.ok(html.includes(
    '<pre><code>&lt;button&gt;1 &gt; 0 &amp; 2 &lt; 3&lt;/button&gt;\n' +
    '&lt;/code&gt;&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;\n</code></pre>',
  ));
  assert.ok(html.includes('<a href="./plugins.html#setup">&lt;img&gt;</a>'));
  assert.ok(html.includes('<a href="./plugins.html?part=1&amp;view=all">query</a>'));
  assert.ok(html.includes('<p>unsafe external network root</p>'));
  assert.doesNotMatch(html, /<script|<img|href="(?:javascript:|https:|\/)/);
});

test('renders nested lists, quotes, thematic breaks, and tables', () => {
  const html = convertMarkdown([
    '3. Start here',
    '   - Nested item',
    '4. Next',
    '',
    '> A **quoted** note',
    '>',
    '> With two paragraphs.',
    '',
    '---',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| `id` | true & false |',
  ].join('\n'));

  assert.ok(html.includes(
    '<ol start="3">\n<li><p>Start here</p>\n<ul>\n<li><p>Nested item</p></li>\n</ul></li>\n' +
    '<li><p>Next</p></li>\n</ol>',
  ));
  assert.ok(html.includes('<blockquote>\n<p>A <strong>quoted</strong> note</p>\n<p>With two paragraphs.</p>\n</blockquote>\n<hr>'));
  assert.ok(html.includes('<thead><tr><th scope="col">Name</th><th scope="col">Value</th></tr></thead>'));
  assert.ok(html.includes('<tr><td><code>id</code></td><td>true &amp; false</td></tr>'));
});
