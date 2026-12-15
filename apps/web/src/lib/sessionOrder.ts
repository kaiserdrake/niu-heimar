/** Sidebar order: newest first by creation, so activity never moves a session. */
export const byNewestSession = <T extends { id: string; created_at: string }>(a: T, b: T) =>
  b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);
