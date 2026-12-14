import { createContext } from 'react';

/**
 * Tells collapsed or truncated transcript parts whether their hidden text matches
 * the open search, so they can unfold. Null while there is nothing to search for.
 */
export type SearchReveal = (...texts: Array<string | undefined>) => boolean;

export const SearchRevealContext = createContext<SearchReveal | null>(null);

export function searchPattern(query: string, caseSensitive: boolean, global = false): RegExp {
  // A newline in the source renders as a space, so let a typed space match either.
  const source = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s');
  return new RegExp(source, `${global ? 'g' : ''}${caseSensitive ? '' : 'i'}`);
}

/**
 * Ranges of every match in the rendered text under `root`, in document order.
 * Inline elements (syntax colors, links) are joined so a match can span them.
 * Subtrees marked `data-search-skip` are ignored.
 */
export function findTextRanges(root: HTMLElement, pattern: RegExp): Range[] {
  const inline = new Map<Element, boolean>();
  const blockOf = (el: Element): Element => {
    let cur = el;
    while (cur !== root && cur.parentElement) {
      let isInline = inline.get(cur);
      if (isInline === undefined) {
        const display = getComputedStyle(cur).display;
        isInline = display.startsWith('inline') || display === 'contents';
        inline.set(cur, isInline);
      }
      if (!isInline) break;
      cur = cur.parentElement;
    }
    return cur;
  };

  const ranges: Range[] = [];
  let block: Element | null = null;
  let nodes: Text[] = [];

  const flush = () => {
    if (nodes.length === 0) return;
    const text = nodes.map((n) => n.data).join('');
    let node = 0;
    let base = 0;
    const locate = (offset: number, isEnd: boolean): [Text, number] => {
      while (node < nodes.length - 1 && (isEnd ? offset > base + nodes[node].length : offset >= base + nodes[node].length)) {
        base += nodes[node].length;
        node++;
      }
      return [nodes[node], offset - base];
    };
    for (const match of text.matchAll(pattern)) {
      const range = document.createRange();
      range.setStart(...locate(match.index, false));
      range.setEnd(...locate(match.index + match[0].length, true));
      ranges.push(range);
    }
    nodes = [];
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement;
    if (!parent || parent.closest('[data-search-skip]')) continue;
    const next = blockOf(parent);
    if (next !== block) {
      flush();
      block = next;
    }
    nodes.push(n);
  }
  flush();
  return ranges;
}

/** Center `range` in the transcript, scrolling sideways inside wide code blocks too. */
export function scrollRangeIntoView(range: Range, scroller: HTMLElement): void {
  // Rects are in zoomed viewport pixels, scroll offsets are not (root View Scale).
  const scale = scroller.getBoundingClientRect().height / scroller.offsetHeight || 1;

  for (let el = range.startContainer.parentElement; el && el !== scroller; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue;
    const overflow = getComputedStyle(el).overflowX;
    if (overflow !== 'auto' && overflow !== 'scroll') continue;
    const match = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (match.left < box.left || match.right > box.right) {
      el.scrollLeft += (match.left - box.left) / scale - el.clientWidth / 3;
    }
  }

  const match = range.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  scroller.scrollTop += (match.top - box.top) / scale - (scroller.clientHeight - match.height / scale) / 2;
}
