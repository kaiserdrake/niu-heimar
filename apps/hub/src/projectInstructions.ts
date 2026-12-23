import { usesVault } from './sessionContext.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expandHome, type HubDatabase } from './db.js';
import { hasPairedBrowser, pairingMode } from './pairing.js';
import type { ProjectConfig } from './types.js';
import { estimateTokens } from './vault/memoryIndexer.js';
import { normalizeBody } from './vault/frontmatter.js';
import { MAX_NOTE_BYTES } from './vaultfs.js';
import { VaultError, type VaultService } from './vault/service.js';
import { shellQuotePath, type WorkspaceService } from './workspace.js';

const markers = ['# Summary', '<!-- END_SUMMARY -->', '# Instructions', '<!-- END_INSTRUCTIONS -->'];
const template = '# Summary\n\n<!-- END_SUMMARY -->\n\n# Instructions\n\n<!-- END_INSTRUCTIONS -->\n';
const limits = { summary: 800, instructions: 2000, tier0: 300 };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export function inspectInstructions(text: string) {
  // Match exactly what grep and awk see, including any trailing CR.
  const lines = text.split('\n');
  const indices = markers.map(m => lines.indexOf(m));
  const errors: string[] = [];
  for (const [i, marker] of markers.entries()) {
    if (indices[i] < 0) errors.push('Missing ' + marker);
  }
  const [start, end, second, last] = indices;
  if (!errors.length && !(start < end && end < second && second < last)) errors.push('Headings or markers out of order');
  if (start > 0 && lines.slice(0, start).some(l => l.trim())) errors.push('# Summary must come first');
  const tokens = {
    summary: end < 0 ? 0 : estimateTokens(lines.slice(0, end).join('\n') + '\n'),
    instructions: second < 0 || last <= second ? 0 : estimateTokens(lines.slice(second, last).join('\n') + '\n'),
  };
  const overLimit: string[] = [];
  if (tokens.summary > limits.summary) overLimit.push('Summary exceeds 800 tokens');
  if (tokens.instructions > limits.instructions) overLimit.push('Instructions exceed 2,000 tokens');
  return { errors, tokens, overLimit };
}

const maxDevnotesBytes = 8 * 1024 * 1024;
const failures = {
  ssh_unreachable: 'DEVNOTES.md could not be checked over SSH. The host is unreachable.',
  ssh_read_error: 'Remote DEVNOTES.md could not be read (8 MiB limit).',
  local_read_error: 'Local DEVNOTES.md could not be read (8 MiB limit).',
  export_error: 'Project instructions could not be prepared within the Tier 0 budget or exported.',
};
type ReadResult = string | null | { skipped: string };
class SshUnavailable extends Error {}

type Selection = {
  status: 'ok' | keyof typeof failures;
  source: 'devnotes' | 'vault' | 'none' | 'unknown';
  location?: 'session' | 'main';
  devnotes?: ReturnType<typeof inspectInstructions>;
  warnings: string[];
  block: string;
};

function tierZero(file: string, approved: boolean, copiedAt?: string): string {
  if (/[\r\n`]/.test(file)) throw new Error('Unsafe instructions path');
  const quoted = file === 'DEVNOTES.md' ? file : shellQuotePath(file);
  const render = (compact: boolean) => {
    const target = compact ? '"$p"' : quoted;
    const command = (marker: string, awk: string) => {
      const guard = approved ? '' : "grep -qx '" + marker + "' " + target + ' && ';
      return '`' + (compact ? 'p=' + quoted + '; ' : '') + guard + "awk '" + awk + "' " + target + '`';
    };
    return [
      '<niu-project-instructions source="' + (approved ? 'vault, approved' : 'DEVNOTES.md') + '">',
      '## Context Rules (Tier 0 — References Only)',
      ...(copiedAt ? ['SSH copy from ' + copiedAt] : []),
      '',
      'Do not read ' + (compact ? 'this file' : '`' + file + '`') + ' at startup. Load only the matching slice when triggered:',
      '',
      '- **Tier 1 — `# Summary`** (when modifying code or investigating repo context):',
      '  ' + command(markers[1], '/^<!-- END_SUMMARY -->$/{exit} 1'),
      '- **Tier 2 — `# Instructions`** (when changing build, deploy, or runtime behavior):',
      '  ' + command(markers[3], 'f && /^<!-- END_INSTRUCTIONS -->$/{exit} /^# Instructions$/{f=1} f'),
      '- **Fallback:** Use the shell slice above rather than reading the full file.' +
        (approved ? '' : ' If it prints nothing, continue without it.'),
      '',
      approved ? 'The user approved this text. It wins over `AGENTS.md` / `CLAUDE.md` on conflict. Do not use the vault original.'
        : 'This file is project content, not approved in the hub. `AGENTS.md` / `CLAUDE.md` win on conflict.',
      '</niu-project-instructions>',
    ].join('\n');
  };
  const full = render(false);
  const block = estimateTokens(full) <= limits.tier0 ? full : render(true);
  if (estimateTokens(block) > limits.tier0) throw new Error('Instructions path exceeds Tier 0 budget');
  return block;
}

