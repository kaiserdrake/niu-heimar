import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const guides = [
  { source: 'PLUGIN_SPEC.md', output: 'plugins.html', title: 'Plugins' },
];

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => entities[char]);

// Links may be relative paths, queries, or fragments. Exclude URL schemes,
// root-relative paths, and whitespace or backslashes that browsers normalize.
const relativeLink = /^(?!\/|[^/?#]*:)[^\s\\\u0000-\u001f\u007f]+$/;

function inline(text) {
  const tokens = /`([^`]+)`|\[([^\]]+)\]\(([^\s)]+)\)|\*\*(.+?)\*\*|__(.+?)__|\*([^*]+)\*|\b_([^_]+)_\b/g;
  let html = '';
  let end = 0;
  for (const match of text.matchAll(tokens)) {
    const [token, code, label, href, bold, boldUnderscore, italic, italicUnderscore] = match;
    html += escapeHtml(text.slice(end, match.index));
    if (code !== undefined) {
      html += `<code>${escapeHtml(code)}</code>`;
    } else if (label !== undefined) {
      // A link label cannot contain another link.
      const content = inline(label);
      html += relativeLink.test(href) ? `<a href="${escapeHtml(href)}">${content}</a>` : content;
    } else if (bold !== undefined || boldUnderscore !== undefined) {
      html += `<strong>${inline(bold ?? boldUnderscore)}</strong>`;
    } else {
      html += `<em>${inline(italic ?? italicUnderscore)}</em>`;
    }
    end = match.index + token.length;
  }
  return html + escapeHtml(text.slice(end));
}

const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/;
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const quote = /^ {0,3}>[ \t]?/;
const rule = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const listItem = /^( *)([-+*]|\d{1,9}[.)])([ \t]+|$)(.*)$/;

function cells(line) {
  return line.trim().replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTable(lines, index) {
  if (!lines[index]?.includes('|') || !lines[index + 1]?.includes('|')) return false;
  const separators = cells(lines[index + 1]);
  return separators.length === cells(lines[index]).length &&
    separators.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function renderTable(lines, index) {
  const header = cells(lines[index]);
  index += 2;
  const rows = [];
  while (lines[index]?.includes('|') && lines[index].trim() && !heading.test(lines[index]) &&
    !fence.test(lines[index]) && !quote.test(lines[index]) && !listItem.test(lines[index])) {
    const row = cells(lines[index++]);
    rows.push(`<tr>${header.map((_, column) => `<td>${inline(row[column] ?? '')}</td>`).join('')}</tr>`);
  }

  const headers = header.map((cell) => `<th scope="col">${inline(cell)}</th>`).join('');
  return {
    html: `<div class="table"><table><thead><tr>${headers}</tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table></div>`,
    next: index,
  };
}

function renderList(lines, index, usedIds) {
  const first = lines[index].match(listItem);
  const indent = first[1].length;
  const ordered = /^\d/.test(first[2]);
  const tag = ordered ? 'ol' : 'ul';
  const startNumber = Number.parseInt(first[2], 10);
  const start = ordered && startNumber !== 1 ? ` start="${startNumber}"` : '';
  const items = [];
  while (index < lines.length && !rule.test(lines[index])) {
    const item = lines[index].match(listItem);
    if (!item || item[1].length !== indent || /^\d/.test(item[2]) !== ordered) break;
    const contentIndent = indent + item[2].length + Math.max(item[3].length, 1);
    const body = [item[4]];
    index++;
    while (index < lines.length) {
      let next = index;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next === lines.length || lines[next].search(/\S/) < contentIndent) {
        index = next;
        break;
      }
      while (index < next) {
        body.push('');
        index++;
      }
      body.push(lines[index++].slice(contentIndent));
    }
    items.push(`<li>${renderBlocks(body, usedIds)}</li>`);
  }
  return { html: `<${tag}${start}>\n${items.join('\n')}\n</${tag}>`, next: index };
}

function headingId(text, usedIds) {
  const base = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-') || 'section';
  let id = base;
  for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`;
  usedIds.add(id);
  return id;
}

