import React, { createContext, useContext, useMemo, useState } from 'react';
import { Check, Copy, Terminal } from 'lucide-react';
import type { ThemePalette } from '../../theme';

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'finally', 'for', 'from', 'function', 'if',
  'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'of', 'private',
  'protected', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this', 'throw',
  'try', 'type', 'typeof', 'var', 'void', 'while', 'yield',
  // Python / Rust / Shell / SQL
  'def', 'elif', 'except', 'lambda', 'pass', 'raise', 'with', 'as', 'and', 'or', 'not',
  'fn', 'impl', 'match', 'mod', 'mut', 'pub', 'ref', 'self', 'struct', 'trait', 'use', 'where',
  'then', 'fi', 'done', 'esac', 'echo', 'export', 'local', 'select', 'insert', 'update', 'values',
]);

const CODE_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'None', 'True', 'False']);

function highlightCode(code: string, lang: string, t: ThemePalette): React.ReactNode[] {
  const isHashComment = /^(sh|bash|zsh|shell|py|python|yaml|yml|toml|rb|ruby|dockerfile|env|ini|conf)?$/.test(lang);
  const tokenRegex = new RegExp(
    [
      // 1: Block or line comments
      `(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*${isHashComment ? '|(?<=^|[\\s;])#[^\\n]*' : ''})`,
      // 2: Strings (double, single, backtick)
      `("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)`,
      // 3: Paths / URLs
      `((?:https?:\\/\\/|~\\/|\\.\\.?\\/|\\/(?:[\\w.-]+\\/)+)[\\w./:@#?=&%~+-]+)`,
      // 4: Numbers / hex / units
      `(\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:px|rem|em|vh|vw|ms|s|%|kB|MB|GB)?)\\b)`,
      // 5: CLI flags (--foo, -x)
      `((?<=^|\\s)--?[a-zA-Z][\\w-]*)`,
      // 6: Identifiers
      `(\\b[A-Za-z_$][\\w$]*\\b)`,
    ].join('|'),
    'gm'
  );

  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;

  while ((m = tokenRegex.exec(code)) !== null) {
    if (m.index > last) nodes.push(code.slice(last, m.index));
    const tok = m[0];
    const key = `c-${k++}`;
    const after = code.slice(m.index + tok.length);

    if (m[1]) {
      nodes.push(
        <span key={key} className="italic" style={{ color: t.textMuted }}>
          {tok}
        </span>
      );
    } else if (m[2]) {
      // JSON / object property key ("foo":)
      const isKey = /^\s*:/.test(after);
      nodes.push(
        <span key={key} style={{ color: isKey ? t.red : t.green }}>
          {tok}
        </span>
      );
    } else if (m[3]) {
      nodes.push(
        <span key={key} style={{ color: t.cyan }}>
          {tok}
        </span>
      );
    } else if (m[4]) {
      nodes.push(
        <span key={key} style={{ color: t.yellow }}>
          {tok}
        </span>
      );
    } else if (m[5]) {
      nodes.push(
        <span key={key} style={{ color: t.purple }}>
          {tok}
        </span>
      );
    } else if (m[6]) {
      if (CODE_KEYWORDS.has(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.purple }}>
            {tok}
          </span>
        );
      } else if (CODE_LITERALS.has(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.yellow }}>
            {tok}
          </span>
        );
      } else if (/^\s*\(/.test(after)) {
        nodes.push(
          <span key={key} style={{ color: t.blue }}>
            {tok}
          </span>
        );
      } else if (/^\s*:/.test(after)) {
        nodes.push(
          <span key={key} style={{ color: t.cyan }}>
            {tok}
          </span>
        );
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.yellow }}>
            {tok}
          </span>
        );
      } else {
        nodes.push(tok);
      }
    }
    last = m.index + tok.length;
  }

  if (last < code.length) nodes.push(code.slice(last));
  return nodes;
}

export const TerminalSendContext = createContext<((code: string) => void) | null>(null);

