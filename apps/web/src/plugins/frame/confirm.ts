// What a plugin asks the user to approve, one question at a time. HostDialogs draws them.

import { useSyncExternalStore } from 'react';

export interface LinkQuestion {
  pluginName: string;
  /** Shown with the name, which a plugin chooses freely. */
  pluginId: string;
  url: string;
  /** False once the frame or session that asked is gone. */
  valid(): boolean;
}

/** A message a plugin wants to send to an agent: everything that would be sent. */
export interface SendQuestion {
  pluginName: string;
  pluginId: string;
  agentName: string;
  agentRole: string;
  message: string;
  skillName?: string;
  /** `madeByPlugin`: the plugin wrote this file itself; the user may not have seen what is in it. */
  attachments: { id: string; name: string; size: number; url: string; madeByPlugin: boolean }[];
  valid(): boolean;
}

type Question = ({ kind: 'link' } & LinkQuestion) | ({ kind: 'send' } & SendQuestion);

export type PendingQuestion = Question & {
  /** Tells one dialog from the next. */
  id: number;
  /** Call from the click itself, so that the browser allows a new tab. */
  accept(): void;
  cancel(): void;
};

let pending: PendingQuestion[] = [];
let asked = 0;
const listeners = new Set<() => void>();

function set(next: PendingQuestion[]) {
  pending = next;
  for (const listener of listeners) listener();
}

function ask(question: Question, onAccept?: () => void): Promise<boolean> {
  return new Promise(resolve => {
    const answer = (accept: boolean) => {
      if (!pending.includes(entry)) return;
      set(pending.filter(other => other !== entry));
      const allowed = accept && question.valid();
      if (allowed) onAccept?.();
      resolve(allowed);
    };
    const entry: PendingQuestion = {
      ...question, id: ++asked, accept: () => answer(true), cancel: () => answer(false),
    };
    set([...pending, entry]);
  });
}

export function confirmLink(question: LinkQuestion): Promise<boolean> {
  return ask({ kind: 'link', ...question }, () => window.open(question.url, '_blank', 'noopener,noreferrer'));
}

export function confirmSend(question: SendQuestion): Promise<boolean> {
  return ask({ kind: 'send', ...question });
}

/** Drops questions whose frame or session is gone. */
export function cancelStaleQuestions() {
  for (const entry of pending) if (!entry.valid()) entry.cancel();
}

export function usePendingQuestion(): PendingQuestion | undefined {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => pending[0],
  );
}
