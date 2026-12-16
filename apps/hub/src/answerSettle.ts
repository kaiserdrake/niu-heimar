import type { AgentStatus } from './types.js';

export interface AnswerSettleDeps {
  /** Current mapped agent status for the terminal, or null when it cannot be read. */
  getStatus(): Promise<AgentStatus | null>;
  readText(): Promise<string>;
  pressEnter(): Promise<unknown>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface AnswerSettleOptions {
  intervalMs?: number;
  totalMs?: number;
  enterAfterMs?: number;
}

/** True when the typed text is still visible on one of the last lines (i.e. sitting in the input box). */
export function textStillOnInputLine(screen: string, text: string, tailLines = 8): boolean {
  const needle = text.replace(/\s+/g, ' ').trim();
  if (!needle) return false;
  const probe = needle.length > 40 ? needle.slice(-40) : needle;
  const lines = screen.split('\n').slice(-tailLines);
  return lines.some((l) => l.replace(/\s+/g, ' ').includes(probe));
}

/**
 * After a typed answer was pasted: wait for the terminal to leave `blocked`. If it is still blocked
 * after `enterAfterMs` and the text still sits on the input line, press Enter once (never retype).
 */
export async function settleTypedAnswer(
  deps: AnswerSettleDeps,
  text: string,
  opts: AnswerSettleOptions = {}
): Promise<{ stillBlocked: boolean; leftBlocked: boolean; extraEnter: boolean }> {
  const interval = opts.intervalMs ?? 250;
  const total = opts.totalMs ?? 4000;
  const enterAfter = opts.enterAfterMs ?? 1500;
  const start = deps.now();
  let extraEnter = false;
  for (;;) {
    await deps.sleep(interval);
    const st = await deps.getStatus();
    if (st && st !== 'blocked') return { stillBlocked: false, leftBlocked: true, extraEnter };
    const elapsed = deps.now() - start;
    if (!extraEnter && elapsed >= enterAfter) {
      if (textStillOnInputLine(await deps.readText(), text)) {
        extraEnter = true;
        await deps.pressEnter();
      }
    }
    if (elapsed >= total) return { stillBlocked: true, leftBlocked: false, extraEnter };
  }
}
