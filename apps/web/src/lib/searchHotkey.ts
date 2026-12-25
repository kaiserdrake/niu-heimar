/** Alt+/ opens terminal search (Ctrl+F belongs to the shell, Ctrl+Shift+F to Focus mode). */
export function isSearchHotkey(e: KeyboardEvent): boolean {
  return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'Slash';
}
