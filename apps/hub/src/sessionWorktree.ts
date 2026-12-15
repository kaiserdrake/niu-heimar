/**
 * A session's deleted worktree folder must stop agents and shells from starting: the usual "cwd is
 * gone" fallback would run them in the home folder, or in the hub's own checkout.
 * Only local folders can be checked from here; SSH projects are left to fail on their own `cd`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const expand = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

/** The reason nothing may start in `cwd`, or null when it is not a missing worktree. */
export function missingWorktreeError(cwd: string | null | undefined, branch?: string | null): string | null {
  if (!cwd || !cwd.includes('/.worktrees/') || fs.existsSync(expand(cwd))) return null;
  const restore = branch ? `git worktree prune && git worktree add ${cwd} ${branch}` : 'git worktree add';
  return `Worktree folder is missing: ${cwd}. Restore it from the project folder with \`${restore}\`, or delete the session.`;
}
