import type { HubDatabase } from '../db.js';
import { checkFilePathGuard, redactSecrets } from '../guard.js';
import { inferProviderFromArgv, type HerdrCoreBridge } from '../herdr.js';
import type { TranscriptResolver } from '../transcriptResolver.js';
import type { AgentRunRecord, ProjectConfig, SessionRecord } from '../types.js';
import type { WorkspaceService } from '../workspace.js';
import type { WikiSessionEvent } from './wikiPage.js';
import { captureWikiSession, wikiNoteEvidence, wikiTranscript, type GitDelta, type WikiEvidence } from './wikiSnapshot.js';

interface Dependencies {
  db: HubDatabase;
  herdr: Pick<HerdrCoreBridge, 'listTerminalsByLabel' | 'getTerminal' | 'readTerminalText'>;
  transcriptResolver: Pick<TranscriptResolver, 'resolveTerminal'>;
  workspace: Pick<WorkspaceService, 'runCommand'>;
  cleanTerminal: (raw: string) => string;
}

const COMMIT_LIMIT = 200;
const DIFF_EXCERPT_LIMIT = 24 * 1024;
const DIFF_STAT_LIMIT = 4 * 1024;
// Fixed prefixes keep the path guard working whatever the user's diff config says.
const PATCH_ARGS = "--no-ext-diff --src-prefix=a/ --dst-prefix=b/ -- . ':(exclude)*package-lock.json' ':(exclude)*pnpm-lock.yaml' ':(exclude)*yarn.lock'";
const LOCKFILE_RE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock)$/i;

export function wikiWorkerEvidence(nodes: AgentRunRecord[]): WikiEvidence[] {
  return nodes.flatMap(node => {
    const text = node.summary.trim();
    if (!text || node.role.startsWith('orchestrator') ||
        /^(Ready\.|Queued\b|Spawned\b|Attached to\b|Re-attached to\b|(?:Live|Failed to spawn) hc PTY\b)/i.test(text)) return [];
    return [{ source: `Worker summary · ${node.name} (${node.id})`, text }];
  });
}

