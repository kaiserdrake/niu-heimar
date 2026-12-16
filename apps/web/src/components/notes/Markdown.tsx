import { attachmentRef } from '../../lib/noteImages';
import { copyTextToClipboard } from '../../lib/clipboard';
import React, { createContext, useContext, useMemo, useState } from 'react';
import { Check, Copy, Terminal } from 'lucide-react';
import type { ThemePalette } from '../../theme';
import { parseMarkdownBlocks } from '../../lib/markdownBlocks';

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

export function CopyableCodeBlock({ lang, code, t, sourceLine }: { sourceLine?: number; lang: string; code: string; t: ThemePalette }) {
  const [copied, setCopied] = useState<boolean | 'failed'>(false);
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
            onClick={async () => {
              setCopied((await copyTextToClipboard(code)) || 'failed');
              window.setTimeout(() => setCopied(false), 1400);
            }}
            className="flex items-center gap-1 hover:opacity-80"
            style={{ color: copied === 'failed' ? t.red : copied ? t.green : t.textSecondary }}
          >
            {copied === true ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            <span>{copied === 'failed' ? 'Copy failed' : copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre data-source-line={sourceLine} className="p-2.5 overflow-x-auto leading-relaxed" style={{ color: t.textPrimary }}>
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
  canCreate?: boolean;
  isMissing?: (target: string) => boolean;
}

function renderWikilink(target: string, label: string, t: ThemePalette, wl: WikilinkHandler, key: string) {
  const missing = wl.isMissing?.(target) ?? false;
  return (
    <button
      key={key}
      type="button"
      disabled={missing && !wl.canCreate}
      onClick={() => wl.open(target)}
      className="underline underline-offset-2 hover:opacity-80 text-left"
      style={{ color: missing ? t.textMuted : t.purple, textDecorationStyle: missing ? 'dashed' : 'solid' }}
      title={!missing ? `Open ${target}` : wl.canCreate ? `Create note “${target}”` : `Missing note “${target}”`}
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

interface ImageOptions {
  thumbnail?: boolean;
  resolveImage?: (src: string, wiki?: boolean) => string | null;
  allowExternalImages?: boolean;
}

export const ImageContext = createContext<ImageOptions>({});
const loadedImages = new Set<string>();

function MarkdownImage({ alt, src, block, wiki }: { wiki?: boolean; alt: string; src: string; block: boolean }) {
  const { resolveImage, allowExternalImages, thumbnail } = useContext(ImageContext);
  const [loaded, setLoaded] = useState(() => loadedImages.has(src));
  const [failed, setFailed] = useState(false);
  const box = 'rounded border px-2 py-1 text-sm ' + (block ? 'block w-fit' : 'inline-block');
  const broken = <span className={box} title="Image unavailable">▧ {alt || 'Image unavailable'}</span>;
  if (failed || !src || /^data:/i.test(src)) return broken;
  let url: string | null;
  if (/^https?:\/\//i.test(src)) {
    let host: string;
    try { host = new URL(src).host; } catch { return broken; }
    if (!allowExternalImages) {
      return <a href={src} target="_blank" rel="noreferrer" className="underline">{alt || 'External image'} · {host}</a>;
    }
    if (!loaded) {
      return (
        <span className={box}>
          External image · {host}{' '}
          <button type="button" className="underline" onClick={() => {
            loadedImages.add(src);
            setLoaded(true);
          }}>Load</button>
        </span>
      );
    }
    url = src;
  } else {
    url = resolveImage?.(src, wiki) ?? null;
  }
  if (!url || /^data:/i.test(url)) return broken;
  return (
    <a href={url} target="_blank" rel="noreferrer" className={block ? 'block w-fit max-w-full' : 'inline'}>
      <img src={url} alt={alt} loading={thumbnail ? 'lazy' : undefined} referrerPolicy="no-referrer" onError={() => setFailed(true)}
        style={{
          maxWidth: thumbnail ? 'min(100%, 320px)' : '100%',
          display: block ? 'block' : 'inline',
          ...(thumbnail && { maxHeight: 220, objectFit: 'contain' }),
        }} />
    </a>
  );
}

function WikiAttachment({ target, label, token, embed, block }: {
  target: string; label: string; token: string; embed: boolean; block: boolean;
}) {
  const { resolveImage, thumbnail } = useContext(ImageContext);
  if (!resolveImage || thumbnail) return <>{token}</>;
  const url = resolveImage(target, true);
  if (!url) return <span title="Attachment unavailable">{label}</span>;
  if (embed && /\.(png|jpe?g|gif|webp)$/i.test(target)) {
    return <MarkdownImage src={target} alt={label} block={block} wiki />;
  }
  return <a className="underline" href={url} download>{label}</a>;
}

function renderInlineMarkdown(
  text: string,
  t: ThemePalette,
  keyPrefix: string,
  wl?: WikilinkHandler
): React.ReactNode[] {
  // Underscore emphasis needs non-word characters around it so snake_case identifiers stay intact.
  const pattern =
    /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w))|(\*(?!\s)[^*\n]+?(?<!\s)\*|(?<!\w)_[^_\n]+_(?!\w))|(!\[[^\]\n]*\]\([^)\n]*\))|(\[[^\]\n]+\]\([^)\s]+\))|(!?\[\[[^[\]\n]+\]\])/g;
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
      const inner = token.slice(m[1].length, -m[1].length);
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
      const src = token.slice(close + 2, -1).trim();
      const lineStart = text.lastIndexOf('\n', m.index - 1) + 1;
      const lineEnd = text.indexOf('\n', m.index + token.length);
      const block = text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim() === token;
      nodes.push(<MarkdownImage key={key + src} src={src} alt={token.slice(2, close)} block={block} />);
    } else if (m[5]) {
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
      } else if (wl && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href) && /\.md(#.*)?$/i.test(href)) {
        // Relative vault link.
        const target = href.replace(/#.*$/, '').replace(/^(\.\.?\/)+/, '').replace(/\.md$/i, '');
        nodes.push(renderWikilink(safeDecode(target), label, t, wl, key));
      } else {
        nodes.push(label);
      }
    } else if (m[6]) {
      const embed = token.startsWith('!');
      const [ref, alias] = token.slice(embed ? 3 : 2, -2).split(/\\?\|/);
      const target = ref.split('#')[0].trim();
      const label = (alias || ref).trim();
      if (attachmentRef.test(target)) {
        const end = text.indexOf('\n', m.index);
        const block = text.slice(text.lastIndexOf('\n', m.index - 1) + 1, end < 0 ? undefined : end).trim() === token;
        nodes.push(<WikiAttachment key={key + token} {...{ target, label, token, embed, block }} />);
      } else if (wl) {
        nodes.push(target ? renderWikilink(target, label, t, wl, key) : token);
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

export function MarkdownText({ text, t, wikilinks, firstLine }: { firstLine?: number; text: string; t: ThemePalette; wikilinks?: WikilinkHandler }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text, firstLine), [text, firstLine]);

  const headingSize = ['text-[length:calc(var(--niu-font-size)*1.2)]', 'text-[length:calc(var(--niu-font-size)*1.1)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]'];

  return (
    <div className="space-y-2 text-[length:var(--niu-font-size)] leading-[1.6]" style={{ color: t.textPrimary }}>
      {blocks.map((b, bi) => {
        const k = `b${bi}`;
        if (b.kind === 'heading') {
          return (
            <div key={k} data-source-line={b.sourceLine} className={`font-bold ${headingSize[b.level - 1]} pt-1`} style={{ color: t.textPrimary }}>
              {renderInlineMarkdown(b.text, t, k, wikilinks)}
            </div>
          );
        }
        if (b.kind === 'rule') {
          return <hr key={k} data-source-line={b.sourceLine} style={{ borderColor: t.borderSubtle }} />;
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
                  data-source-line={item.sourceLine}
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
            <blockquote key={k} data-source-line={b.sourceLine} className="px-3 py-1 whitespace-pre-wrap" style={{ borderLeft: `2px solid ${t.textMuted}`, color: t.textSecondary }}>
              {renderInlineMarkdown(b.lines.join('\n'), t, k, wikilinks)}
            </blockquote>
          );
        }
        if (b.kind === 'table') {
          return (
            <div key={k} className="overflow-x-auto rounded" style={{ border: `1px solid ${t.borderSubtle}` }}>
              <table className="w-full text-[length:var(--niu-font-size)] border-collapse">
                <thead>
                  <tr data-source-line={b.sourceLine} style={{ backgroundColor: t.bgChrome }}>
                    {b.header.map((h, hi) => (
                      <th key={hi} className="px-2 py-1 text-left font-semibold" style={{ color: t.textPrimary, borderBottom: `1px solid ${t.borderSubtle}`, textAlign: b.alignments[hi] }}>
                        {renderInlineMarkdown(h, t, `${k}-h${hi}`, wikilinks)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, ri) => (
                    <tr key={ri} data-source-line={b.sourceLine === undefined ? undefined : b.sourceLine + 2 + ri} style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-2 py-1 align-top" style={{ color: t.textSecondary, textAlign: b.alignments[ci] }}>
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
          <div key={k} data-source-line={b.sourceLine} className="whitespace-pre-wrap break-words">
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
  canCreateLink = true,
  resolveImage,
  allowExternalImages,
}: ImageOptions & {
  text: string;
  t: ThemePalette;
  onWikilink?: (target: string) => void;
  canCreateLink?: boolean;
  isMissingLink?: (target: string) => boolean;
}) {
  const segments = useMemo(() => {
    const out: Array<{ firstLine: number; text: string; lang?: string }> = [];
    let firstLine = 1;
    let plain: string[] = [];
    let fence: { mark: string; lang: string; lines: string[] } | null = null;
    const flush = () => {
      if (plain.join('').trim()) out.push({ firstLine, text: plain.join('\n') });
      plain = [];
    };
    for (const [index, line] of text.replace(/\r\n/g, '\n').split('\n').entries()) {
      if (fence) {
        const trimmed = line.trim();
        if (trimmed.startsWith(fence.mark) && !trimmed.replace(/[`~]/g, '')) {
          out.push({ firstLine, lang: fence.lang, text: fence.lines.join('\n') });
          fence = null;
          firstLine = index + 2;
        } else fence.lines.push(line);
        continue;
      }
      const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
      if (open) {
        flush();
        firstLine = index + 1;
        fence = { mark: open[1], lang: open[2].toLowerCase(), lines: [] };
      } else plain.push(line);
    }
    if (fence) out.push({ firstLine, lang: fence.lang, text: fence.lines.join('\n') });
    flush();
    return out;
  }, [text]);

  const wikilinks = onWikilink ? { open: onWikilink, isMissing: isMissingLink, canCreate: canCreateLink } : undefined;

  return (
    <ImageContext.Provider value={{ resolveImage, allowExternalImages }}>
      <div className="space-y-2">
        {segments.map((seg, i) =>
          seg.lang !== undefined ? (
            <CopyableCodeBlock key={i} sourceLine={seg.firstLine} lang={seg.lang} code={seg.text} t={t} />
          ) : (
            <MarkdownText key={i} firstLine={seg.firstLine} text={seg.text} t={t} wikilinks={wikilinks} />
          )
        )}
      </div>
    </ImageContext.Provider>
  );
}
