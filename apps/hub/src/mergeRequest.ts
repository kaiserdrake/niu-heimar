import type { ProjectConfig } from './types.js';
import type { WorkspaceService } from './workspace.js';

export interface MergeRequestStatus {
  branch: string;
  base: string;
  ahead: number;
  behind: number;
  /** null when git could not tell. */
  conflicts: boolean | null;
  uncommitted: number;
  existing: { url: string } | null;
  /** Why an MR cannot be submitted yet, if it cannot. */
  blocker: string | null;
  title: string;
  body: string;
}

function quote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** WORK is always GitLab: the command guard blocks `gh` there. */
function usesGitLab(project: ProjectConfig): boolean {
  return project.vcs === 'gitlab' || project.domain === 'WORK';
}

/**
 * Describes the merge of a session's worktree branch into main/master.
 * Returns null when there is nothing to merge: no such branch, no base branch,
 * no commits ahead, or the changes are already in the base (e.g. squash-merged).
 */
export async function getMergeRequestStatus(
  workspace: WorkspaceService,
  project: ProjectConfig,
  branch: string,
  cwd?: string
): Promise<MergeRequestStatus | null> {
  const run = (command: string) => workspace.runCommand(project, command, cwd);

  const probe = await run(
    [
      `b=${quote(`refs/heads/${branch}`)}`,
      'git show-ref --verify --quiet "$b" || exit 0',
      'for n in main master; do',
      '  if git show-ref --verify --quiet "refs/heads/$n" || git show-ref --verify --quiet "refs/remotes/origin/$n"; then base=$n; break; fi',
      'done',
      '[ -n "$base" ] || exit 0',
      'if git remote get-url origin >/dev/null 2>&1; then',
      '  echo remote=yes',
      '  GIT_TERMINAL_PROMPT=0 git fetch --quiet origin "$base" >/dev/null 2>&1',
      'fi',
      'ref="refs/heads/$base"',
      'if git show-ref --verify --quiet "refs/remotes/origin/$base"; then ref="refs/remotes/origin/$base"; echo published=yes; fi',
      'echo "base=$base"',
      'echo "ref=$ref"',
      'echo "counts=$(git rev-list --left-right --count "$ref...$b")"',
      'merged=$(git merge-tree --write-tree "$ref" "$b" 2>/dev/null)',
      'echo "merge=$?"',
      '[ "$(echo "$merged" | head -n 1)" = "$(git rev-parse "$ref^{tree}")" ] && echo noop=yes',
      'echo "uncommitted=$(git status --porcelain 2>/dev/null | wc -l)"',
    ].join('\n')
  );

  const info = new Map<string, string>();
  for (const line of probe.stdout.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) info.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  const base = info.get('base');
  const ref = info.get('ref');
  if (!base || !ref) return null;
  const [behind = 0, ahead = 0] = (info.get('counts') || '').split(/\s+/).map(Number);
  if (!ahead || info.get('noop') === 'yes') return null;

  const log = await run(
    `git log --reverse --max-count=30 --format='%x1e%s%x1f%b' ${quote(`${ref}..refs/heads/${branch}`)}`
  );
  const commits = log.stdout
    .split('\x1e')
    .filter((c) => c.trim())
    .map((c) => {
      const [subject = '', body = ''] = c.split('\x1f');
      return { subject: subject.trim(), body: body.trim() };
    });

  let existing: MergeRequestStatus['existing'] = null;
  if (info.get('remote') === 'yes') {
    const list = await run(
      usesGitLab(project)
        ? `glab mr list --source-branch ${quote(branch)} --output json`
        : `gh pr list --head ${quote(branch)} --state open --limit 1 --json url`
    );
    try {
      const [first] = JSON.parse(list.stdout) as Array<{ url?: string; web_url?: string }>;
      const url = first?.url || first?.web_url;
      if (url) existing = { url };
    } catch {
      // CLI missing or signed out: submitting will report why.
    }
  }

  const mergeCode = info.get('merge');
  return {
    branch,
    base,
    ahead,
    behind,
    conflicts: mergeCode === '0' ? false : mergeCode === '1' ? true : null,
    uncommitted: Number(info.get('uncommitted')) || 0,
    existing,
    blocker:
      info.get('remote') !== 'yes'
        ? 'No origin remote is configured.'
        : info.get('published') !== 'yes'
          ? `Push '${base}' to origin first.`
          : null,
    title: commits.length === 1 ? commits[0].subject : commits.at(-1)?.subject || branch,
    body: commits.length === 1 ? commits[0].body : commits.map((c) => `- ${c.subject}`).join('\n'),
  };
}

/** Pushes the branch and opens the PR/MR. Throws with the CLI's own message on failure. */
export async function submitMergeRequest(
  workspace: WorkspaceService,
  project: ProjectConfig,
  status: MergeRequestStatus,
  title: string,
  body: string,
  cwd?: string
): Promise<{ url: string | null; output: string }> {
  const { branch, base } = status;
  const push = await workspace.runCommand(project, `git push -u origin -- ${quote(branch)}`, cwd);
  if (push.exitCode !== 0) throw new Error(`git push failed: ${push.stderr.trim()}`);

  const create = usesGitLab(project)
    ? `glab mr create --source-branch ${quote(branch)} --target-branch ${quote(base)} --title "$niu_title" --description "$niu_body" --yes`
    : `gh pr create --head ${quote(branch)} --base ${quote(base)} --title "$niu_title" --body "$niu_body"`;
  // Title and body go over stdin so the command guard never reads prose as shell commands.
  const res = await workspace.runCommand(
    project,
    `IFS= read -r niu_title; niu_body=$(cat); ${create}`,
    cwd,
    { input: `${title.replace(/\s+/g, ' ').trim()}\n${body}` }
  );
  const output = `${res.stdout}\n${res.stderr}`.trim();
  if (res.exitCode !== 0) throw new Error(output || `exit ${res.exitCode}`);
  return { url: output.match(/https:\/\/\S+\/(?:pull|merge_requests)\/\d+/)?.[0] || null, output };
}
