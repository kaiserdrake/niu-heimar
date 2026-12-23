// Claude Code WorktreeCreate / WorktreeRemove hook: keeps agent worktrees in the session's .worktrees folder.
// Usage: node worktree-hook.mjs <base folder>   (hook input arrives as JSON on stdin)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2];
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

try {
  if (input.hook_event_name === 'WorktreeRemove') {
    // No --force: a worktree with uncommitted work is left in place.
    git(input.cwd, 'worktree', 'remove', input.worktree_path);
  } else {
    const name = String(input.name ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '');
    if (!base || !name) throw new Error('missing worktree name or base folder');
    const target = path.join(base, name);
    if (!fs.existsSync(path.join(target, '.git'))) {
      fs.mkdirSync(base, { recursive: true });
      git(input.cwd, 'worktree', 'add', '-b', `wt/${name}`, target);
    }
    process.stdout.write(`${target}\n`);
  }
} catch (err) {
  process.stderr.write(`${err.stderr?.toString().trim() || err.message}\n`);
  process.exit(1);
}
