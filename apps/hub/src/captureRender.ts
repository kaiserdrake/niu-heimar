// Turns a raw terminal capture log into clean text by replaying it through a headless terminal.
import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/headless';

export const MAX_CAPTURE_LINES = 20_000;
/** Written to the terminal in small pieces, so no single piece can overrun the scrollback margin. */
const PIECE = 4096;
/** How far above the start a prompt redraw may reach and still be part of the capture. */
const REDRAW_LINES = 10;
/** `hc attach --observe` starts every full repaint with this. */
export const PAINT_START = '\x18\x1b[!p';
/** Sequences that would erase captured text. The repaint start marks output that hc dropped. */
const CONTROLS = /(\x1b\[[23]J|\x1bc|\x18\x1b\[!p)/;

export interface CaptureSize { cols: number; rows: number }
export interface RenderInput {
  data: string;
  /** Offset in `data` where the capture begins. Everything before only restores the screen. */
  start: number;
  /** Terminal size from each offset on, in order. */
  sizes: Array<CaptureSize & { at: number }>;
  /** Keep the cursor line. Live terminals drop it: it holds the idle prompt. */
  includeCursorLine: boolean;
}
export interface RenderResult {
  text: string;
  lines: number;
  truncated: boolean;
  /** hc dropped output because it was printed faster than it could be read. */
  skipped: boolean;
}

export async function renderCapture({ data, start, sizes, includeCursorLine }: RenderInput): Promise<RenderResult> {
  const { Terminal: Headless } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless');
  const first = sizes[0] ?? { cols: 200, rows: 120 };
  const term: Terminal = new Headless({
    // Room for the capture plus whatever restored the screen before it.
    cols: first.cols, rows: first.rows, scrollback: MAX_CAPTURE_LINES + 40_000, allowProposedApi: true,
  });
  const write = (text: string) => new Promise<void>(resolve => term.write(text, resolve));
  const alternate = () => term.buffer.active.type === 'alternate';

  // Scroll the visible screen into history instead of erasing it.
  const keepScreen = async () => {
    const buf = term.buffer.normal;
    let used = term.rows;
    while (used > 0 && !buf.getLine(buf.baseY + used - 1)?.translateToString(true)) used--;
    if (!used) return;
    const x = buf.cursorX, y = buf.cursorY;
    await write(`\x1b[r\x1b[${term.rows};1H${'\n'.repeat(used)}\x1b[${y + 1};${x + 1}H`);
  };

  let startLine: number | undefined;
  let anchor = 0;
  let truncated = false;
  let skipped = false;
  const cursorLine = () => term.buffer.normal.baseY + term.buffer.normal.cursorY;
  const begin = () => { startLine = anchor = cursorLine(); };
  const firstLine = () => startLine ?? 0;

  // Shells redraw the prompt above where the capture began (zsh's transient prompt does so on
  // Enter), so the command line moves up. Follow it.
  const follow = () => {
    const line = cursorLine();
    if (startLine !== undefined && !alternate() && line < startLine && line >= anchor - REDRAW_LINES) startLine = line;
    return false; // let the terminal erase as usual
  };
  term.parser.registerCsiHandler({ final: 'J' }, follow);
  term.parser.registerCsiHandler({ final: 'K' }, follow);

  // A resize reflows wrapped lines. A marker follows the start line through it.
  const resize = ({ cols, rows }: CaptureSize) => {
    const marker = startLine === undefined || alternate() ? undefined : term.registerMarker(startLine - cursorLine());
    term.resize(cols, rows);
    if (marker && marker.line >= 0) {
      anchor += marker.line - firstLine();
      startLine = marker.line;
    }
    marker?.dispose();
  };

  const feed = async (chunk: string, started: boolean) => {
    for (const [index, part] of chunk.split(CONTROLS).entries()) {
      if (truncated) return;
      if (index % 2 === 0) {
        for (let at = 0; at < part.length && !truncated; at += PIECE) {
          await write(part.slice(at, at + PIECE));
          if (started && term.buffer.normal.length - firstLine() > MAX_CAPTURE_LINES + term.rows) truncated = true;
        }
        continue;
      }
      if (part === '\x1b[3J') continue; // erase scrollback
      if (part === '\x1bc') { // full reset
        if (alternate()) await write('\x1b[?1049l');
        await keepScreen();
        await write('\x1b[!p\x1b[H');
        continue;
      }
      if (part === PAINT_START) {
        if (started) {
          skipped = true;
          if (alternate()) await write('\x1b[?1049l');
          await keepScreen();
          await write('\x1b[H[... output skipped: printed faster than it could be captured ...]');
          await keepScreen();
        }
        await write(part);
        continue;
      }
      // What is left is ED2, which clears the screen.
      if (alternate()) await write(part);
      else await keepScreen();
    }
  };

  try {
    const cuts = [...new Set([0, start, ...sizes.map(s => s.at), data.length])]
      .filter(at => at >= 0 && at <= data.length).sort((a, b) => a - b);
    for (let i = 0; i < cuts.length; i++) {
      const at = cuts[i];
      for (const size of sizes) {
        if (size.at === at && (size.cols !== term.cols || size.rows !== term.rows)) resize(size);
      }
      if (startLine === undefined && at >= start) begin();
      if (i + 1 < cuts.length) await feed(data.slice(at, cuts[i + 1]), at >= start);
    }

    const lines: string[] = [];
    const collect = (buf: Terminal['buffer']['normal'], from: number, to: number) => {
      for (let i = from; i < to; i++) {
        const line = buf.getLine(i);
        if (!line) continue;
        const text = line.translateToString(!buf.getLine(i + 1)?.isWrapped);
        if (line.isWrapped && lines.length > 0 && i > from) lines[lines.length - 1] += text;
        else lines.push(text);
      }
    };
    const normal = term.buffer.normal;
    collect(normal, firstLine(), Math.min(normal.length, cursorLine() + (includeCursorLine ? 1 : 0)));
    // A full-screen program that is still up: add what it shows.
    if (alternate()) collect(term.buffer.alternate, 0, term.buffer.alternate.length);

    const clean = lines.map(line => line.trimEnd());
    while (clean.length > 0 && !clean[0]) clean.shift();
    while (clean.length > 0 && !clean[clean.length - 1]) clean.pop();
    if (clean.length > MAX_CAPTURE_LINES) {
      clean.length = MAX_CAPTURE_LINES;
      truncated = true;
    }
    return { text: clean.join('\n'), lines: clean.length, truncated, skipped };
  } finally {
    term.dispose();
  }
}