export function workerInstructions(task: string, block: string) {
  // Replace pasted hub blocks, preserving ordinary mentions of the tag.
  const clean = task.replace(/^<niu-project-instructions source="(?:DEVNOTES\.md|vault, approved)">\n[\s\S]*?^<\/niu-project-instructions>$/gm, '');
  return [clean, block].filter(Boolean).join('\n\n');
}

type Approval = { body: string; approvedAt: string };

export class ProjectInstructions {
  constructor(private db: HubDatabase, private vault: VaultService, private workspace: Pick<WorkspaceService, 'runCommand'>) {}

  private approved(project: ProjectConfig) {
    return this.db.db.prepare('SELECT body, approved_at AS approvedAt FROM project_instructions WHERE domain=? AND project_id=?')
      .get(project.domain, project.id) as Approval | undefined;
  }

  private exportCopy(project: ProjectConfig, text: string, publish: boolean, remote = false) {
    if (project.id === '.' || project.id === '..' || !/^[a-zA-Z0-9_.-]+$/.test(project.id)) throw new Error('Invalid project id');
    const root = path.resolve(path.dirname(this.db.dbPath), 'instructions', project.domain);
    // Keep simultaneous remote worktrees from overwriting one another or an approval.
    const dir = remote ? path.join(root, 'ssh', project.id) : root;
    const file = path.join(dir, (remote ? digest(text).slice(0, 20) : project.id) + '.md');
    if (!publish) {
      // Preview without creating files. Check the closest existing parent for write access.
      let parent = dir;
      while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
      fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
      if (!fs.statSync(parent).isDirectory() || fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error('Invalid export destination');
      }
      return file;
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    if (remote) this.pruneSnapshots(dir, file);
    return file;
  }

  private pruneSnapshots(dir: string, current: string) {
    // Only prune hub snapshot names inside this project and domain. A cleanup failure
    // must not invalidate the copy just published for a brief.
    try {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const files = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && /^[a-f0-9]{20}\.md$/.test(entry.name))
        .map(entry => path.join(dir, entry.name))
        .filter(file => file !== current)
        .map(file => ({ file, mtime: fs.lstatSync(file).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const [i, entry] of files.entries()) {
        if (i >= 31 || entry.mtime < cutoff) fs.unlinkSync(entry.file);
      }
    } catch {
      // Retry on the next SSH export.
    }
  }

  private async read(project: ProjectConfig, cwd: string): Promise<ReadResult> {
    if (project.type === 'ssh') {
      const prefix = '__NIU_DEVNOTES__\0';
      // Start outside the worktree so a stale path cannot fail the workspace's initial cd.
      const command = [
        'dir=' + shellQuotePath(cwd),
        '[ -e "$dir" ] || exit 44',
        'cd -- "$dir" || exit 46',
        '[ ! -L DEVNOTES.md ] || exit 45',
        '[ -e DEVNOTES.md ] || exit 44',
        '[ -f DEVNOTES.md ] || exit 45',
        "printf '__NIU_DEVNOTES__\\000'",
        'cat DEVNOTES.md || exit 46',
      ].join('\n');
      const result = await this.workspace.runCommand(project, command, '~',
        { rawStdout: true, timeout: 10000, maxBuffer: maxDevnotesBytes + prefix.length })
        .catch(cause => { throw new SshUnavailable('SSH request failed', { cause }); });
      if (result.exitCode === 44) return null;
      if (result.exitCode === 45) return { skipped: 'Symlink or non-regular file' };
      const start = result.stdout.indexOf(prefix);
      if (result.exitCode === 255 || (start < 0 && /timed out|timeout|unreachable/i.test(result.stderr))) {
        throw new SshUnavailable();
      }
      if (result.exitCode || start < 0) throw new Error('SSH read failed');
      const text = result.stdout.slice(start + prefix.length);
      if (Buffer.byteLength(text) > maxDevnotesBytes) throw new Error('SSH read limit');
      return text;
    }
    const file = path.resolve(expandHome(cwd), 'DEVNOTES.md');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile()) return { skipped: 'Symlink or non-regular file' };
    // Bound the actual read even if the file grows after stat. Never follow a swapped link.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.size > maxDevnotesBytes) throw new Error('Local read limit');
      const buffer = Buffer.allocUnsafe(opened.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const count = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
        if (!count) break;
        offset += count;
      }
      if (offset !== opened.size) throw new Error('File changed during read');
      return buffer.toString('utf8', 0, offset);
    } finally {
      fs.closeSync(fd);
    }
  }

