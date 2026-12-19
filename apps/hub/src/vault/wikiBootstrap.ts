import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkFilePathGuard, redactSecrets } from '../guard.js';
import type { ProjectConfig } from '../types.js';
import type { GitDelta, WikiEvidence } from './wikiSnapshot.js';

const execute = promisify(execFile);
const SOURCE_LIMIT = 6 * 1024;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb|[^/]+\.lock)$/i;

function bounded(raw: string, limit = SOURCE_LIMIT): string {
  const bytes = Buffer.from(redactSecrets(raw.trim()));
  return bytes.subarray(0, limit).toString('utf8').replace(/\uFFFD$/, '');
}

function allowed(file: string): boolean {
  return !!file && !/[\x00-\x1f]/.test(file) && !LOCKFILE.test(file) && checkFilePathGuard(file).allowed;
}

function paths(output: string): string[] {
  return output.split(output.includes('\0') ? '\0' : '\n').filter(allowed).map(redactSecrets);
}

function layout(files: string[]): string {
  const counts = new Map<string, number>();
  for (const file of files) {
    const parts = file.split('/');
    const entry = parts.length <= 3 ? file : parts.slice(0, 3).join('/') + '/';
    counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  return [...counts].map(([entry, count]) => entry.endsWith('/') ? `${entry} (${count} files)` : entry).join('\n');
}

// Keep subjects and totals, checking the full path on each file-stat line.
function history(raw: string): string {
  return raw.split('\n').filter(line => {
    const separator = line.lastIndexOf(' | ');
    if (!line.startsWith(' ') || separator < 0) return true;
    const file = line.slice(1, separator).trim();
    return !file.startsWith('"') && !file.startsWith('...') && allowed(file);
  }).join('\n');
}

export async function collectRepoBootstrap(
  project: ProjectConfig,
  runRemote?: (project: ProjectConfig, cmd: string, cwd?: string) => Promise<{ stdout: string; exitCode: number }>,
): Promise<{ evidence: WikiEvidence[]; gitDelta: GitDelta; partial: string[] }> {
  const evidence: WikiEvidence[] = [];
  const partial: string[] = [];

  async function capture(label: string, read: () => Promise<string>): Promise<string> {
    try {
      const value = await read();
      if (value.trim()) return value;
    } catch {
      // Errors may include sensitive paths or command output.
    }
    partial.push(`Could not capture ${label}`);
    return '';
  }

  async function remote(command: string): Promise<string> {
    const result = await runRemote?.(project, command, project.path);
    return result?.exitCode === 0 ? result.stdout : '';
  }

  async function git(...args: string[]): Promise<string> {
    // All arguments are fixed literals, never paths or subjects from the repository.
    if (project.type === 'ssh') return remote(`git ${args.join(' ')}`);
    return (await execute('git', args, { cwd: project.path, timeout: 5000, maxBuffer: 8 * 1024 * 1024 })).stdout;
  }

  async function document(name: 'AGENTS.md' | 'README.md'): Promise<string> {
    if (!checkFilePathGuard(name).allowed) return '';
    // Read beyond the cap so redaction sees tokens crossing the boundary.
    const size = SOURCE_LIMIT + 1024;
    if (project.type === 'ssh') return remote(`test -f ${name} && test ! -L ${name} && head -c ${size} ${name}`);
    const file = await open(path.join(project.path, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) return '';
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size));
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await file.close();
    }
  }

  const headCommit = await capture('HEAD', async () => {
    const sha = (await git('rev-parse', 'HEAD')).trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : '';
  });
  const touched = await capture('recent paths', () => git('log', '-n', '20', '--name-only', '--pretty=format:', '-z'));
  const touchedPaths = [...new Set(paths(touched))].slice(0, 60);
  const structure = await capture('repository layout', async () => bounded(layout(paths(await git('ls-files', '-z')))));
  if (structure) evidence.push({ source: 'Bootstrap · Repository layout', text: structure });
  for (const name of ['AGENTS.md', 'README.md'] as const) {
    const text = await capture(name, async () => bounded(await document(name)));
    if (text) evidence.push({ source: `Bootstrap · ${name}`, text });
  }
  const recent = await capture('recent git history', async () =>
    history(await git('log', '-n', '20', '--stat', '--oneline', '--no-renames', '--stat-width=8192', '--stat-graph-width=80')));
  const diffStat = bounded(recent);
  if (diffStat) evidence.push({ source: 'Bootstrap · Recent git history', text: diffStat });
  // Keep a large commit's file list from crowding out older subjects and totals.
  const summary = recent.split('\n').filter(line => !line.startsWith(' ') || !line.includes(' | ')).join('\n');
  const diffExcerpts = [structure, bounded(summary, 12 * 1024)].filter(Boolean).join('\n\n');
  return { evidence, gitDelta: { headCommit, touchedPaths, diffStat, diffExcerpts }, partial };
}
