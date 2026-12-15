/**
 * Writes `text` to the clipboard and tells whether it worked, so a button never claims a copy that
 * did not happen. `navigator.clipboard` only exists on HTTPS or localhost; over plain HTTP from
 * another machine, the older selection-based copy is the only way.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied or unfocused: try the fallback.
    }
  }
  const focused = document.activeElement as HTMLElement | null;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  // Inside an open modal dialog, anything outside it cannot take focus.
  (focused?.closest('dialog, [aria-modal="true"]') ?? document.body).appendChild(ta);
  try {
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
    focused?.focus({ preventScroll: true });
  }
}
