/** Single-line answer typed into a free-text prompt option; null when there is nothing to send. */
export function normalizeFreeTextAnswer(raw: string): string | null {
  const text = raw.replace(/[\r\n]+/g, ' ').trim();
  return text ? text.slice(0, 4000) : null;
}
