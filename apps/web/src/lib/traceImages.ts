export function traceImageUrl(sessionId: string, source: string) {
  let src = source.replace(/^<(.+)>$/, '$1').replace(/\s+"[^"]*"$/, '');
  if (/^file:\/\/\//i.test(src)) src = src.slice(7);
  if (src.startsWith('//') || (/^[a-z][\w+.-]*:/i.test(src) && !/^upload:att-[a-f0-9-]+\/[\w.-]+$/.test(src) && !/^embedded:[a-f0-9]{64}$/.test(src))) return null;
  try { src = decodeURIComponent(src); } catch { /* literal percent in filename */ }
  return '/api/sessions/' + encodeURIComponent(sessionId) + '/trace-image?src=' + encodeURIComponent(src);
}

// Preserve the original clickable/copyable path. Markdown already renders its own
// images, and an upload's staged PTY path may be outside the session.
export function tracePaths(text: string) {
  const paths = new Set<string>();
  const remaining = text
    .replace(/^- image \[(att-[a-f0-9-]+)\]: ([\w.-]+) .* -> .*$/gm, (_, id, name) => {
      paths.add('upload:' + id + '/' + name);
      return '';
    })
    .replace(/^- image: .* -> (.+)$/gm, (_, path) => { paths.add(path); return ''; })
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)|(?:https?:)?\/\/\S+/gi, ' ');
  const pattern = /(?:^|[\s(\[<])(?:[`"']([^`"'\n]+?\.(?:png|jpe?g|webp|gif|bmp|svg|avif|ico))[`"']|([^\s<>"'`()[\]]+?\.(?:png|jpe?g|webp|gif|bmp|svg|avif|ico)))(?=$|[\s.,!?:;)>\]])/gi;
  for (const match of remaining.matchAll(pattern)) paths.add(match[1] || match[2]);
  return [...paths];
}
