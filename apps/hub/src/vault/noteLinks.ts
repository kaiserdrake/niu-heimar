import path from 'node:path';

const attachment = /\.(?:png|jpe?g|gif|webp|heic|heif|pdf|mp4|mov|mp3|m4a|wav)$/i;

/**
 * Rewrites the relative `](target)` links and `[ref]: target` definitions of text that sat in
 * `fromDir` and now sits in `toDir` (vault-relative). `moved` says where the file a link named is
 * now; undefined leaves the link alone. Code and wikilinks are never touched.
 */
export function rebaseLinks(markdown: string, fromDir: string, toDir: string,
  moved: (file: string) => string | undefined): string {
  const rebase = (target: string): string => {
    if (target.startsWith('<')) return `<${rebase(target.slice(1, -1))}>`;
    const [, raw, fragment = ''] = /^([^#]*)(#.*)?$/.exec(target)!;
    if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/)|\\/i.test(raw)) return target;
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // A literal percent sign in a file name.
    }
    const file = path.posix.join(fromDir, decoded);
    const next = file.startsWith('..') ? undefined : moved(file);
    if (next === undefined || path.posix.join(toDir, decoded) === next) return target;
    return encodeURI(path.posix.relative(toDir, next))
      .replace(/[()#?]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()) + fragment;
  };
  let fence = '';
  return markdown.split('\n').map(line => {
    const delimiter = /^\s*(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ''));
    if (fence) {
      if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      return line;
    }
    if (delimiter) {
      fence = delimiter[1];
      return line;
    }
    const definition = /^( {0,3}\[[^\]^]+\]:[ \t]+)(<[^<>]*>|\S+)([\s\S]*)$/.exec(line);
    if (definition) return definition[1] + rebase(definition[2]) + definition[3];
    return line.replace(
      /(`+)[\s\S]*?\1|(\]\()(<[^<>]*>|(?:[^()\s]|\([^()\s]*\))+)(?=(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))/g,
      (match, code, open: string, target: string) => code ? match : open + rebase(target));
  }).join('\n');
}

function markdownTarget(href: string): string {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href) || !/\.md(?:#.*)?$/i.test(href)) return '';
  const target = href.replace(/#.*$/, '').replace(/^(\.\.?\/)+/, '').replace(/\.md$/i, '');
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

function collectInlineLinks(line: string, links: Set<string>) {
  // Use the reader's token order: code, emphasis, images, Markdown links, wikilinks.
  const tokens = /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w))|(\*(?!\s)[^*\n]+?(?<!\s)\*|(?<!\w)_[^_\n]+_(?!\w))|!\[[^\]\n]*\]\([^)\n]*\)|\[[^\]\n]+\]\(([^)\s]+)\)|!?\[\[([^\[\]]+)\]\]/g;
  for (const [, , bold, , href, wiki] of line.matchAll(tokens)) {
    if (bold) collectInlineLinks(bold.slice(2, -2), links);
    // The table renderer accepts an escaped alias separator as well as a plain pipe.
    const ref = wiki?.split(/\\?\|/, 1)[0];
    const target = ref === undefined ? href && markdownTarget(href) : ref.split('#', 1)[0].trim();
    if (target && !attachment.test(target)) links.add(target);
  }
}

/** Extract the note targets from a saved Markdown body, in first-seen order. */
export function extractNoteLinks(markdown: string): string[] {
  const links = new Set<string>();
  let fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      const trimmed = line.trim();
      if (trimmed.startsWith(fence) && /^[`~]+$/.test(trimmed)) fence = '';
      continue;
    }
    const opening = /^\s*(`{3,}|~{3,})/.exec(line);
    if (opening) fence = opening[1];
    else collectInlineLinks(line, links);
  }
  return [...links];
}