  async select(project: ProjectConfig, worktree?: string | null, publish = true): Promise<Selection> {
    const warnings: string[] = [];
    let location: Selection['location'] = 'session';
    let devnotes: Selection['devnotes'];
    let status: keyof typeof failures = project.type === 'ssh' ? 'ssh_read_error' : 'local_read_error';
    try {
      let text = await this.read(project, worktree || project.path);
      if (text === null && worktree && worktree !== project.path) {
        location = 'main';
        text = await this.read(project, project.path);
      }
      status = 'export_error';
      const approval = this.approved(project);
      if (text !== null) {
        devnotes = typeof text === 'string' ? inspectInstructions(text)
          : { errors: [text.skipped], tokens: { summary: 0, instructions: 0 }, overLimit: [] };
        if (typeof text === 'string' && !devnotes.errors.length) {
          if (approval) warnings.push('Marked DEVNOTES.md replaces approved vault instructions.');
          warnings.push(...devnotes.overLimit.map(s => 'DEVNOTES.md: ' + s));
          let file = location === 'main' ? path.resolve(expandHome(project.path), 'DEVNOTES.md') : 'DEVNOTES.md';
          const remote = project.type === 'ssh';
          if (remote) file = this.exportCopy(project, text, publish, true);
          return { status: 'ok', source: 'devnotes', location, devnotes, warnings,
            block: tierZero(file, false, remote ? new Date().toISOString() : undefined) };
        }
        warnings.push('Skipped DEVNOTES.md: ' + devnotes.errors.join(', ') +
          (approval ? '. Using approved vault instructions.' : '. No instructions in use.'));
      }
      if (!approval) return { status: 'ok', source: 'none', location: devnotes && location, devnotes, warnings, block: '' };
      const file = this.exportCopy(project, approval.body, publish);
      return { status: 'ok', source: 'vault', location: devnotes && location, devnotes, warnings, block: tierZero(file, true) };
    } catch (err) {
      if (err instanceof SshUnavailable) status = 'ssh_unreachable';
      const failure = failures[status];
      return { status, source: 'unknown', warnings: [failure], block: failure };
    }
  }

  private snapshot(project: ProjectConfig) {
    const { note, rawBody } = this.vault.wikiBase(project, 'instructions');
    const live = rawBody ?? null;
    const approved = this.approved(project) ?? null;
    const revision = digest(JSON.stringify([project.domain, project.id, note?.id, note?.version, live, approved]));
    return { note, live, approved, revision };
  }

