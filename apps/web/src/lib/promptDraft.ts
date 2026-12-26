/**
 * The ADE prompt draft lives outside App state, so that typing re-renders the prompt bar alone and
 * not the whole app and its transcript.
 */
export interface PromptDraft {
  text: string;
  /** Prompts that a session's diff comments were added to. They stay with that session. */
  diffDrafts: Map<string, string>;
}

/** What a prompt bar reads its text from. */
export interface DraftSource {
  get(): string;
  subscribe(listener: () => void): () => void;
}

export function createPromptDraftStore() {
  let draft: PromptDraft = { text: '', diffDrafts: new Map() };
  const listeners = new Set<() => void>();
  return {
    read: (sessionId: string) => draft.diffDrafts.get(sessionId) ?? draft.text,
    /** True once diff comments were added: from then on the session's prompt is its own. */
    hasDiffDraft: (sessionId: string) => draft.diffDrafts.has(sessionId),
    update(change: (prev: PromptDraft) => PromptDraft) {
      draft = change(draft);
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
