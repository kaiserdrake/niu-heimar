const attachment = /\.(?:png|jpe?g|gif|webp|heic|heif|pdf|mp4|mov|mp3|m4a|wav)$/i;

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