export function copyWikiSession(deps: Dependencies, session: SessionRecord, project: ProjectConfig, event: WikiSessionEvent) {
  if (event.sessionId !== session.id || project.id !== session.project_id ||
      (session.project_domain && session.project_domain !== project.domain)) throw new Error('Session project or domain mismatch');
  const { db, herdr, transcriptResolver, workspace, cleanTerminal } = deps;
  const nodes = db.listSessionAgents(session.id, { includeParked: true }).nodes;
  return captureWikiSession(session, project, event, [
    {
      label: 'linked notes',
      async read(publish) {
        publish(wikiNoteEvidence(db, { domain: project.domain, projectId: project.id, sessionId: session.id }));
      },
    },
    {
      label: 'worker summaries',
      async read(publish) {
        publish(wikiWorkerEvidence(nodes));
      },
    },
    {
      label: 'terminal conversation',
      async read(publish, signal) {
        // SSH projects also run agents on the hub. After a clear only the latest conversation remains.
        const listed = await herdr.listTerminalsByLabel({ session: session.id }, 1_500);
        if (!listed) {
          if (session.status === 'archived') {
            publish([], 'Archived terminal history is unavailable');
            return;
          }
          throw new Error('Terminal listing failed');
        }
        const terms = listed.filter(term => term.labels?.session === session.id);
        if (!terms.length && nodes.length) publish([], 'Session terminals are no longer available');
        // Limit concurrent hc subprocesses. Completed terminal copies survive a timeout elsewhere.
        let failed = false;
        for (let start = 0; start < terms.length && !signal.aborted; start += 4) {
          const reads = await Promise.allSettled(terms.slice(start, start + 4).map(async listedTerm => {
            const node = nodes.find(worker => worker.herdr_id === listedTerm.address);
            const provider = listedTerm.labels.provider || node?.provider || inferProviderFromArgv(listedTerm.argv, listedTerm.labels).provider;
            const source = `${node?.name ?? listedTerm.name ?? 'Agent'} (${listedTerm.address}, ${provider})`;
            const term = await herdr.getTerminal(listedTerm.address, { timeout: 1_000, inspectPrompt: false });
            if (signal.aborted) return;
            if (!term || term.labels?.session !== session.id ||
                (listedTerm.created_ms !== undefined && term.created_ms !== undefined && term.created_ms !== listedTerm.created_ms)) {
              publish([], 'A session terminal disappeared during capture');
              if (!term) throw new Error('Could not read a listed terminal');
              return;
            }
            if (term.labels.domain && term.labels.domain !== project.domain) {
              publish([], 'A terminal belonged to a different domain');
              return;
            }
            let transcriptFailed = false;
            if (provider === 'claude' || provider === 'gemini-neon') {
              try {
                const found = transcriptResolver.resolveTerminal(term.address, term, provider, session.id);
                if (found) {
                  if (found.replaced) publish([], 'Only the latest conversation in a cleared or resumed terminal is available');
                  const log = await wikiTranscript(found, source);
                  if (log.evidence.length) {
                    publish(log.evidence, log.truncated ? 'A transcript exceeded the capture size limit' : undefined);
                    return;
                  }
                }
              } catch {
                transcriptFailed = true;
              }
            }
            if (signal.aborted) return;
            publish([], 'Some conversation is available only as recent terminal text');
            // A fresh terminal's splash screen (turn 0) is not a conversation.
            const status = term.status?.state ?? listedTerm.status?.state;
            if (listedTerm.turn === 0 && (!status || status === 'idle') &&
                !transcriptFailed && !node?.tokens_in && !node?.tokens_out) return;
            const text = cleanTerminal(await herdr.readTerminalText(term.address, 800, 1_200, true));
            if (signal.aborted) return;
            if (text) {
              const owner = await herdr.getTerminal(term.address, { timeout: 1_000, inspectPrompt: false });
              if (!owner || owner.labels?.session !== session.id || owner.created_ms !== term.created_ms ||
                  (owner.labels.domain && owner.labels.domain !== project.domain)) throw new Error('Terminal owner changed');
              publish([{ source: `${source} · Terminal text`, text, at: term.created_ms }]);
            }
            if (transcriptFailed) throw new Error('Could not read the transcript');
          }));
          if (reads.some(result => result.status === 'rejected')) {
            publish([], 'Could not capture all session terminals');
            // Continue copying other terminals, then let the caller distinguish an incomplete read from
            // terminals without a supported transcript.
            failed = true;
          }
        }
        if (failed) throw new Error('Terminal capture failed');
      },
    },
    {
      label: 'Git context',
      async read(publish) {
        const createdAt = parseSessionTime(session.created_at);
        const endedAt = session.status === 'archived' && event.action === 'archive' && session.archived_at
          ? parseSessionTime(session.archived_at) : Date.parse(event.capturedAt);
        if (!Number.isFinite(createdAt) || !Number.isFinite(endedAt)) throw new Error('Invalid session dates');
        // workspace.runCommand uses the configured local cwd or SSH target. Only metadata and file stats
        // are captured. A shared checkout can contain commits by other sessions in the same time window.
        const sinceSec = Math.floor(createdAt / 1000);
        const untilSec = Math.floor(endedAt / 1000);
        const command = [
          'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0',
          'git branch --show-current',
          'printf "\\n--NIU-HEAD--\\n"',
          'git rev-parse HEAD 2>/dev/null || true',
          'printf "\\n--NIU-COMMITS--\\n"',
          `if git rev-parse --verify HEAD >/dev/null 2>&1; then git log --reverse --format='%H %s' --since=@${sinceSec} --until=@${untilSec} -n ${COMMIT_LIMIT + 1}; fi`,
          'printf "\\n--NIU-TOUCHED--\\n"',
          `if git rev-parse --verify HEAD >/dev/null 2>&1; then git log --name-only --pretty=format: --since=@${sinceSec} --until=@${untilSec}; git diff --name-only HEAD 2>/dev/null || true; else git diff --name-only 2>/dev/null || true; fi`,
          'printf "\\n--NIU-CHANGES--\\n"',
          'git status --short',
          'printf "\\n--NIU-DIFFSTAT--\\n"',
          'git diff --stat HEAD 2>/dev/null || git diff --stat',
          'printf "\\n--NIU-DIFF--\\n"',
          // Newest first, so the excerpt cap drops the oldest changes: uncommitted work, then each commit.
          // Committed patches keep the excerpts useful after the session has committed, pushed or merged.
          `git diff HEAD ${PATCH_ARGS} 2>/dev/null | head -c ${DIFF_EXCERPT_LIMIT + 8192} || true`,
          'printf "\\n"',
          `if git rev-parse --verify HEAD >/dev/null 2>&1; then git log -p --no-merges --format='commit %h %s' --since=@${sinceSec} --until=@${untilSec} ${PATCH_ARGS} | head -c ${DIFF_EXCERPT_LIMIT + 8192}; fi`,
        ].join(' && ');
        const result = await workspace.runCommand(project, command, session.worktree_path ?? undefined,
          { timeout: 3_500, maxBuffer: 512 * 1024 });
        if (result.exitCode !== 0) throw new Error('Git context could not be read');
        if (!result.stdout.trim()) return;
        const [branch, afterHead] = result.stdout.split('--NIU-HEAD--\n');
        const [headRaw, afterCommits] = (afterHead ?? '').split('--NIU-COMMITS--\n');
        const [log, afterTouched] = (afterCommits ?? '').split('--NIU-TOUCHED--\n');
        const [touchedRaw, afterChanges] = (afterTouched ?? '').split('--NIU-CHANGES--\n');
        const [statusShort, afterDiffStat] = (afterChanges ?? '').split('--NIU-DIFFSTAT--\n');
        const [diffStatRaw, diffRaw] = (afterDiffStat ?? '').split('--NIU-DIFF--\n');

        const headCommit = /^[0-9a-f]{40}$/i.test((headRaw ?? '').trim()) ? (headRaw ?? '').trim() : '';
        const commits = (log ?? '').trim().split('\n').filter(Boolean);
        const gitSource = session.worktree_enabled ? 'Git commit' : 'Git commit observed on shared checkout';
        publish(commits.slice(-COMMIT_LIMIT).map(text => ({ source: gitSource, text })),
          commits.length > COMMIT_LIMIT ? 'Commit list reached the capture limit' : undefined);

        const touchedSet = new Set<string>();
        const addTouched = (rawPath: string) => {
          const cleaned = rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/^\.\//, '');
          if (!cleaned || cleaned.includes('\0')) return;
          if (!checkFilePathGuard(cleaned).allowed) return;
          touchedSet.add(cleaned);
        };
        for (const line of (touchedRaw ?? '').split('\n')) {
          if (line.trim()) addTouched(line);
        }
        for (const line of (statusShort ?? '').split('\n')) {
          if (!line.trim()) continue;
          // git status --short format: "XY path" or "XY old -> new"
          const pathPart = line.slice(3).trim();
          const arrowIdx = pathPart.indexOf(' -> ');
          addTouched(arrowIdx >= 0 ? pathPart.slice(arrowIdx + 4) : pathPart);
        }

        const diffStat = truncateUtf8(redactSecrets((diffStatRaw ?? '').trim()), DIFF_STAT_LIMIT);
        const diffExcerpts = truncateUtf8(redactSecrets(filterLockfileDiff((diffRaw ?? '').trim())), DIFF_EXCERPT_LIMIT);
        const gitDelta: GitDelta = {
          headCommit,
          touchedPaths: [...touchedSet],
          diffStat,
          diffExcerpts,
        };

        const changesCombined = [statusShort?.trim(), diffStatRaw?.trim()].filter(Boolean).join('\n');
        publish([{ source: 'Git branch and change summary',
          text: [branch.trim() || session.worktree_branch || '(detached HEAD)', changesCombined].filter(Boolean).join('\n'),
          contextOnly: true }], undefined, gitDelta);
      },
    },
  ]);
}

function parseSessionTime(value: string): number {
  return Date.parse(/^\d{4}-\d\d-\d\d /.test(value) ? value.replace(' ', 'T') + 'Z' : value);
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8').subarray(0, maxBytes);
  let str = buf.toString('utf8');
  // Avoid trailing broken UTF-8 replacement character or partial line
  const lastNl = str.lastIndexOf('\n');
  if (lastNl > 0) str = str.slice(0, lastNl);
  return str;
}

function filterLockfileDiff(diff: string): string {
  if (!diff) return '';
  const chunks = diff.split(/(?=^(?:diff --git |commit ))/m);
  const kept: string[] = [];
  for (const chunk of chunks) {
    const header = /^diff --git a\/(.+?) b\/(.+?)$/m.exec(chunk);
    if (header) {
      const fileA = header[1];
      const fileB = header[2];
      if (LOCKFILE_RE.test(fileA) || LOCKFILE_RE.test(fileB)) continue;
      if (!checkFilePathGuard(fileA).allowed || !checkFilePathGuard(fileB).allowed) continue;
    }
    kept.push(chunk);
  }
  return kept.join('');
}