export function CopyableCodeBlock({ lang, code, t }: { lang: string; code: string; t: ThemePalette }) {
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const sendToTerminal = useContext(TerminalSendContext);
  const highlighted = useMemo(() => highlightCode(code, lang, t), [code, lang, t]);
  return (
    <div
      className="rounded-md overflow-hidden font-mono text-[length:var(--niu-font-size)]"
      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
    >
      <div
        className="px-2.5 py-1 flex items-center justify-between text-[length:calc(var(--niu-font-size)*0.9)]"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
      >
        <span>{lang || 'output'}</span>
        <div data-search-skip className="flex items-center gap-2.5">
          {sendToTerminal && (
            <button
              type="button"
              onClick={() => {
                sendToTerminal(code);
                setSent(true);
                window.setTimeout(() => setSent(false), 1600);
              }}
              className="flex items-center gap-1 hover:opacity-80"
              style={{ color: sent ? t.green : t.textSecondary }}
              title="Paste directly into Terminal view (without auto-running)"
            >
              {sent ? <Check className="w-3 h-3" /> : <Terminal className="w-3 h-3" />}
              <span>{sent ? 'Sent' : 'Term'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }}
            className="flex items-center gap-1 hover:opacity-80"
            style={{ color: copied ? t.green : t.textSecondary }}
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre className="p-2.5 overflow-x-auto leading-relaxed" style={{ color: t.textPrimary }}>
        {highlighted}
      </pre>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Lightweight Markdown (no HTML, no innerHTML): headings, lists, quotes, rules,
// GFM-style pipe tables, paragraphs, and inline code / bold / italic / links,
// plus syntax coloring for paths, URLs, quoted values, CLI flags, numbers, and
// status/boolean literals in assistant Stream output.
// ----------------------------------------------------------------------------

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

/** How `[[wikilinks]]` behave. Without it (chat), they stay plain text. */
export interface WikilinkHandler {
  open: (target: string) => void;
  isMissing?: (target: string) => boolean;
}

function renderWikilink(target: string, label: string, t: ThemePalette, wl: WikilinkHandler, key: string) {
  const missing = wl.isMissing?.(target) ?? false;
  return (
    <button
      key={key}
      type="button"
      onClick={() => wl.open(target)}
      className="underline underline-offset-2 hover:opacity-80 text-left"
      style={{ color: missing ? t.textMuted : t.purple, textDecorationStyle: missing ? 'dashed' : 'solid' }}
      title={missing ? `Create note “${target}”` : `Open ${target}`}
    >
      {label}
    </button>
  );
}

function renderPlainWithSyntax(text: string, t: ThemePalette, keyPrefix: string): React.ReactNode[] {
  const syntaxRegex = new RegExp(
    [
      // 1: URLs
      `(https?:\\/\\/[^\\s)<>"']+)`,
      // 2: File paths (~/..., /foo/bar.ts:12-34, ./foo/bar, apps/web/src/App.tsx:10)
      `((?:~\\/|\\.\\.?\\/|\\/(?:[\\w.-]+\\/)+|(?:[\\w.-]+\\/)+)[\\w.-]+(?:\\.[a-zA-Z0-9]{1,8})?(?::\\d+(?:-\\d+)?|#L\\d+(?:-L\\d+)?)?)`,
      // 3: Standalone filenames with common code extensions (App.tsx:12, server.ts, package.json)
      `(\\b[\\w-]+\\.(?:tsx?|jsx?|css|scss|html|json|md|yml|yaml|toml|sh|rs|py|go|sql|env)(?::\\d+(?:-\\d+)?)?\\b)`,
      // 4: Quoted strings/values ("..." or '...')
      `("(?:\\\\.|[^"\\\\\\n]){1,120}"|(?<!\\w)'(?:\\\\.|[^'\\\\\\n]){1,120}'(?!\\w))`,
      // 5: CLI flags (--flag, --foo-bar)
      `((?<=^|[\\s(])--[a-zA-Z][\\w-]*)`,
      // 6: Numbers with units, percentages, hex, HTTP status, or exit codes
      `(\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:px|rem|em|vh|vw|ms|s|%|kB|MB|GB)|[245]\\d{2}(?=\\s|$))\\b)`,
      // 7: Booleans / nullish literals
      `(\\b(?:true|false|null|undefined)\\b)`,
      // 8: Status glyphs (✓, ✔, ✗, ●)
      `([✓✔✗●])`,
      // 9: Slash commands (/view, /spawn, /skills, /delegate, /commit, etc.)
      `((?<=^|[\\s(])\\/[a-zA-Z][\\w:-]*(?![\\w./-]))`,
    ].join('|'),
    'g'
  );

  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = syntaxRegex.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-s${idx++}`;

    if (m[1]) {
      out.push(
        <a
          key={key}
          href={tok}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:opacity-80"
          style={{ color: t.blue }}
        >
          {tok}
        </a>
      );
    } else if (m[2] || m[3]) {
      out.push(
        <span
          key={key}
          className="px-1 rounded text-[1em]"
          style={{ backgroundColor: `${t.cyan}14`, color: t.cyan }}
        >
          {tok}
        </span>
      );
    } else if (m[4]) {
      out.push(
        <span key={key} style={{ color: t.green }}>
          {tok}
        </span>
      );
    } else if (m[5]) {
      out.push(
        <span key={key} style={{ color: t.purple }}>
          {tok}
        </span>
      );
    } else if (m[6] || m[7]) {
      out.push(
        <span key={key} style={{ color: t.yellow }}>
          {tok}
        </span>
      );
    } else if (m[8]) {
      const glyphColor = tok === '✗' ? t.red : tok === '●' ? t.blue : t.green;
      out.push(
        <span key={key} style={{ color: glyphColor }}>
          {tok}
        </span>
      );
    } else if (m[9]) {
      out.push(
        <span
          key={key}
          className="px-1.5 py-0.5 rounded font-mono text-[1em] font-semibold"
          style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
        >
          {tok}
        </span>
      );
    }
    last = m.index + tok.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderInlineMarkdown(
  text: string,
  t: ThemePalette,
  keyPrefix: string,
  wl?: WikilinkHandler
): React.ReactNode[] {
  // Underscore emphasis needs non-word characters around it so snake_case identifiers stay intact.
  const pattern =
    /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w))|(\*(?!\s)[^*\n]+?(?<!\s)\*|(?<!\w)_[^_\n]+_(?!\w))|(\[[^\]\n]+\]\([^)\s]+\))|(\[\[[^[\]\n]+\]\])/g;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(...renderPlainWithSyntax(text.slice(last, m.index), t, `${keyPrefix}-p${i}`));
    }
    const token = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (m[1]) {
      const inner = token.slice(1, -1);
      const isVal = /^(true|false|null|undefined|\d+(?:\.\d+)?(?:px|%|ms|s|kB|MB)?)$/.test(inner.trim());
      const isPath = /^(~\/|\.\.?\/|\/[\w.-]+\/|[\w.-]+\/[\w./-]+|[\w-]+\.(?:tsx?|jsx?|css|html|json|md|sh|rs|py|go))$/.test(inner.trim());
      nodes.push(
        <code
          key={key}
          className="px-1 rounded text-[1em]"
          style={{
            backgroundColor: t.bgElevated,
            color: isVal ? t.yellow : isPath ? t.blue : t.cyan,
          }}
        >
          {inner}
        </code>
      );
    } else if (m[2]) {
      nodes.push(
        <strong key={key} className="font-semibold" style={{ color: t.textPrimary }}>
          {wl
            ? renderInlineMarkdown(token.slice(2, -2), t, `${key}-b`, wl)
            : renderPlainWithSyntax(token.slice(2, -2), t, `${key}-b`)}
        </strong>
      );
    } else if (m[3]) {
      nodes.push(<em key={key}>{renderPlainWithSyntax(token.slice(1, -1), t, `${key}-e`)}</em>);
    } else if (m[4]) {
      const close = token.indexOf('](');
      const label = token.slice(1, close);
      const href = token.slice(close + 2, -1);
      if (SAFE_HREF.test(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:opacity-80"
            style={{ color: t.blue }}
          >
            {label}
          </a>
        );
      } else if (wl && !/^[a-z][a-z0-9+.-]*:/i.test(href) && /\.md(#.*)?$/i.test(href)) {
        // Relative vault link.
        const target = href.replace(/#.*$/, '').replace(/^(\.\.?\/)+/, '').replace(/\.md$/i, '');
        nodes.push(renderWikilink(safeDecode(target), label, t, wl, key));
      } else {
        nodes.push(label);
      }
    } else if (m[5]) {
      if (wl) {
        const [ref, alias] = token.slice(2, -2).split('|');
        const target = ref.split('#')[0].trim();
        nodes.push(target ? renderWikilink(target, (alias || ref).trim(), t, wl, key) : token);
      } else {
        nodes.push(...renderPlainWithSyntax(token, t, `${key}-w`));
      }
    }
    last = m.index + token.length;
  }
  if (last < text.length) {
    nodes.push(...renderPlainWithSyntax(text.slice(last), t, `${keyPrefix}-tail`));
  }
  return nodes;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

interface ListItem {
  depth: number;
  ordered: boolean;
  checked?: boolean;
  text: string;
}

export function MarkdownText({ text, t, wikilinks }: { text: string; t: ThemePalette; wikilinks?: WikilinkHandler }) {
  const blocks = useMemo(() => {
    type Block =
      | { kind: 'heading'; level: number; text: string }
      | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
      | { kind: 'quote'; lines: string[] }
      | { kind: 'rule' }
      | { kind: 'table'; header: string[]; rows: string[][] }
      | { kind: 'para'; lines: string[] };

    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const out: Block[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (heading) {
        out.push({ kind: 'heading', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '') });
        i++;
        continue;
      }

      if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
        out.push({ kind: 'rule' });
        i++;
        continue;
      }

      // GFM table: header row followed by a |---|---| separator row
      if (trimmed.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
        const header = splitTableRow(trimmed);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        out.push({ kind: 'table', header, rows });
        continue;
      }

      const first = LIST_ITEM.exec(line);
      if (first) {
        const isOrdered = /\d/.test(first[2]);
        const baseIndent = first[1].length;
        const items: ListItem[] = [];
        while (i < lines.length) {
          const m = LIST_ITEM.exec(lines[i]);
          if (m) {
            const depth = Math.min(4, Math.floor(Math.max(0, m[1].length - baseIndent) / 2));
            const ordered = /\d/.test(m[2]);
            // A top-level marker of the other kind starts a new list.
            if (depth === 0 && ordered !== isOrdered) break;
            const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
            items.push({
              depth,
              ordered,
              checked: task ? task[1] !== ' ' : undefined,
              text: task ? task[2] : m[3],
            });
          } else if (/^\s{2,}\S/.test(lines[i]) && !lines[i].trim().startsWith('>')) {
            // Indented continuation of the item above.
            items[items.length - 1].text += ` ${lines[i].trim()}`;
          } else {
            break;
          }
          i++;
        }
        out.push({ kind: 'list', ordered: isOrdered, start: isOrdered ? parseInt(first[2], 10) : 1, items });
        continue;
      }

      if (trimmed.startsWith('>')) {
        const quoted: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoted.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        out.push({ kind: 'quote', lines: quoted });
        continue;
      }

      const para: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!cur || /^(#{1,6})\s+/.test(cur) || /^[-*+]\s+/.test(cur) || /^\d+[.)]\s+/.test(cur) || cur.startsWith('>')) break;
        para.push(lines[i]);
        i++;
      }
      if (para.length === 0) {
        // Unrecognised single line (e.g. a lone '|'): consume it so the loop always advances
        para.push(lines[i]);
        i++;
      }
      out.push({ kind: 'para', lines: para });
    }
    return out;
  }, [text]);

  const headingSize = ['text-[length:calc(var(--niu-font-size)*1.2)]', 'text-[length:calc(var(--niu-font-size)*1.1)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]'];

  return (
    <div className="space-y-2 text-[length:var(--niu-font-size)] leading-[1.6]" style={{ color: t.textPrimary }}>
      {blocks.map((b, bi) => {
        const k = `b${bi}`;
        if (b.kind === 'heading') {
          return (
            <div key={k} className={`font-bold ${headingSize[b.level - 1]} pt-1`} style={{ color: t.textPrimary }}>
              {renderInlineMarkdown(b.text, t, k, wikilinks)}
            </div>
          );
        }
        if (b.kind === 'rule') {
          return <hr key={k} style={{ borderColor: t.borderSubtle }} />;
        }
        if (b.kind === 'list') {
          const ListTag = b.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={k}
              start={b.ordered ? b.start : undefined}
              className={`pl-5 space-y-0.5 ${b.ordered ? 'list-decimal' : 'list-disc'}`}
              style={{ color: t.textPrimary }}
            >
              {b.items.map((item, ii) => (
                <li
                  key={ii}
                  style={{
                    marginLeft: item.depth ? `${item.depth * 1.25}rem` : undefined,
                    listStyleType: item.checked !== undefined ? 'none' : item.depth && !item.ordered ? 'circle' : undefined,
                  }}
                >
                  {item.checked !== undefined && (
                    <input type="checkbox" checked={item.checked} readOnly disabled className="mr-1.5 align-middle" />
                  )}
                  {renderInlineMarkdown(item.text, t, `${k}-${ii}`, wikilinks)}
                </li>
              ))}
            </ListTag>
          );
        }
        if (b.kind === 'quote') {
          return (
            <blockquote key={k} className="px-3 py-1 whitespace-pre-wrap" style={{ borderLeft: `2px solid ${t.textMuted}`, color: t.textSecondary }}>
              {renderInlineMarkdown(b.lines.join('\n'), t, k, wikilinks)}
            </blockquote>
          );
        }
        if (b.kind === 'table') {
          return (
            <div key={k} className="overflow-x-auto rounded" style={{ border: `1px solid ${t.borderSubtle}` }}>
              <table className="w-full text-[length:var(--niu-font-size)] border-collapse">
                <thead>
                  <tr style={{ backgroundColor: t.bgChrome }}>
                    {b.header.map((h, hi) => (
                      <th key={hi} className="px-2 py-1 text-left font-semibold" style={{ color: t.textPrimary, borderBottom: `1px solid ${t.borderSubtle}` }}>
                        {renderInlineMarkdown(h, t, `${k}-h${hi}`, wikilinks)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, ri) => (
                    <tr key={ri} style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-2 py-1 align-top" style={{ color: t.textSecondary }}>
                          {renderInlineMarkdown(cell, t, `${k}-${ri}-${ci}`, wikilinks)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <div key={k} className="whitespace-pre-wrap break-words">
            {renderInlineMarkdown(b.lines.join('\n'), t, k, wikilinks)}
          </div>
        );
      })}
    </div>
  );
}

/** A whole note body: fenced code blocks, everything else through MarkdownText. */
export function Markdown({
  text,
  t,
  onWikilink,
  isMissingLink,
}: {
  text: string;
  t: ThemePalette;
  onWikilink?: (target: string) => void;
  isMissingLink?: (target: string) => boolean;
}) {
  const segments = useMemo(() => {
    const out: Array<{ code: false; text: string } | { code: true; lang: string; text: string }> = [];
    let plain: string[] = [];
    let fence: { mark: string; lang: string; lines: string[] } | null = null;
    const flush = () => {
      if (plain.join('').trim()) out.push({ code: false, text: plain.join('\n') });
      plain = [];
    };
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
      if (fence) {
        const trimmed = line.trim();
        if (trimmed.startsWith(fence.mark) && !trimmed.replace(/[`~]/g, '')) {
          out.push({ code: true, lang: fence.lang, text: fence.lines.join('\n') });
          fence = null;
        } else fence.lines.push(line);
        continue;
      }
      const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
      if (open) {
        flush();
        fence = { mark: open[1], lang: open[2].toLowerCase(), lines: [] };
      } else plain.push(line);
    }
    if (fence) out.push({ code: true, lang: fence.lang, text: fence.lines.join('\n') });
    flush();
    return out;
  }, [text]);

  const wikilinks = onWikilink ? { open: onWikilink, isMissing: isMissingLink } : undefined;

  return (
    <div className="space-y-2">
      {segments.map((seg, i) =>
        seg.code ? (
          <CopyableCodeBlock key={i} lang={seg.lang} code={seg.text} t={t} />
        ) : (
          <MarkdownText key={i} text={seg.text} t={t} wikilinks={wikilinks} />
        )
      )}
    </div>
  );
}
