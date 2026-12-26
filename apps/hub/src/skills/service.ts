import fs from 'node:fs';
import path from 'node:path';
import type { HubDatabase, SkillCacheInput } from '../db.js';
import { redactSecrets } from '../guard.js';
import type { DomainName, McpServerConfig, SkillRecord } from '../types.js';
import {
  isRemoteDisabled,
  loadSkillsConfig,
  resolveLocalClonePath,
  resolveMachineId,
  saveSkillsConfig,
  type SkillsConfigFile,
} from './config.js';
import {
  bumpSemVer,
  computeNextSkillVersion,
  MAX_SKILL_FILE_BYTES,
  normalizeSkillSlug,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  slugToSkillName,
  verifySkill,
  type ParsedSkillFile,
  type SemVerBumpMode,
  type SkillVerifyInput,
  type SkillVerifyResult,
} from './format.js';
import {
  assertPathConfined,
  atomicWriteFile,
  GitOpQueue,
  isAuthGitError,
  isMissingRemoteRefError,
  isNetworkGitError,
  safeReadConfinedFile,
  SkillsGitClient,
  type MachineMetricsFile,
  type SkillCommitEntry,
  type SkillConflictInfo,
} from './git.js';
import {
  EodMetricsScheduler,
  formatLocalDate,
  type MetricsFlushReason,
} from './metricsScheduler.js';
import { STARTER_SKILLS } from './starterSkills.js';

export type SkillsSyncState =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'pending_push'
  | 'offline'
  | 'conflict'
  | 'error';

export interface SkillsSyncStatus {
  state: SkillsSyncState;
  repoUrl: string;
  branch: string;
  headSha: string | null;
  aheadCount: number;
  behindCount: number;
  lastSyncedAt: string | null;
  lastMetricsFlushAt: string | null;
  lastMetricsFlushDate: string | null;
  pendingMetricsRuns: number;
  eodLocalTime: string;
  metricsSyncEnabled: boolean;
  lastError: string | null;
  conflict: SkillConflictInfo | null;
}

export interface CreateSkillInput {
  slug: string;
  name: string;
  description?: string;
  role: string;
  domains: DomainName[];
  requiredMcps: string[];
  promptTemplate: string;
  enabled?: boolean;
}

export interface UpdateSkillInput {
  name?: string;
  description?: string;
  role?: string;
  domains?: DomainName[];
  requiredMcps?: string[];
  promptTemplate?: string;
  enabled?: boolean;
  bump?: SemVerBumpMode;
  changeNote?: string;
}

export interface SkillsServiceOptions {
  db: HubDatabase;
  configDir?: string;
  getMcpConfigs?: () => McpServerConfig[];
  onSkillsUpdated?: (payload: { headSha: string | null; count: number }) => void;
  onSyncChanged?: (status: SkillsSyncStatus) => void;
}

export class SkillHttpError extends Error {
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'SkillHttpError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

const BACKOFF_STEPS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];

export class SkillsService {
  private readonly db: HubDatabase;
  private readonly configDir?: string;
  private readonly getMcpConfigs: () => McpServerConfig[];
  private readonly onSkillsUpdated?: (payload: { headSha: string | null; count: number }) => void;
  private readonly onSyncChanged?: (status: SkillsSyncStatus) => void;

  private config: SkillsConfigFile;
  private machineId: string;
  private git: SkillsGitClient;
  private queue: GitOpQueue;
  private scheduler: EodMetricsScheduler;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryAttempt = 0;

  constructor(options: SkillsServiceOptions) {
    this.db = options.db;
    this.configDir = options.configDir;
    this.getMcpConfigs = options.getMcpConfigs ?? (() => []);
    this.onSkillsUpdated = options.onSkillsUpdated;
    this.onSyncChanged = options.onSyncChanged;

    this.config = loadSkillsConfig(this.configDir);
    this.machineId = resolveMachineId(this.configDir);
    const localPath = resolveLocalClonePath(this.config);
    this.git = new SkillsGitClient(localPath);
    this.queue = new GitOpQueue(localPath);
    this.scheduler = new EodMetricsScheduler({
      getConfig: () => this.config,
      getSyncMeta: () => this.db.getSkillsSyncMeta(),
      getPendingSummary: () => this.db.getPendingSkillUsageSummary(),
      onFlush: async (reason) => {
        await this.flushMetrics({ reason });
      },
      onSkipNoOp: (todayLocal) => {
        this.db.saveSkillsSyncMeta({ last_metrics_flush_date: todayLocal });
        this.emitSyncChanged();
      },
    });
  }

