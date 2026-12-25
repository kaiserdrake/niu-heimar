/**
 * A turn runs from one prompt to the next. Worker cards that land after the turn's last lead run are
 * handed to that run, which shows them above its final answer, so the answer stays the turn's last entry.
 * Returns the block indexes to render inside each lead run, keyed by its id.
 */
export function workerCardsByLeadRun(
  blocks: ReadonlyArray<{ id: string; kind: string; workerHerdrId?: string }>,
): Map<string, number[]> {
  const byRun = new Map<string, number[]>();
  let leadRunId: string | undefined;
  blocks.forEach((b, index) => {
    if (b.kind === 'prompt') leadRunId = undefined;
    else if (b.kind === 'run' && !b.workerHerdrId) leadRunId = b.id;
    else if (leadRunId && (b.kind === 'run' || b.kind === 'hc-report')) {
      byRun.set(leadRunId, [...(byRun.get(leadRunId) ?? []), index]);
    }
  });
  return byRun;
}