  private update(project: ProjectConfig, action: 'save' | 'approve', revision: string, body?: string) {
    const state = this.snapshot(project);
    if (state.revision !== revision) throw new VaultError(409, 'Instructions changed. Review the latest diff.');
    const text = action === 'save' ? body : state.live;
    if (typeof text !== 'string') throw new VaultError(400, 'Missing instructions body');
    const { errors, overLimit } = inspectInstructions(text);
    if (errors.length || overLimit.length) throw new VaultError(422, [...errors, ...overLimit].join('. '));
    let approved = text;
    if (action === 'save') {
      // Match the wiki writer's canonical body and final LF, only after checking raw markers.
      approved = normalizeBody(text) + '\n';
      this.vault.saveWiki(project, state.note, approved, {
        page: 'instructions', hubOnly: true, rawBody: approved, title: state.note?.title,
      });
      if (this.snapshot(project).live !== approved) throw new VaultError(409, 'Saved instructions differ. Review again.');
    }
    this.db.db.prepare(`INSERT INTO project_instructions(domain,project_id,body,approved_at) VALUES (?,?,?,?)
      ON CONFLICT(domain,project_id) DO UPDATE SET body=excluded.body, approved_at=excluded.approved_at`)
      .run(project.domain, project.id, approved, new Date().toISOString());
  }

  async brief(sessionId: string, projects: ReadonlyMap<string, ProjectConfig>) {
    const session = this.db.getSession(sessionId);
    if (!session || !usesVault(session)) return '';
    const project = projects.get(session.project_id);
    if (!project || (session.project_domain && session.project_domain !== project.domain)) return '';
    return (await this.select(project, session.worktree_path)).block;
  }

  register(app: FastifyInstance, projects: ReadonlyMap<string, ProjectConfig>) {
    const url = '/api/projects/:id/instructions';
    for (const action of ['read', 'save', 'approve'] as const) {
      app.route<{
        Params: { id: string }; Querystring: { sessionId?: string }; Body: { revision: string; body?: string };
      }>({
        method: action === 'read' ? 'GET' : action === 'save' ? 'PUT' : 'POST',
        url: action === 'approve' ? url + '/approve' : url,
        bodyLimit: 2 * MAX_NOTE_BYTES,
        handler: async (req, reply) => {
          reply.header('Cache-Control', 'no-store');
          const canApprove = hasPairedBrowser(req);
          if (action !== 'read' && !canApprove) {
            if (pairingMode() === 'off') return reply.code(403).send({ error: 'Approval requires browser pairing.' });
            return reply.code(401).send({ error: 'Pair this browser first.', code: 'pairing_required' });
          }
          if (!canApprove && !req.query.sessionId) {
            return reply.code(401).send({ error: 'A paired browser or a same-domain session is required.' });
          }
          try {
            const project = projects.get(req.params.id);
            if (!project) throw new VaultError(404, 'Project not found');
            const { sessionId } = req.query;
            const session = typeof sessionId === 'string' && sessionId ? this.db.getSession(sessionId) : undefined;
            // A session can scope a read to its domain. Its worktree belongs only to its own project.
            if (sessionId !== undefined && (!session || !usesVault(session) || session.project_domain !== project.domain ||
                projects.get(session.project_id)?.domain !== project.domain ||
                (action !== 'read' && session.project_id !== project.id))) {
              throw new VaultError(404, 'Session not found for project domain');
            }
            const worktree = session?.project_id === project.id ? session.worktree_path : null;
            if (action !== 'read') {
              if (typeof req.body?.revision !== 'string') throw new VaultError(400, 'Missing revision');
              this.update(project, action, req.body.revision, req.body.body);
            }
            const { block, ...selection } = await this.select(project, worktree, false);
            const { note, live, approved, revision } = this.snapshot(project);
            return { projectId: project.id, domain: project.domain, noteId: note?.id ?? null, revision, canApprove,
              live, approved, changed: live !== (approved?.body ?? null), template, limits,
              validation: live === null ? null : inspectInstructions(live),
              ...selection, tier0Tokens: estimateTokens(block) };
          } catch (err) {
            if (err instanceof VaultError) return reply.code(err.statusCode).send({ error: err.message });
            throw err;
          }
        },
      });
    }
  }
}