  /**
   * Call after `await app.listen(...)`. Hydrates synchronously from local clone if present,
   * starts the EOD metrics scheduler, and triggers async startup fetch/reconcile.
   */
  init(): void {
    if (this.git.hasLocalRepo()) {
      try {
        this.hydrateFromDiskSync(null);
      } catch {
        // Will be reconciled by async startup fetch
      }
    }
    this.scheduler.start();

    if (this.config.autoSyncOnStartup && !isRemoteDisabled()) {
      void this.startupReconcile()
        .then(() => this.scheduler.checkStartupCatchUp())
        .catch((err) => {
          console.error(
            '[skills] Startup reconcile/catch-up failed:',
            redactSecrets((err as Error)?.message ?? String(err))
          );
        });
    } else {
      void this.scheduler.checkStartupCatchUp().catch((err) => {
        console.error(
          '[skills] Startup catch-up failed:',
          redactSecrets((err as Error)?.message ?? String(err))
        );
      });
    }
  }

  stop(): void {
    this.scheduler.stop();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  getConfig(): SkillsConfigFile {
    return this.config;
  }

  updateConfig(patch: Partial<SkillsConfigFile>): { config: SkillsConfigFile; sync: SkillsSyncStatus } {
    const prevRepoUrl = this.config.repoUrl;
    const prevBranch = this.config.branch;
    const prevPath = resolveLocalClonePath(this.config);
    const next = saveSkillsConfig(patch, this.configDir);
    const nextPath = resolveLocalClonePath(next);
    this.config = next;
    if (prevPath !== nextPath) {
      this.git = new SkillsGitClient(nextPath);
      this.queue = new GitOpQueue(nextPath);
    } else if (this.git.hasLocalRepo() && (prevRepoUrl !== next.repoUrl || prevBranch !== next.branch)) {
      const targetUrl = next.repoUrl;
      const targetBranch = next.branch;
      void this.queue
        .enqueue(async () => {
          if (prevRepoUrl !== targetUrl) {
            await this.git.setRemoteUrl(targetUrl);
          }
          if (prevBranch !== targetBranch) {
            try {
              await this.git.checkoutBranch(targetBranch, false);
            } catch {
              await this.git.checkoutBranch(targetBranch, true);
            }
          }
        })
        .catch((err) => {
          console.error(
            '[skills] Failed to sync git remote/branch after config update:',
            redactSecrets((err as Error)?.message ?? String(err))
          );
        });
    }
    const sync = this.getStatus();
    this.emitSyncChanged();
    return { config: this.config, sync };
  }

  getStatus(): SkillsSyncStatus {
    const meta = this.db.getSkillsSyncMeta();
    const pending = this.db.getPendingSkillUsageSummary();
    let conflict: SkillConflictInfo | null = null;
    if (meta.conflict_json) {
      try {
        conflict = JSON.parse(meta.conflict_json) as SkillConflictInfo;
      } catch {
        conflict = null;
      }
    }
    return {
      state: (meta.state as SkillsSyncState) || 'idle',
      repoUrl: this.config.repoUrl,
      branch: this.config.branch,
      headSha: meta.head_sha,
      aheadCount: meta.ahead_count,
      behindCount: meta.behind_count,
      lastSyncedAt: meta.last_synced_at,
      lastMetricsFlushAt: meta.last_metrics_flush_at,
      lastMetricsFlushDate: meta.last_metrics_flush_date,
      pendingMetricsRuns: pending.totalPendingRuns,
      eodLocalTime: this.config.metricsSync.eodLocalTime,
      metricsSyncEnabled: this.config.metricsSync.enabled,
      lastError: meta.last_error,
      conflict,
    };
  }

  listSkills(domain?: DomainName): SkillRecord[] {
    const all = this.db.listSkills();
    if (!domain) return all;
    return all.filter((sk) => {
      try {
        const domains = JSON.parse(sk.domains_json) as string[];
        return domains.includes(domain);
      } catch {
        return false;
      }
    });
  }

  verify(input: SkillVerifyInput): SkillVerifyResult {
    return verifySkill(input, this.getMcpConfigs());
  }

  recordRun(slug: string, ok = true): void {
    const normalized = slug.startsWith('/') ? slug : `/${slug}`;
    this.db.recordSkillRun(normalized, ok);
  }

  async createSkill(input: CreateSkillInput): Promise<{ skill: SkillRecord; sync: SkillsSyncStatus }> {
    const slug = normalizeSkillSlug(input.slug);
    const skillName = slugToSkillName(slug);
    const guard = this.verify({
      slug,
      promptTemplate: input.promptTemplate,
      domains: input.domains,
      requiredMcps: input.requiredMcps,
    });
    if (!guard.passed) {
      throw new SkillHttpError(422, guard.notes, guard);
    }

    return this.queue.enqueue(async () => {
      await this.ensureRepoReadyForMutation();
      const relPath = `skills/${skillName}/SKILL.md`;
      const absPath = path.join(this.git.localPath, relPath);
      if (fs.existsSync(absPath)) {
        throw new SkillHttpError(409, `Skill "${slug}" already exists.`);
      }

      const parsed: ParsedSkillFile = {
        id: `skill-${skillName}`,
        slug,
        name: input.name.trim(),
        description: (input.description ?? '').trim(),
        version: '1.0.0',
        role: input.role.trim() || 'implementer',
        domains: input.domains,
        requiredMcps: input.requiredMcps,
        enabled: input.enabled ?? true,
        updatedAt: new Date().toISOString(),
        promptTemplate: input.promptTemplate.trim(),
      };

      atomicWriteFile(absPath, serializeSkillMarkdown(parsed), this.git.localPath);
      const sha = await this.git.stageAndCommit(
        [relPath],
        `feat(skills): add ${slug} (v${parsed.version})`,
        this.config.gitAuthor
      );

      const skill = this.db.upsertSkill(this.toCacheInput(parsed, guard, sha));
      await this.reconcileAndPushAfterCommit();
      this.emitSkillsUpdated();
      return { skill, sync: this.getStatus() };
    });
  }

  async updateSkill(
    nameOrSlug: string,
    patch: UpdateSkillInput
  ): Promise<{ skill: SkillRecord; unchanged?: boolean; sync: SkillsSyncStatus }> {
    const slug = normalizeSkillSlug(nameOrSlug);
    const skillName = slugToSkillName(slug);

    return this.queue.enqueue(async () => {
      await this.ensureRepoReadyForMutation();
      const relPath = `skills/${skillName}/SKILL.md`;
      const absPath = path.join(this.git.localPath, relPath);
      if (!fs.existsSync(absPath)) {
        throw new SkillHttpError(404, `Skill "${slug}" not found.`);
      }

      const prev = parseSkillMarkdown(
        safeReadConfinedFile(this.git.localPath, absPath, MAX_SKILL_FILE_BYTES),
        skillName
      );
      const next: ParsedSkillFile = {
        ...prev,
        name: patch.name !== undefined ? patch.name.trim() : prev.name,
        description: patch.description !== undefined ? patch.description.trim() : prev.description,
        role: patch.role !== undefined ? patch.role.trim() : prev.role,
        domains: patch.domains !== undefined ? patch.domains : prev.domains,
        requiredMcps: patch.requiredMcps !== undefined ? patch.requiredMcps : prev.requiredMcps,
        promptTemplate:
          patch.promptTemplate !== undefined ? patch.promptTemplate.trim() : prev.promptTemplate,
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
      };

      const guard = this.verify({
        slug,
        promptTemplate: next.promptTemplate,
        domains: next.domains,
        requiredMcps: next.requiredMcps,
      });
      if (!guard.passed) {
        throw new SkillHttpError(422, guard.notes, guard);
      }

      const versionResult = computeNextSkillVersion(prev, next, patch.bump ?? 'auto');
      if (versionResult.unchanged) {
        const existing = this.db.getSkillBySlug(slug) ?? this.db.upsertSkill(this.toCacheInput(prev, guard, await this.git.getHeadSha()));
        return { skill: existing, unchanged: true, sync: this.getStatus() };
      }

      next.version = versionResult.version;
      next.updatedAt = new Date().toISOString();

      atomicWriteFile(absPath, serializeSkillMarkdown(next), this.git.localPath);
      const sha = await this.git.stageAndCommit(
        [relPath],
        `chore(skills): update ${slug} (v${prev.version} -> v${next.version})`,
        this.config.gitAuthor,
        patch.changeNote
      );

      const skill = this.db.upsertSkill(this.toCacheInput(next, guard, sha));
      await this.reconcileAndPushAfterCommit();
      this.emitSkillsUpdated();
      return { skill, unchanged: false, sync: this.getStatus() };
    });
  }

  async deleteSkill(nameOrSlug: string): Promise<{ deleted: true; slug: string; sync: SkillsSyncStatus }> {
    const slug = normalizeSkillSlug(nameOrSlug);
    const skillName = slugToSkillName(slug);

    return this.queue.enqueue(async () => {
      await this.ensureRepoReadyForMutation();
      const relDir = `skills/${skillName}`;
      const relFile = `${relDir}/SKILL.md`;
      const absFile = path.join(this.git.localPath, relFile);
      if (!fs.existsSync(absFile)) {
        throw new SkillHttpError(404, `Skill "${slug}" not found.`);
      }

      let prevVersion = '1.0.0';
      try {
        prevVersion = parseSkillMarkdown(
          safeReadConfinedFile(this.git.localPath, absFile, MAX_SKILL_FILE_BYTES),
          skillName
        ).version;
      } catch {
        // Use fallback version
      }

      await this.git.stageDeleteAndCommit(
        relDir,
        `chore(skills): delete ${slug} (was v${prevVersion})`,
        this.config.gitAuthor
      );

      this.db.deleteSkillCache(slug);
      await this.reconcileAndPushAfterCommit();
      this.emitSkillsUpdated();
      return { deleted: true, slug, sync: this.getStatus() };
    });
  }

  async syncNow(options?: { flushMetrics?: boolean }): Promise<{ skills: SkillRecord[]; sync: SkillsSyncStatus }> {
    if (options?.flushMetrics) {
      await this.flushMetrics({ reason: 'manual' });
    }
    await this.startupReconcile();
    return { skills: this.listSkills(), sync: this.getStatus() };
  }

  async resolveConflict(
    strategy: 'keep_local' | 'accept_remote'
  ): Promise<{ skills: SkillRecord[]; sync: SkillsSyncStatus }> {
    return this.queue.enqueue(async () => {
      const status = this.getStatus();
      if (!status.conflict) {
        throw new SkillHttpError(409, 'No active skills conflict to resolve.');
      }

      this.setSyncState('syncing', { last_error: null });
      try {
        await this.git.resolveConflict(
          strategy,
          this.config.branch,
          status.conflict,
          this.config.gitAuthor
        );
        const headSha = await this.git.getHeadSha();
        this.hydrateFromDiskSync(headSha);
        const { ahead, behind } = await this.git.getAheadBehind(this.config.branch);
        this.db.saveSkillsSyncMeta({
          state: ahead > 0 ? 'pending_push' : 'synced',
          head_sha: headSha,
          ahead_count: ahead,
          behind_count: behind,
          last_synced_at: new Date().toISOString(),
          last_error: null,
          conflict_json: null,
        });
        this.emitSkillsUpdated();
        this.emitSyncChanged();
        return { skills: this.listSkills(), sync: this.getStatus() };
      } catch (err) {
        this.handleGitError(err);
        throw err;
      }
    });
  }

  async getSkillHistory(nameOrSlug: string, limit = 25): Promise<{ slug: string; commits: SkillCommitEntry[] }> {
    const slug = normalizeSkillSlug(nameOrSlug);
    const skillName = slugToSkillName(slug);
    const relPath = `skills/${skillName}/SKILL.md`;
    const commits = await this.git.getFileHistory(relPath, limit);
    return { slug, commits };
  }

  async getSkillRevision(
    nameOrSlug: string,
    sha: string
  ): Promise<{ slug: string; sha: string; skill: ParsedSkillFile; diff: string }> {
    const slug = normalizeSkillSlug(nameOrSlug);
    const skillName = slugToSkillName(slug);
    const relPath = `skills/${skillName}/SKILL.md`;
    const raw = await this.git.showFileAtSha(sha, relPath);
    const skill = parseSkillMarkdown(raw, skillName);
    const diff = await this.git.diffFileFromSha(sha, relPath);
    return { slug, sha, skill, diff };
  }

  async restoreSkill(
    nameOrSlug: string,
    sha: string
  ): Promise<{ skill: SkillRecord; sync: SkillsSyncStatus }> {
    const slug = normalizeSkillSlug(nameOrSlug);
    const skillName = slugToSkillName(slug);

    return this.queue.enqueue(async () => {
      await this.ensureRepoReadyForMutation();
      const relPath = `skills/${skillName}/SKILL.md`;
      const absPath = path.join(this.git.localPath, relPath);
      const rawAtSha = await this.git.showFileAtSha(sha, relPath);
      const restored = parseSkillMarkdown(rawAtSha, skillName);

      let currentVersion = restored.version;
      if (fs.existsSync(absPath)) {
        try {
          currentVersion = parseSkillMarkdown(
            safeReadConfinedFile(this.git.localPath, absPath, MAX_SKILL_FILE_BYTES),
            skillName
          ).version;
        } catch {
          // Keep restored version as base
        }
      }

      const guard = this.verify({
        slug,
        promptTemplate: restored.promptTemplate,
        domains: restored.domains,
        requiredMcps: restored.requiredMcps,
      });
      if (!guard.passed) {
        throw new SkillHttpError(422, guard.notes, guard);
      }

      restored.version = bumpSemVer(currentVersion, 'minor');
      restored.updatedAt = new Date().toISOString();

      atomicWriteFile(absPath, serializeSkillMarkdown(restored), this.git.localPath);
      const shortSha = sha.slice(0, 7);
      const newSha = await this.git.stageAndCommit(
        [relPath],
        `chore(skills): restore ${slug} to v${restored.version} (from ${shortSha})`,
        this.config.gitAuthor
      );

      const skill = this.db.upsertSkill(this.toCacheInput(restored, guard, newSha));
      await this.reconcileAndPushAfterCommit();
      this.emitSkillsUpdated();
      return { skill, sync: this.getStatus() };
    });
  }

  async flushMetrics(options: { reason: MetricsFlushReason }): Promise<{ flushed: boolean; pendingRuns: number }> {
    return this.queue.enqueue(async () => {
      const pendingRows = this.db.getPendingSkillUsage();
      const todayLocal = formatLocalDate(new Date());

      if (pendingRows.length === 0) {
        this.db.saveSkillsSyncMeta({ last_metrics_flush_date: todayLocal });
        this.emitSyncChanged();
        return { flushed: false, pendingRuns: 0 };
      }

      if (!this.git.hasLocalRepo() || !(await this.git.hasValidHead())) {
        return { flushed: false, pendingRuns: pendingRows.reduce((s, r) => s + r.local_pending_runs, 0) };
      }

      const deltas = pendingRows.map((r) => ({
        slug: r.slug,
        pendingRuns: r.local_pending_runs,
        pendingSuccesses: r.local_pending_successes,
        localLastUsedAt: r.local_last_used_at,
      }));

      const relPath = `metrics/${this.machineId}.json`;
      const absPath = path.join(this.git.localPath, relPath);

      let prevMetricsRaw: string | null = null;
      let current: MachineMetricsFile = {
        schemaVersion: 1,
        machineId: this.machineId,
        updatedAt: new Date().toISOString(),
        skills: {},
      };
      if (fs.existsSync(absPath)) {
        try {
          prevMetricsRaw = safeReadConfinedFile(this.git.localPath, absPath, MAX_SKILL_FILE_BYTES);
          current = JSON.parse(prevMetricsRaw) as MachineMetricsFile;
        } catch {
          // Reinitialize malformed file
        }
      }

      const nextSkills: Record<string, { runs: number; successes: number; lastUsedAt: string | null }> = {
        ...(current.skills ?? {}),
      };
      for (const d of deltas) {
        const prev = nextSkills[d.slug] ?? { runs: 0, successes: 0, lastUsedAt: null };
        const runs = prev.runs + d.pendingRuns;
        const successes = prev.successes + d.pendingSuccesses;
        let lastUsedAt = prev.lastUsedAt;
        if (d.localLastUsedAt && (!lastUsedAt || d.localLastUsedAt > lastUsedAt)) {
          lastUsedAt = d.localLastUsedAt;
        }
        nextSkills[d.slug] = { runs, successes, lastUsedAt };
      }

      // Sort slug keys alphabetically for clean diffs
      const sortedSkills: MachineMetricsFile['skills'] = {};
      for (const key of Object.keys(nextSkills).sort()) {
        sortedSkills[key] = nextSkills[key];
      }

      const nextFile: MachineMetricsFile = {
        schemaVersion: 1,
        machineId: this.machineId,
        updatedAt: new Date().toISOString(),
        skills: sortedSkills,
      };

      const prefix =
        options.reason === 'catchup'
          ? 'catch-up usage sync'
          : 'daily usage sync';
      try {
        atomicWriteFile(absPath, `${JSON.stringify(nextFile, null, 2)}\n`, this.git.localPath);
        await this.git.stageAndCommit(
          [relPath],
          `chore(metrics): ${prefix} ${todayLocal} (${this.machineId})`,
          this.config.gitAuthor
        );
      } catch (err) {
        try {
          if (prevMetricsRaw !== null) {
            atomicWriteFile(absPath, prevMetricsRaw, this.git.localPath);
          } else if (fs.existsSync(absPath)) {
            fs.unlinkSync(absPath);
          }
        } catch {
          // Best-effort rollback
        }
        throw err;
      }

      // Immediately subtract exact snapshotted deltas after local commit succeeds
      this.db.commitPendingSkillUsage(deltas);
      this.db.saveSkillsSyncMeta({
        last_metrics_flush_at: new Date().toISOString(),
        last_metrics_flush_date: todayLocal,
      });

      await this.reconcileAndPushAfterCommit();
      this.emitSkillsUpdated();
      return {
        flushed: true,
        pendingRuns: this.db.getPendingSkillUsageSummary().totalPendingRuns,
      };
    });
  }

  private async startupReconcile(): Promise<void> {
    if (isRemoteDisabled()) return;

    await this.queue.enqueue(async () => {
      this.setSyncState('syncing', { last_error: null });
      const legacySnapshot = this.db.listRawLegacySkills();

      try {
        if (!this.git.hasLocalRepo()) {
          // Case A: Clone missing
          await this.git.cloneRepo(this.config.repoUrl);
          const hasHead = await this.git.hasValidHead();
          if (!hasHead) {
            // Empty remote repository -> bootstrap & migrate
            await this.git.checkoutBranch(this.config.branch, true);
            await this.bootstrapEmptyRepo(legacySnapshot);
            await this.git.pushBranch(this.config.branch, true);
          } else {
            try {
              await this.git.checkoutBranch(this.config.branch, false);
            } catch {
              await this.git.checkoutBranch(this.config.branch, true);
            }
          }
        } else {
          // Case B: Clone exists
          await this.git.ensureCleanWorkingTree();
          let remoteBranchMissing = false;
          try {
            await this.git.fetchBranch(this.config.branch);
          } catch (err) {
            if (isMissingRemoteRefError(err)) {
              remoteBranchMissing = true;
            } else {
              throw err;
            }
          }

          const hasHead = await this.git.hasValidHead();
          if (!hasHead) {
            await this.git.checkoutBranch(this.config.branch, true);
            await this.bootstrapEmptyRepo(legacySnapshot);
            await this.git.pushBranch(this.config.branch, true);
          } else if (remoteBranchMissing) {
            await this.git.pushBranch(this.config.branch, true);
          } else {
            const { ahead, behind } = await this.git.getAheadBehind(this.config.branch);
            if (ahead === 0 && behind > 0) {
              await this.git.pullFastForward(this.config.branch);
            } else if (ahead > 0) {
              const rebase = await this.git.rebaseOntoOrigin(this.config.branch, this.config.gitAuthor);
              if (!rebase.ok) {
                this.recordConflict(rebase.conflict);
                return;
              }
              await this.git.pushBranch(this.config.branch);
            }
          }
        }

        const headSha = await this.git.getHeadSha();
        this.hydrateFromDiskSync(headSha, legacySnapshot);
        const { ahead, behind } = await this.git.getAheadBehind(this.config.branch);
        this.retryAttempt = 0;
        this.clearRetryTimer();
        this.db.saveSkillsSyncMeta({
          state: ahead > 0 ? 'pending_push' : 'synced',
          head_sha: headSha,
          ahead_count: ahead,
          behind_count: behind,
          last_synced_at: new Date().toISOString(),
          last_error: null,
          conflict_json: null,
        });
        this.emitSkillsUpdated();
        this.emitSyncChanged();
      } catch (err) {
        // If clone failed offline and DB is empty, populate read-only starter fallback
        if (!this.git.hasLocalRepo() && legacySnapshot.length === 0) {
          this.hydrateStarterFallback();
        }
        this.handleGitError(err);
      }
    });
  }

  private async ensureRepoReadyForMutation(): Promise<void> {
    if (!this.git.hasLocalRepo()) {
      if (isRemoteDisabled()) {
        throw new SkillHttpError(503, 'Skills repository is not initialized locally.');
      }
      await this.git.cloneRepo(this.config.repoUrl);
      if (!(await this.git.hasValidHead())) {
        await this.git.checkoutBranch(this.config.branch, true);
        await this.bootstrapEmptyRepo(this.db.listRawLegacySkills());
      }
    }
    await this.git.ensureCleanWorkingTree();
  }

  private async reconcileAndPushAfterCommit(): Promise<void> {
    if (!this.config.autoPushOnEdit || isRemoteDisabled()) {
      const headSha = await this.git.getHeadSha();
      const { ahead, behind } = await this.git.getAheadBehind(this.config.branch);
      this.db.saveSkillsSyncMeta({
        state: ahead > 0 ? 'pending_push' : 'synced',
        head_sha: headSha,
        ahead_count: ahead,
        behind_count: behind,
      });
      this.emitSyncChanged();
      return;
    }

    this.setSyncState('syncing', { last_error: null });
    try {
      let remoteBranchMissing = false;
      try {
        await this.git.fetchBranch(this.config.branch);
      } catch (err) {
        if (isMissingRemoteRefError(err)) {
          remoteBranchMissing = true;
        } else {
          throw err;
        }
      }

      if (remoteBranchMissing) {
        await this.git.pushBranch(this.config.branch, true);
      } else {
        const { behind } = await this.git.getAheadBehind(this.config.branch);
        if (behind > 0) {
          const rebase = await this.git.rebaseOntoOrigin(this.config.branch, this.config.gitAuthor);
          if (!rebase.ok) {
            this.recordConflict(rebase.conflict);
            return;
          }
        }
        await this.git.pushBranch(this.config.branch);
      }

      const headSha = await this.git.getHeadSha();
      this.hydrateFromDiskSync(headSha);
      const counts = await this.git.getAheadBehind(this.config.branch);
      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.db.saveSkillsSyncMeta({
        state: 'synced',
        head_sha: headSha,
        ahead_count: counts.ahead,
        behind_count: counts.behind,
        last_synced_at: new Date().toISOString(),
        last_error: null,
        conflict_json: null,
      });
      this.emitSkillsUpdated();
      this.emitSyncChanged();
    } catch (err) {
      this.handleGitError(err);
    }
  }

  private async bootstrapEmptyRepo(
    legacySkills: Array<SkillRecord & { description?: string; updated_at?: string | null }>
  ): Promise<void> {
    const readmePath = path.join(this.git.localPath, 'README.md');
    atomicWriteFile(
      readmePath,
      '# niu-skills\n\nUnified Git-backed skills repository managed by 9hub.\n',
      this.git.localPath
    );

    const bySlug = new Map<string, ParsedSkillFile>();
    for (const starter of STARTER_SKILLS) {
      bySlug.set(starter.slug, {
        id: starter.id,
        slug: starter.slug,
        name: starter.name,
        description: starter.description,
        version: starter.version,
        role: starter.role,
        domains: starter.domains,
        requiredMcps: starter.requiredMcps,
        enabled: starter.enabled,
        updatedAt: new Date().toISOString(),
        promptTemplate: starter.promptTemplate,
      });
    }

    const legacyMetrics: MachineMetricsFile['skills'] = {};
    for (const row of legacySkills) {
      let domains: DomainName[] = ['WORK', 'PERSONAL', 'EXTRAS'];
      let requiredMcps: string[] = [];
      try {
        domains = JSON.parse(row.domains_json) as DomainName[];
      } catch {
        // Keep default
      }
      try {
        requiredMcps = JSON.parse(row.required_mcps_json) as string[];
      } catch {
        // Keep default
      }
      const slug = normalizeSkillSlug(row.slug);
      bySlug.set(slug, {
        id: row.id || `skill-${slug.slice(1)}`,
        slug,
        name: row.name,
        description: row.description ?? '',
        version: row.version || '1.0.0',
        role: row.role || 'implementer',
        domains,
        requiredMcps,
        enabled: row.enabled !== 0,
        updatedAt: row.updated_at || new Date().toISOString(),
        promptTemplate: row.prompt_template,
      });
      if (row.runs_count > 0) {
        legacyMetrics[slug] = {
          runs: row.runs_count,
          successes: row.success_count,
          lastUsedAt: row.last_used_at ?? null,
        };
      }
    }

    const pathsToAdd: string[] = ['README.md'];
    for (const skill of bySlug.values()) {
      const relPath = `skills/${slugToSkillName(skill.slug)}/SKILL.md`;
      atomicWriteFile(
        path.join(this.git.localPath, relPath),
        serializeSkillMarkdown(skill),
        this.git.localPath
      );
      pathsToAdd.push(relPath);
    }

    if (Object.keys(legacyMetrics).length > 0) {
      const sorted: MachineMetricsFile['skills'] = {};
      for (const k of Object.keys(legacyMetrics).sort()) {
        sorted[k] = legacyMetrics[k];
      }
      const metricsRel = `metrics/${this.machineId}.json`;
      const metricsDoc: MachineMetricsFile = {
        schemaVersion: 1,
        machineId: this.machineId,
        updatedAt: new Date().toISOString(),
        skills: sorted,
      };
      atomicWriteFile(
        path.join(this.git.localPath, metricsRel),
        `${JSON.stringify(metricsDoc, null, 2)}\n`,
        this.git.localPath
      );
      pathsToAdd.push(metricsRel);
    }

    await this.git.stageAndCommit(
      pathsToAdd,
      'chore(skills): bootstrap unified git-backed skills repository',
      this.config.gitAuthor
    );
  }

  private hydrateFromDiskSync(
    headSha: string | null,
    legacySnapshot?: Array<SkillRecord>
  ): void {
    const skillsDir = path.join(this.git.localPath, 'skills');
    const cacheInputs: SkillCacheInput[] = [];

    if (fs.existsSync(skillsDir)) {
      try {
        assertPathConfined(this.git.localPath, skillsDir);
        const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
          if (!fs.existsSync(skillFile)) continue;
          try {
            const raw = safeReadConfinedFile(this.git.localPath, skillFile, MAX_SKILL_FILE_BYTES);
            const parsed = parseSkillMarkdown(raw, entry.name);
            const guard = this.verify({
              slug: parsed.slug,
              promptTemplate: parsed.promptTemplate,
              domains: parsed.domains,
              requiredMcps: parsed.requiredMcps,
            });
            cacheInputs.push(this.toCacheInput(parsed, guard, headSha));
          } catch {
            // Skip unreadable/malformed/oversized/symlink skill file
          }
        }
      } catch {
        // Skip unconfined/symlinked skills directory
      }
    }

    this.db.replaceSkillsCache(cacheInputs);

    // Aggregate metrics/*.json across all machines
    const metricsDir = path.join(this.git.localPath, 'metrics');
    const aggregated: Record<string, { runs: number; successes: number; lastUsedAt: string | null }> = {};
    if (fs.existsSync(metricsDir)) {
      try {
        assertPathConfined(this.git.localPath, metricsDir);
        for (const entry of fs.readdirSync(metricsDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
          try {
            const rawMetrics = safeReadConfinedFile(
              this.git.localPath,
              path.join(metricsDir, entry.name),
              MAX_SKILL_FILE_BYTES
            );
            const doc = JSON.parse(rawMetrics) as MachineMetricsFile;
            for (const [slug, stats] of Object.entries(doc.skills ?? {})) {
              const prev = aggregated[slug] ?? { runs: 0, successes: 0, lastUsedAt: null };
              const runs = prev.runs + (Number(stats.runs) || 0);
              const successes = prev.successes + (Number(stats.successes) || 0);
              let lastUsedAt = prev.lastUsedAt;
              if (stats.lastUsedAt && (!lastUsedAt || stats.lastUsedAt > lastUsedAt)) {
                lastUsedAt = stats.lastUsedAt;
              }
              aggregated[slug] = { runs, successes, lastUsedAt };
            }
          } catch {
            // Skip malformed/oversized/symlink metrics file
          }
        }
      } catch {
        // Skip unconfined/symlinked metrics directory
      }
    }

    this.db.syncRemoteSkillUsage(aggregated);

    // Preserve any legacy SQLite runs_count not yet reflected in remote metrics
    if (legacySnapshot) {
      for (const row of legacySnapshot) {
        if (row.runs_count > 0) {
          this.db.seedLegacyPendingUsage(row.slug, row.runs_count, row.success_count, row.last_used_at);
        }
      }
    }
  }

  private hydrateStarterFallback(): void {
    const inputs: SkillCacheInput[] = STARTER_SKILLS.map((s) => {
      const guard = this.verify({
        slug: s.slug,
        promptTemplate: s.promptTemplate,
        domains: s.domains,
        requiredMcps: s.requiredMcps,
      });
      return {
        id: s.id,
        slug: s.slug,
        name: s.name,
        description: s.description,
        version: s.version,
        source: 'git',
        role: s.role,
        domains: s.domains,
        requiredMcps: s.requiredMcps,
        promptTemplate: s.promptTemplate,
        enabled: s.enabled,
        verified: guard.passed,
        reviewScore: guard.score,
        reviewNotes: guard.notes,
        updatedAt: null,
        gitSha: null,
        sourceSha: null,
      };
    });
    this.db.replaceSkillsCache(inputs);
  }

  private toCacheInput(
    parsed: ParsedSkillFile,
    guard: SkillVerifyResult,
    sha: string | null
  ): SkillCacheInput {
    return {
      id: parsed.id,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      version: parsed.version,
      source: 'git',
      role: parsed.role,
      domains: parsed.domains,
      requiredMcps: parsed.requiredMcps,
      promptTemplate: parsed.promptTemplate,
      enabled: parsed.enabled,
      verified: guard.passed,
      reviewScore: guard.score,
      reviewNotes: guard.notes,
      updatedAt: parsed.updatedAt,
      gitSha: sha,
      sourceSha: sha,
    };
  }

  private setSyncState(
    state: SkillsSyncState,
    extra: { last_error?: string | null; conflict_json?: string | null } = {}
  ): void {
    this.db.saveSkillsSyncMeta({ state, ...extra });
    this.emitSyncChanged();
  }

  private recordConflict(conflict: SkillConflictInfo): void {
    this.db.saveSkillsSyncMeta({
      state: 'conflict',
      conflict_json: JSON.stringify(conflict),
      last_error: `Rebase conflict in ${conflict.files.join(', ')} (backup: ${conflict.backupBranch})`,
    });
    this.emitSyncChanged();
  }

  private handleGitError(err: unknown): void {
    const redacted = redactSecrets((err as Error)?.message ?? String(err));
    const current = this.db.getSkillsSyncMeta();
    let nextState: SkillsSyncState = 'error';

    if (isAuthGitError(err)) {
      nextState = 'error';
    } else if (isNetworkGitError(err) || current.ahead_count > 0) {
      nextState = current.ahead_count > 0 ? 'pending_push' : 'offline';
      this.scheduleBackoffRetry();
    }

    this.db.saveSkillsSyncMeta({
      state: nextState,
      last_error: redacted,
    });
    this.emitSyncChanged();
  }

  private scheduleBackoffRetry(): void {
    if (this.retryTimer || isRemoteDisabled()) return;
    const delay = BACKOFF_STEPS_MS[Math.min(this.retryAttempt, BACKOFF_STEPS_MS.length - 1)];
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // A lock timeout rejects here; try again later instead of ending the hub.
      this.startupReconcile().catch(() => this.scheduleBackoffRetry());
    }, delay);
    this.retryTimer.unref();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private emitSkillsUpdated(): void {
    if (!this.onSkillsUpdated) return;
    const meta = this.db.getSkillsSyncMeta();
    this.onSkillsUpdated({
      headSha: meta.head_sha,
      count: this.db.listSkills().length,
    });
  }

  private emitSyncChanged(): void {
    if (!this.onSyncChanged) return;
    this.onSyncChanged(this.getStatus());
  }
}
