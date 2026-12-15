export const DOUBLE_ESCAPE_MS = 400;

type Key = Pick<KeyboardEvent, 'key' | 'repeat' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing'>;

/** Feed it every keydown; true on the second of two quick, plain Escape presses. */
export function doubleEscapeDetector(windowMs = DOUBLE_ESCAPE_MS): (e: Key, now: number) => boolean {
  let last: number | null = null;
  return (e, now) => {
    // Holding the key down is one press, not two.
    if (e.repeat) return false;
    if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) {
      last = null;
      return false;
    }
    const twice = last !== null && now - last <= windowMs;
    last = twice ? null : now;
    return twice;
  };
}
