// The frame manager wired to the real page.

import type { SessionRef, ShortcutPress } from '@9hub/plugin-sdk/v2';
import { hubFetch, readFileAsBase64 } from '../../api';
import { lockNow, noteActivity } from '../../lib/pinLock';
import type { ChatAttachment } from '../../types';
import { confirmLink, confirmSend } from './confirm';
import { createFrameManager } from './manager';

function saveFile(name: string, data: Blob) {
  // As a plain byte stream, so that the address can only download, never open as a page.
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function uploadAttachment(session: SessionRef, name: string, mimeType: string, data: Blob) {
  const dataBase64 = await readFileAsBase64(new File([data], name, { type: mimeType }));
  const { attachments } = await hubFetch<{ attachments: ChatAttachment[] }>('/api/attachments', {
    method: 'POST', body: JSON.stringify({ sessionId: session.id, files: [{ name, mimeType, dataBase64 }] }),
  });
  if (!attachments?.[0]?.id) throw new Error('Upload failed');
  return attachments[0];
}

async function deleteAttachment(session: SessionRef, id: string) {
  await hubFetch('/api/attachments/' + encodeURIComponent(id), {
    method: 'DELETE', body: JSON.stringify({ sessionId: session.id }),
  });
}

/** Runs 9hub's own key handlers, as if the key had been pressed on the frame element. */
function pressShortcut(press: ShortcutPress, from: Element) {
  from.dispatchEvent(new KeyboardEvent('keydown', { ...press, bubbles: true, cancelable: true }));
}

export function createBrowserFrames() {
  return createFrameManager({
    window,
    document,
    services: {
      storage: localStorage,
      userActive: () => navigator.userActivation?.isActive ?? true,
      confirmLink,
      confirmSend,
      saveFile,
      uploadAttachment,
      deleteAttachment,
    },
    noteActivity,
    lockNow,
    pressShortcut,
  });
}
