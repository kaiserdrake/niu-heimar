// Which parts of a prompt a plugin wrote, so that the prompt bar can say so.

import { useSyncExternalStore } from 'react';

interface Mark { pluginName: string; text: string }

let marks: readonly Mark[] = [];
const listeners = new Set<() => void>();

function set(next: readonly Mark[]) {
  marks = next;
  for (const listener of listeners) listener();
}

export function markPluginText(pluginName: string, text: string) {
  if (!text.trim()) return;
  set([...marks.filter(mark => mark.text !== text), { pluginName, text }].slice(-20));
}

/** The plugins whose text is still in the prompt, as "A, B". */
export function pluginTextSources(value: string): string {
  return [...new Set(marks.filter(mark => value.includes(mark.text)).map(mark => mark.pluginName))].join(', ');
}

/** The text was sent. */
export function dropPluginTextMarks(value: string) {
  if (marks.some(mark => value.includes(mark.text))) set(marks.filter(mark => !value.includes(mark.text)));
}

export function usePluginTextSources(value: string): string {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => pluginTextSources(value),
    () => pluginTextSources(value),
  );
}
