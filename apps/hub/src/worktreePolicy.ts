/** Where (and whether) a session's agents may create git worktrees: the prompt rule and the Claude Code hook that enforces it. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK_SCRIPT = fileURLToPath(new URL('../scripts/worktree-hook.mjs', import.meta.url));
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

export interface WorktreePolicy {
  /** Prompt lines for the lead and every worker. */
  rules: string[];
  /** `hooks` entry for Claude Code's --settings. */
  claudeHooks: Record<string, unknown>;
}

export function worktreePolicy(input: {
  enabled: boolean;
  /** `<parent>/.worktrees/<project>`, or null for a session without a project folder. */
  base: string | null;
  /** Set for SSH projects, where the hook script is not available. */
  remoteMachine?: string;
}): WorktreePolicy {
  const { enabled, base, remoteMachine } = input;
  const place = base ? `\`git worktree add -b <branch> ${base}/<name>\`` : 'only where the user says';
  const use = enabled
    ? `Extra git worktrees: ${place}`
    : `Git worktrees are off: work in the current folder. Only if the user asks for one (never EnterWorktree or subagent isolation): ${place}`;
  // One line, because it is part of every lead's boot context and every worker task.
  const rules = [
    `- ${use}; never inside the project or .claude/worktrees.`
      + (remoteMachine ? ` Run git worktree commands over SSH on ${remoteMachine}.` : '')
      + ' Pass this rule to delegates.',
  ];

  const hook = (command: string) => [{ hooks: [{ type: 'command', command }] }];
  const refuse = (reason: string) => hook(`echo ${quote(reason)} >&2; exit 1`);
  if (!enabled || !base) {
    return { rules, claudeHooks: { WorktreeCreate: refuse('niu-heimar: worktrees are turned off for this session. Work in the current folder.') } };
  }
  if (remoteMachine) {
    return { rules, claudeHooks: { WorktreeCreate: refuse(`niu-heimar: create the worktree with git over SSH, under ${base}/.`) } };
  }
  const run = `${quote(process.execPath)} ${quote(HOOK_SCRIPT)} ${quote(path.resolve(base))}`;
  return { rules, claudeHooks: { WorktreeCreate: hook(run), WorktreeRemove: hook(run) } };
}
