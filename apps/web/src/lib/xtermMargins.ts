import type { Terminal } from '@xterm/xterm';

/**
 * Left/right margins (DECLRMM, DECSLRM) for line insert, delete and scroll, which xterm.js lacks.
 * herdr-core reports them as supported, so programs such as nvim use them to scroll one vertical
 * split. Without this, both splits move and the screen is garbled.
 *
 * Uses xterm.js internals (checked against 5.5.0): there is no public way to edit buffer cells.
 */
export function addLeftRightMargins(term: Terminal): void {
  const core = (term as any)._core;
  let enabled = false;
  let left = 0;
  let right = Infinity;
  const reset = (on: boolean) => { enabled = on; left = 0; right = Infinity; };

  // Returning false lets xterm.js handle the sequence as usual.
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, params => {
    if (params.includes(69)) reset(true);
    return false;
  });
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, params => {
    if (params.includes(69)) reset(false);
    return false;
  });
  term.parser.registerEscHandler({ final: 'c' }, () => { reset(false); return false; });

  // While margin mode is on, CSI s sets the margins instead of saving the cursor.
  term.parser.registerCsiHandler({ final: 's' }, params => {
    if (!enabled) return false;
    const from = (Number(params[0]) || 1) - 1;
    const to = Math.min(Number(params[1]) || term.cols, term.cols) - 1;
    if (from < to) {
      left = from;
      right = to;
      const buffer = core._bufferService.buffer;
      buffer.x = 0;
      buffer.y = 0;
    }
    return true;
  });

  // L/M insert and delete lines at the cursor. S/T scroll the whole region up and down.
  for (const final of ['L', 'M', 'S', 'T']) {
    term.parser.registerCsiHandler({ final }, params => {
      const last = Math.min(right, term.cols - 1);
      if (!enabled || (left === 0 && last === term.cols - 1)) return false;
      const buffer = core._bufferService.buffer;
      const atCursor = final === 'L' || final === 'M';
      if (atCursor && (buffer.y < buffer.scrollTop || buffer.y > buffer.scrollBottom ||
          buffer.x < left || buffer.x > last)) return true;
      const top: number = atCursor ? buffer.y : buffer.scrollTop;
      const bottom: number = buffer.scrollBottom;
      const count = Math.min(Number(params[0]) || 1, bottom - top + 1);
      const up = final === 'M' || final === 'S';
      const blank = buffer.getNullCell(core._inputHandler._eraseAttrData());
      for (let i = 0; i <= bottom - top; i++) {
        const row = up ? top + i : bottom - i;
        const from = up ? row + count : row - count;
        const line = buffer.lines.get(buffer.ybase + row);
        if (from >= top && from <= bottom) {
          line.copyCellsFrom(buffer.lines.get(buffer.ybase + from), left, left, last - left + 1, false);
        } else {
          line.replaceCells(left, last + 1, blank);
        }
      }
      if (atCursor) buffer.x = left;
      term.refresh(top, bottom);
      return true;
    });
  }
}
