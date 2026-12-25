/** Wraps a polled check so that a tick is dropped while the previous one is still running. */
export function skipWhileBusy(check: () => Promise<void>): () => Promise<void> {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      await check();
    } finally {
      busy = false;
    }
  };
}
