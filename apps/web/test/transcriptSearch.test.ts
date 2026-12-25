import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findTextRanges, searchPattern } from '../src/lib/transcriptSearch';

/** Just enough DOM: each block is a list of inline text nodes. */
function fakeDom(blocks: string[][]) {
  const root = { parentElement: null, closest: () => null };
  const texts = blocks.flatMap((parts) => {
    const block = { parentElement: root, closest: () => null, display: 'block' };
    return parts.map((data) => {
      const span = { parentElement: block, closest: () => null, display: 'inline' };
      return { data, length: data.length, parentElement: span };
    });
  });
  let created = 0;
  Object.assign(globalThis, {
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: (el: { display: string }) => el,
    document: {
      createTreeWalker: () => {
        let i = 0;
        return { nextNode: () => texts[i++] ?? null };
      },
      createRange: () => {
        created += 1;
        const range = {
          from: '',
          to: '',
          setStart: (node: { data: string }, offset: number) => { range.from = `${node.data}@${offset}`; },
          setEnd: (node: { data: string }, offset: number) => { range.to = `${node.data}@${offset}`; },
        };
        return range;
      },
    },
  });
  return { root: root as unknown as HTMLElement, created: () => created };
}

const ends = (ranges: Range[]) => ranges.map((r) => {
  const { from, to } = r as unknown as { from: string; to: string };
  return [from, to];
});

test('matches span inline nodes, in document order', () => {
  const { root } = fakeDom([['xa', 'b ab'], ['ab']]);
  assert.deepEqual(ends(findTextRanges(root, searchPattern('ab', false, true))), [
    ['xa@1', 'b ab@1'],
    ['b ab@2', 'b ab@4'],
    ['ab@0', 'ab@2'],
  ]);
});

test('a limit keeps the newest matches and builds no other Range', () => {
  const blocks = [['a', 'aaa'], ['aaaaa'], ['aa']];
  const pattern = searchPattern('a', false, true);
  const all = ends(findTextRanges(fakeDom(blocks).root, pattern));
  assert.equal(all.length, 11);
  for (const limit of [1, 3, 5, 8, 11, 2000]) {
    const dom = fakeDom(blocks);
    assert.deepEqual(ends(findTextRanges(dom.root, pattern, limit)), all.slice(-limit), `limit ${limit}`);
    assert.equal(dom.created(), Math.min(limit, all.length));
  }
});
