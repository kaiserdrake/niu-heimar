import type { Terminal } from '@xterm/xterm';

const MAX_BASE64_LENGTH = 1_400_000;

/**
 * OSC 52: how full-screen programs copy to the clipboard. xterm.js ignores it by default.
 * Write only: a program can never read the clipboard. `allowed` limits writes to the pane in use,
 * so output in a background terminal cannot replace the clipboard.
 */
export function addClipboardWrites(term: Terminal, allowed: () => boolean, write: (text: string) => void): void {
  term.parser.registerOscHandler(52, data => {
    const payload = data.slice(data.indexOf(';') + 1);
    if (!data.includes(';') || !payload || payload === '?' || payload.length > MAX_BASE64_LENGTH || !allowed()) return true;
    try {
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      write(new TextDecoder().decode(bytes));
    } catch {
      // Not base64: leave the clipboard alone.
    }
    return true;
  });
}
