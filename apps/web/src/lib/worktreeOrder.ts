interface WorktreeAge {
  status: string;
  archivedAt: string | null;
  createdAt: string | null;
}

function group(row: WorktreeAge) {
  return row.status === 'archived' ? 0 : row.status === 'orphaned' ? 1 : 2;
}

export function compareWorktrees(a: WorktreeAge, b: WorktreeAge) {
  const key = a.status === 'archived' ? 'archivedAt' : 'createdAt';
  return group(a) - group(b) || (a[key] ?? '').localeCompare(b[key] ?? '');
}
