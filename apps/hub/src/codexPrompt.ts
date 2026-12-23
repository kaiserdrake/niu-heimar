/**
 * Codex draws some approvals (access to another directory, commands, edits) as an on-screen menu
 * that herdr-core does not report as blocked, so the hub recognises them from the screen.
 */

const TITLE =
  /^[\s│┃▌]*(Would you like to (?:grant these permissions|run the following command|make the following edits|send input to [^?]*terminal)\b[^?]*\?|Do you want to approve network access\b[^?]*\?|Do you trust the contents of this (?:directory|folder)\?|Trust this folder\?)/;
/** A highlighted menu entry. Quoted text in a conversation rarely has both this and a title above it. */
const SELECTED = /^[\s│┃▌]*[›❯]\s*[1-9]\.\s+(Yes|No|Allow|Deny|Grant|Decline|Trust|Back)\b/i;
/** Shown only while the composer is up, so a prompt above it has already been answered. */
const COMPOSER = /Ask Codex to do|\? for shortcuts/;

/** The prompt's title when the screen ends in an unanswered approval menu, else null. */
export function codexApprovalPrompt(screen: string): string | null {
  const lines = screen.replace(/\r/g, '\n').split('\n').filter((l) => l.trim()).slice(-40);
  for (let i = lines.length - 1; i >= 0; i--) {
    const title = TITLE.exec(lines[i])?.[1];
    if (!title) continue;
    const below = lines.slice(i + 1);
    return below.some((l) => SELECTED.test(l)) && !below.some((l) => COMPOSER.test(l)) ? title.trim() : null;
  }
  return null;
}