function renderBlocks(lines, usedIds) {
  const blocks = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }

    const codeFence = line.match(fence);
    const title = line.match(heading);
    if (codeFence) {
      const marker = codeFence[1];
      const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`);
      const code = [];
      index++;
      while (index < lines.length && !close.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if (title) {
      const level = title[1].length;
      const content = title[2].replace(/[ \t]+#+$/, '');
      blocks.push(`<h${level} id="${headingId(content, usedIds)}">${inline(content)}</h${level}>`);
      index++;
    } else if (rule.test(line)) {
      blocks.push('<hr>');
      index++;
    } else if (quote.test(line)) {
      const quoted = [];
      while (index < lines.length && quote.test(lines[index])) {
        quoted.push(lines[index++].replace(quote, ''));
      }
      blocks.push(`<blockquote>\n${renderBlocks(quoted, usedIds)}\n</blockquote>`);
    } else if (listItem.test(line)) {
      const list = renderList(lines, index, usedIds);
      blocks.push(list.html);
      index = list.next;
    } else if (isTable(lines, index)) {
      const table = renderTable(lines, index);
      blocks.push(table.html);
      index = table.next;
    } else {
      const paragraph = [line.trim()];
      index++;
      while (index < lines.length && lines[index].trim() && !fence.test(lines[index]) &&
        !heading.test(lines[index]) && !rule.test(lines[index]) && !quote.test(lines[index]) &&
        !listItem.test(lines[index]) && !isTable(lines, index)) {
        paragraph.push(lines[index++].trim());
      }
      blocks.push(`<p>${inline(paragraph.join(' '))}</p>`);
    }
  }
  return blocks.join('\n');
}

export function convertMarkdown(markdown) {
  return renderBlocks(markdown.split(/\r\n?|\n/), new Set());
}

function page(title, markdown) {
  return `<!doctype html>
<!-- Generated by scripts/build-help.mjs from docs. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} | niu-heimar Help</title>
<style>
  :root {
    color-scheme: light dark;
    --text: #242923;
    --background: #f8f9f5;
    --muted: #edf0e8;
    --border: #bdc7b9;
    --link: #285d47;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --text: #e3e9e1;
      --background: #181e19;
      --muted: #242d25;
      --border: #546454;
      --link: #a2d8ba;
    }
  }
  body {
    margin: 0;
    background: var(--background);
    color: var(--text);
    font: 1rem/1.65 system-ui, sans-serif;
  }
  main, nav { max-width: 46rem; margin-inline: auto; padding-inline: 1.25rem; }
  nav { padding-block: 2rem 0.75rem; }
  main { padding-bottom: 3rem; }
  a { color: var(--link); text-underline-offset: 0.18em; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.2; }
  h1 { font-size: 2.5rem; margin: 0 0 1.75rem; }
  h2 { margin-top: 2rem; }
  code { font: 0.9em ui-monospace, monospace; background: var(--muted); }
  p code, td code { overflow-wrap: anywhere; }
  pre, .table { overflow-x: auto; }
  pre { padding: 1rem; background: var(--muted); border: 1px solid var(--border); border-radius: 0.4rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { padding: 0.45rem 0.65rem; text-align: left; border: 1px solid var(--border); }
  th { background: var(--muted); }
  blockquote { margin-inline: 0; padding-inline: 1rem; border-inline-start: 3px solid var(--border); }
  hr { border: 0; border-top: 1px solid var(--border); }
  li > p { margin-block: 0.3em; }
</style>
</head>
<body>
<nav aria-label="Help"><a href="./index.html">Help index</a></nav>
<main>
<h1>${escapeHtml(title)}</h1>
${convertMarkdown(markdown)}
</main>
</body>
</html>
`;
}

function buildHelp(check) {
  const outputDir = new URL('../apps/web/public/help/', import.meta.url);
  if (!check) mkdirSync(outputDir, { recursive: true });
  for (const guide of guides) {
    const source = new URL(`../docs/${guide.source}`, import.meta.url);
    const output = new URL(guide.output, outputDir);
    const expected = page(guide.title, readFileSync(source, 'utf8'));
    if (check) {
      let actual;
      try {
        actual = readFileSync(output, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (actual === expected) continue;
      console.error(`${fileURLToPath(output)} is out of date. Run npm run build:help.`);
      process.exitCode = 1;
    } else {
      writeFileSync(output, expected);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    buildHelp(process.argv.includes('--check'));
  } catch (error) {
    console.error(`Help build failed. ${error.message}`);
    process.exitCode = 1;
  }
}
