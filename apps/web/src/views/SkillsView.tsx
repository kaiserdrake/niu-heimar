import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  CloudOff,
  GitBranch,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { hubFetch } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Modal } from '../components/Modal';
import { formatRelativeShort, parseJsonArray } from '../lib/format';
import { LiveText } from '../lib/liveText';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import type {
  DomainName,
  McpServerConfig,
  SkillCommitEntry,
  SkillRecord,
  SkillsSyncState,
  SkillsSyncStatus,
} from '../types';

// ============================================================================
// Unified Git-Backed Skills View
// ============================================================================

type BumpMode = 'auto' | 'patch' | 'minor' | 'major';
type DomainFilter = 'ALL' | DomainName;
type EditSuggestedField = 'name' | 'description' | 'role' | 'promptTemplate' | 'changeNote';

interface VerifyReport {
  passed: boolean;
  score: string;
  checks: Array<
    | { name: string; label?: string; passed: boolean; ok?: boolean; message?: string; fix?: string }
    | { label: string; ok: boolean; message?: string; fix?: string }
  >;
}

interface SkillDraftResponse {
  draft: {
    slug: string;
    name: string;
    description: string;
    role: string;
    domains: DomainName[];
    requiredMcps: string[];
    promptTemplate: string;
    changeNote?: string;
  };
  provider: string;
  model: string;
}

function normalizeCheck(check: VerifyReport['checks'][number]) {
  const ok = 'ok' in check && typeof check.ok === 'boolean' ? check.ok : 'passed' in check ? check.passed : false;
  const label = ('label' in check && check.label) || ('name' in check && check.name) || 'check';
  const message = 'message' in check ? check.message : undefined;
  const fix = 'fix' in check ? check.fix : undefined;
  return { ok, label, message, fix };
}

interface HistoricalSkillSnapshot {
  slug?: string;
  name?: string;
  description?: string;
  version?: string;
  role?: string;
  domains?: string[];
  domains_json?: string;
  requiredMcps?: string[];
  required_mcps?: string[];
  required_mcps_json?: string;
  promptTemplate?: string;
  prompt_template?: string;
  enabled?: boolean | number;
  updated_at?: string;
}

interface SkillRevisionResponse {
  slug: string;
  sha: string;
  skill: HistoricalSkillSnapshot | null;
  diff: string;
}

const ALL_DOMAINS: DomainName[] = ['WORK', 'PERSONAL', 'EXTRAS'];

function skillPathName(slug: string): string {
  return encodeURIComponent(slug.replace(/^\/+/, ''));
}

function parseSemVer(version?: string | null): [number, number, number] {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec((version || '').trim());
  if (!m) return [1, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function computeNextVersion(
  current: string,
  bump: BumpMode,
  behavioralChanged: boolean,
  anyChanged: boolean
): string {
  const [maj, min, pat] = parseSemVer(current);
  if (!anyChanged) return `${maj}.${min}.${pat}`;
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  if (bump === 'patch') return `${maj}.${min}.${pat + 1}`;
  return behavioralChanged ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
}

function computeRestoreVersion(current: string): string {
  const [maj, min] = parseSemVer(current);
  return `${maj}.${min + 1}.0`;
}

function formatRepoShort(repoUrl?: string): string {
  if (!repoUrl) return '';
  return repoUrl
    .replace(/^https?:\/\/[^/]+\//i, '')
    .replace(/^ssh:\/\/[^/]+\//i, '')
    .replace(/^git@[^:]+:/i, '')
    .replace(/\.git$/i, '');
}

function formatRelativeLabel(ts?: string | null): string {
  const rel = formatRelativeShort(ts);
  if (!rel) return 'never';
  return rel === 'now' ? 'just now' : `${rel} ago`;
}

function sortedKey(items: string[]): string {
  return [...items].sort().join('\0');
}

function normalizeHistoricalSkill(raw: HistoricalSkillSnapshot | null) {
  if (!raw) return null;
  const domains = Array.isArray(raw.domains)
    ? raw.domains
    : raw.domains_json
      ? parseJsonArray<string>(raw.domains_json)
      : [];
  const requiredMcps = Array.isArray(raw.requiredMcps)
    ? raw.requiredMcps
    : Array.isArray(raw.required_mcps)
      ? raw.required_mcps
      : raw.required_mcps_json
        ? parseJsonArray<string>(raw.required_mcps_json)
        : [];
  const prompt = raw.promptTemplate ?? raw.prompt_template ?? '';
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  return {
    name: raw.name || raw.slug || '',
    description: raw.description || '',
    version: raw.version || '1.0.0',
    role: raw.role || '',
    domains,
    requiredMcps,
    prompt,
    enabled,
    updatedAt: raw.updated_at || '',
  };
}

function getSyncPillStyle(state: SkillsSyncState, aheadCount: number, t: ThemeTokens): {
  label: string;
  color: string;
  pulse?: boolean;
} {
  switch (state) {
    case 'idle':
      return { label: 'Idle', color: t.textPrimary };
    case 'synced':
      return { label: 'Synced', color: t.green };
    case 'syncing':
      return { label: 'Syncing…', color: t.cyan, pulse: true };
    case 'pending_push':
      return { label: `Pending (${Math.max(1, aheadCount)})`, color: t.yellow };
    case 'offline':
      return { label: 'Offline', color: t.yellow };
    case 'conflict':
      return { label: 'Conflict', color: t.red };
    case 'error':
      return { label: 'Error', color: t.red };
  }
}

export function SkillsView({
  skills,
  mcpServers,
  roleKeys,
  syncStatus: externalSyncStatus,
  onSyncStatusChange,
  onReloadSkills,
  onRunSkillInChat,
  onOpenGitSettings,
  onNotify,
  t,
}: {
  skills: SkillRecord[];
  mcpServers: Pick<McpServerConfig, 'id' | 'name' | 'workAllowed'>[];
  roleKeys: string[];
  syncStatus?: SkillsSyncStatus | null;
  onSyncStatusChange?: (s: SkillsSyncStatus) => void;
  onReloadSkills: () => Promise<void>;
  onRunSkillInChat: (sk: SkillRecord) => void;
  onOpenGitSettings?: () => void;
  onNotify: (msg: string) => void;
  t: ThemeTokens;
}) {
  const [subTab, setSubTab] = useState<'catalog' | 'wizard' | 'stats'>('catalog');
  const [localSyncStatus, setLocalSyncStatus] = useState<SkillsSyncStatus | null>(
    externalSyncStatus ?? null
  );
  const sync = externalSyncStatus !== undefined ? externalSyncStatus ?? localSyncStatus : localSyncStatus;

  const [syncingNow, setSyncingNow] = useState(false);
  const [flushingMetrics, setFlushingMetrics] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);

  // Catalog filters
  const [searchQuery, setSearchQuery] = useState('');
  const [domainFilter, setDomainFilter] = useState<DomainFilter>('ALL');

  // Create Skill Wizard state
  const [wizStep, setWizStep] = useState(1);
  const [wizSpecs, setWizSpecs] = useState('');
  const [wizDrafting, setWizDrafting] = useState(false);
  const [wizDraftError, setWizDraftError] = useState<string | null>(null);
  const [wizSlug, setWizSlug] = useState('/perf-profile');
  const [wizName, setWizName] = useState('Zero-Copy Perf Profiler');
  const [wizDesc, setWizDesc] = useState('');
  const [wizRole, setWizRole] = useState(roleKeys.includes('tester') ? 'tester' : roleKeys[0] || 'implementer');
  const [wizDomains, setWizDomains] = useState<DomainName[]>(['WORK', 'PERSONAL']);
  const [wizMcps, setWizMcps] = useState<string[]>(['herdr-core']);
  const [wizPrompt, setWizPrompt] = useState(
    'Run benchmarks on {{branch}}, compare against baseline, and attach a summary note to Vault/Learnings/.'
  );
  const [verifyReport, setVerifyReport] = useState<VerifyReport | null>(null);
  const [wizSubmitting, setWizSubmitting] = useState(false);

  // Edit Skill modal state
  const [editTarget, setEditTarget] = useState<SkillRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editDomains, setEditDomains] = useState<DomainName[]>([]);
  const [editMcps, setEditMcps] = useState<string[]>([]);
  const [editPrompt, setEditPrompt] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);
  const [editBump, setEditBump] = useState<BumpMode>('auto');
  const [editChangeNote, setEditChangeNote] = useState('');
  const [editVerifyReport, setEditVerifyReport] = useState<VerifyReport | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editRefineFocus, setEditRefineFocus] = useState('');
  const [editSuggesting, setEditSuggesting] = useState(false);
  const [editSuggestedFields, setEditSuggestedFields] = useState<Set<EditSuggestedField>>(() => new Set());
  const [editSuggestedDomains, setEditSuggestedDomains] = useState<Set<DomainName>>(() => new Set());
  const [editSuggestedMcps, setEditSuggestedMcps] = useState<Set<string>>(() => new Set());

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<SkillRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Version History modal state
  const [historyTarget, setHistoryTarget] = useState<SkillRecord | null>(null);
  const [historyCommits, setHistoryCommits] = useState<SkillCommitEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [revisionDetail, setRevisionDetail] = useState<SkillRevisionResponse | null>(null);
  const [revisionLoading, setRevisionLoading] = useState(false);
  const [historyViewMode, setHistoryViewMode] = useState<'preview' | 'diff'>('preview');
  const [restoring, setRestoring] = useState(false);

  const applySync = (next?: SkillsSyncStatus | null) => {
    if (!next) return;
    setLocalSyncStatus(next);
    onSyncStatusChange?.(next);
  };

  useEffect(() => {
    if (externalSyncStatus) {
      setLocalSyncStatus(externalSyncStatus);
    }
  }, [externalSyncStatus]);

  useEffect(() => {
    if (externalSyncStatus !== undefined) return;
    let cancelled = false;
    hubFetch<SkillsSyncStatus>('/api/skills/status')
      .then((status) => {
        if (!cancelled && status) {
          applySync(status);
        }
      })
      .catch(() => {
        // Non-fatal on mount if hub hasn't exposed /api/skills/status yet
      });
    return () => {
      cancelled = true;
    };
  }, [externalSyncStatus]);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return skills.filter((sk) => {
      if (domainFilter !== 'ALL') {
        const domains = parseJsonArray<string>(sk.domains_json);
        if (!domains.includes(domainFilter)) return false;
      }
      if (!q) return true;
      return (
        sk.slug.toLowerCase().includes(q) ||
        sk.name.toLowerCase().includes(q) ||
        (sk.description || '').toLowerCase().includes(q) ||
        sk.role.toLowerCase().includes(q) ||
        sk.prompt_template.toLowerCase().includes(q)
      );
    });
  }, [skills, searchQuery, domainFilter]);

  const sortedByRuns = useMemo(
    () => [...skills].sort((a, b) => b.runs_count - a.runs_count),
    [skills]
  );

  const totalRuns = skills.reduce((acc, s) => acc + s.runs_count, 0);
  const maxRuns = Math.max(1, ...skills.map((s) => s.runs_count));

  const metricsInfo = {
    enabled: sync?.metricsSyncEnabled ?? true,
    eodLocalTime: sync?.eodLocalTime ?? '23:55',
    pendingRuns: sync?.pendingMetricsRuns ?? 0,
    lastFlushAt: sync?.lastMetricsFlushAt ?? null,
  };

  const syncTooltip = useMemo(() => {
    if (!sync) return 'Skills repository status unavailable';
    const lines = [
      `Repo: ${sync.repoUrl || 'not configured'}`,
      `Branch: ${sync.branch || 'main'}`,
      `HEAD: ${sync.headSha ? sync.headSha.slice(0, 7) : '—'}`,
      `Last synced: ${formatRelativeLabel(sync.lastSyncedAt)}`,
    ];
    if (sync.aheadCount > 0) lines.push(`Ahead: ${sync.aheadCount}`);
    if (sync.behindCount > 0) lines.push(`Behind: ${sync.behindCount}`);
    if (sync.lastError) lines.push(`Error: ${sync.lastError}`);
    return lines.join('\n');
  }, [sync]);

  const reportSyncResult = (status: SkillsSyncStatus | undefined, success: string) => {
    if (status?.state === 'offline' || status?.state === 'error' || status?.state === 'conflict') {
      setViewError(status.lastError || `Skills sync failed (${status.state})`);
      return;
    }
    onNotify(success);
  };

  const handleSyncNow = async () => {
    setViewError(null);
    setSyncingNow(true);
    try {
      const res = await hubFetch<{ skills?: SkillRecord[]; sync?: SkillsSyncStatus }>(
        '/api/skills/sync',
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      applySync(res.sync);
      await onReloadSkills();
      reportSyncResult(res.sync, 'Skills synced with repository');
    } catch (err: unknown) {
      setViewError(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingNow(false);
    }
  };

  const handleFlushMetrics = async () => {
    setViewError(null);
    setFlushingMetrics(true);
    try {
      const res = await hubFetch<{ skills?: SkillRecord[]; sync?: SkillsSyncStatus }>(
        '/api/skills/sync',
        {
          method: 'POST',
          body: JSON.stringify({ flushMetrics: true }),
        }
      );
      applySync(res.sync);
      await onReloadSkills();
      reportSyncResult(res.sync, 'Flushed skill usage metrics to repository');
    } catch (err: unknown) {
      setViewError(`Metrics flush failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFlushingMetrics(false);
    }
  };

  const handleResolveConflict = async (strategy: 'keep_local' | 'accept_remote') => {
    setViewError(null);
    setResolvingConflict(true);
    try {
      const res = await hubFetch<{ skills?: SkillRecord[]; sync?: SkillsSyncStatus }>(
        '/api/skills/resolve-conflict',
        {
          method: 'POST',
          body: JSON.stringify({ strategy }),
        }
      );
      applySync(res.sync);
      await onReloadSkills();
      onNotify(
        strategy === 'keep_local'
          ? 'Resolved conflict by keeping local changes'
          : 'Resolved conflict by accepting remote version'
      );
    } catch (err: unknown) {
      setViewError(`Conflict resolution failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleToggleEnabled = async (sk: SkillRecord) => {
    setViewError(null);
    setTogglingSlug(sk.slug);
    const nextEnabled = !sk.enabled;
    try {
      const res = await hubFetch<{ skill?: SkillRecord; sync?: SkillsSyncStatus }>(
        `/api/skills/${skillPathName(sk.slug)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: nextEnabled, bump: 'patch' }),
        }
      );
      applySync(res.sync);
      await onReloadSkills();
      onNotify(`${nextEnabled ? 'Enabled' : 'Disabled'} ${sk.slug}`);
    } catch (err: unknown) {
      setViewError(`Failed to update ${sk.slug}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTogglingSlug(null);
    }
  };

  // Wizard handlers
  const handleDraftFromSpecs = async () => {
    const trimmed = wizSpecs.trim();
    if (!trimmed) {
      setWizDraftError('Please describe the skill or paste rough specs first.');
      return;
    }
    setWizDraftError(null);
    setWizDrafting(true);
    try {
      const res = await hubFetch<SkillDraftResponse>('/api/skills/draft', {
        method: 'POST',
        body: JSON.stringify({ specs: trimmed }),
      });
      const d = res.draft;
      if (d) {
        if (typeof d.slug === 'string' && d.slug.trim()) setWizSlug(d.slug.trim());
        if (typeof d.name === 'string' && d.name.trim()) setWizName(d.name.trim());
        if (typeof d.description === 'string') setWizDesc(d.description);
        if (typeof d.role === 'string' && d.role.trim()) setWizRole(d.role.trim());
        if (Array.isArray(d.domains)) {
          const validDomains = d.domains.filter((dom): dom is DomainName =>
            ALL_DOMAINS.includes(dom)
          );
          setWizDomains(validDomains);
        }
        if (Array.isArray(d.requiredMcps)) {
          setWizMcps(d.requiredMcps.filter((m): m is string => typeof m === 'string'));
        }
        if (typeof d.promptTemplate === 'string') setWizPrompt(d.promptTemplate);
      }
      setVerifyReport(null);
      const via = [res.provider, res.model].filter(Boolean).join('/');
      onNotify(via ? `Drafted skill via ${via}` : 'Drafted skill from specs');
      setWizStep(2);
    } catch (err: unknown) {
      setWizDraftError(`Draft failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWizDrafting(false);
    }
  };

  const runVerify = async () => {
    setViewError(null);
    try {
      const res = await hubFetch<VerifyReport>('/api/skills/verify', {
        method: 'POST',
        body: JSON.stringify({
          slug: wizSlug,
          promptTemplate: wizPrompt,
          domains: wizDomains,
          requiredMcps: wizMcps,
        }),
      });
      setVerifyReport(res);
    } catch (err: unknown) {
      setViewError(`Verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePublishWizard = async () => {
    setViewError(null);
    setWizSubmitting(true);
    try {
      const res = await hubFetch<{ skill?: SkillRecord; sync?: SkillsSyncStatus }>('/api/skills', {
        method: 'POST',
        body: JSON.stringify({
          slug: wizSlug,
          name: wizName,
          description: wizDesc.trim() || undefined,
          role: wizRole,
          domains: wizDomains,
          requiredMcps: wizMcps,
          promptTemplate: wizPrompt,
          enabled: true,
        }),
      });
      applySync(res.sync);
      await onReloadSkills();
      onNotify(`Saved & pushed ${wizSlug}`);
      setSubTab('catalog');
      setWizStep(1);
      setWizSpecs('');
      setWizDraftError(null);
      setVerifyReport(null);
    } catch (err: unknown) {
      setViewError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWizSubmitting(false);
    }
  };

  // Edit modal handlers
  const clearEditSuggestedDiffs = () => {
    setEditSuggestedFields(new Set());
    setEditSuggestedDomains(new Set());
    setEditSuggestedMcps(new Set());
  };

  const clearSuggestedField = (field: EditSuggestedField) => {
    setEditSuggestedFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  };

  const clearSuggestedDomain = (dom: DomainName) => {
    setEditSuggestedDomains((prev) => {
      if (!prev.has(dom)) return prev;
      const next = new Set(prev);
      next.delete(dom);
      return next;
    });
  };

  const clearSuggestedMcp = (mcpId: string) => {
    setEditSuggestedMcps((prev) => {
      if (!prev.has(mcpId)) return prev;
      const next = new Set(prev);
      next.delete(mcpId);
      return next;
    });
  };

  const openEditModal = (sk: SkillRecord) => {
    setEditTarget(sk);
    setEditName(sk.name);
    setEditDesc(sk.description || '');
    setEditRole(sk.role);
    setEditDomains(parseJsonArray<DomainName>(sk.domains_json));
    setEditMcps(parseJsonArray<string>(sk.required_mcps_json));
    setEditPrompt(sk.prompt_template);
    setEditEnabled(Boolean(sk.enabled));
    setEditBump('auto');
    setEditChangeNote('');
    setEditVerifyReport(null);
    setEditError(null);
    setEditRefineFocus('');
    setEditSuggesting(false);
    clearEditSuggestedDiffs();
  };

  const closeEditModal = () => {
    setEditTarget(null);
    setEditRefineFocus('');
    setEditSuggesting(false);
    setEditError(null);
    clearEditSuggestedDiffs();
  };

  const handleSuggestEditUpdates = async () => {
    if (!editTarget || editSuggesting || editSaving) return;
    setEditError(null);
    setEditSuggesting(true);
    const prevName = editName;
    const prevDesc = editDesc;
    const prevRole = editRole;
    const prevDomains = editDomains;
    const prevMcps = editMcps;
    const prevPrompt = editPrompt;
    const prevChangeNote = editChangeNote;
    try {
      const res = await hubFetch<SkillDraftResponse>('/api/skills/draft', {
        method: 'POST',
        body: JSON.stringify({
          specs: editRefineFocus.trim(),
          existing: {
            slug: editTarget.slug,
            name: prevName.trim(),
            description: prevDesc.trim(),
            role: prevRole,
            domains: prevDomains,
            requiredMcps: prevMcps,
            promptTemplate: prevPrompt,
          },
        }),
      });
      const nextSuggestedFields = new Set<EditSuggestedField>();
      const nextSuggestedDomains = new Set<DomainName>();
      const nextSuggestedMcps = new Set<string>();
      const d = res.draft;
      if (d) {
        if (typeof d.name === 'string' && d.name.trim()) {
          const nextName = d.name.trim();
          setEditName(nextName);
          if (nextName !== prevName.trim()) nextSuggestedFields.add('name');
        }
        if (typeof d.description === 'string') {
          setEditDesc(d.description);
          if (d.description.trim() !== prevDesc.trim()) nextSuggestedFields.add('description');
        }
        if (typeof d.role === 'string' && d.role.trim()) {
          const nextRole = d.role.trim();
          setEditRole(nextRole);
          if (nextRole !== prevRole) nextSuggestedFields.add('role');
        }
        if (Array.isArray(d.domains)) {
          const validDomains = d.domains.filter((dom): dom is DomainName =>
            ALL_DOMAINS.includes(dom)
          );
          setEditDomains(validDomains);
          const prevDomainSet = new Set(prevDomains);
          const nextDomainSet = new Set(validDomains);
          for (const dom of ALL_DOMAINS) {
            if (prevDomainSet.has(dom) !== nextDomainSet.has(dom)) {
              nextSuggestedDomains.add(dom);
            }
          }
        }
        if (Array.isArray(d.requiredMcps)) {
          const nextMcps = d.requiredMcps.filter((m): m is string => typeof m === 'string');
          setEditMcps(nextMcps);
          const prevMcpSet = new Set(prevMcps);
          const nextMcpSet = new Set(nextMcps);
          const allMcpIds = new Set<string>([
            ...mcpServers.map((m) => m.id),
            ...prevMcps,
            ...nextMcps,
          ]);
          for (const id of allMcpIds) {
            if (prevMcpSet.has(id) !== nextMcpSet.has(id)) {
              nextSuggestedMcps.add(id);
            }
          }
        }
        if (typeof d.promptTemplate === 'string') {
          setEditPrompt(d.promptTemplate);
          if (d.promptTemplate.trim() !== prevPrompt.trim()) nextSuggestedFields.add('promptTemplate');
        }
        if (typeof d.changeNote === 'string' && d.changeNote.trim()) {
          const nextChangeNote = d.changeNote.trim();
          setEditChangeNote(nextChangeNote);
          if (nextChangeNote !== prevChangeNote.trim()) nextSuggestedFields.add('changeNote');
        }
      }
      setEditSuggestedFields(nextSuggestedFields);
      setEditSuggestedDomains(nextSuggestedDomains);
      setEditSuggestedMcps(nextSuggestedMcps);
      setEditVerifyReport(null);
      const via = [res.provider, res.model].filter(Boolean).join('/');
      onNotify(
        via
          ? `Suggested updates via ${via} — review before saving`
          : 'Suggested updates — review before saving'
      );
    } catch (err: unknown) {
      setEditError(`Suggest updates failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEditSuggesting(false);
    }
  };

  const editDiffSummary = useMemo(() => {
    if (!editTarget) return { anyChanged: false, behavioralChanged: false, nextVersion: '1.0.0' };
    const origDomains = parseJsonArray<string>(editTarget.domains_json);
    const origMcps = parseJsonArray<string>(editTarget.required_mcps_json);
    const behavioralChanged =
      editPrompt.trim() !== editTarget.prompt_template.trim() ||
      sortedKey(editDomains) !== sortedKey(origDomains) ||
      sortedKey(editMcps) !== sortedKey(origMcps);
    const metaChanged =
      editName.trim() !== editTarget.name.trim() ||
      editDesc.trim() !== (editTarget.description || '').trim() ||
      editRole !== editTarget.role ||
      editEnabled !== Boolean(editTarget.enabled);
    const anyChanged = behavioralChanged || metaChanged;
    const nextVersion = computeNextVersion(
      editTarget.version || '1.0.0',
      editBump,
      behavioralChanged,
      anyChanged
    );
    return { anyChanged, behavioralChanged, nextVersion };
  }, [editTarget, editName, editDesc, editRole, editDomains, editMcps, editPrompt, editEnabled, editBump]);

  const runEditVerify = async () => {
    if (!editTarget) return;
    setEditError(null);
    try {
      const res = await hubFetch<VerifyReport>('/api/skills/verify', {
        method: 'POST',
        body: JSON.stringify({
          slug: editTarget.slug,
          promptTemplate: editPrompt,
          domains: editDomains,
          requiredMcps: editMcps,
        }),
      });
      setEditVerifyReport(res);
    } catch (err: unknown) {
      setEditError(`Verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveEdit = async () => {
    if (!editTarget) return;
    setEditError(null);
    setEditSaving(true);
    try {
      const res = await hubFetch<{
        skill?: SkillRecord;
        unchanged?: boolean;
        sync?: SkillsSyncStatus;
      }>(`/api/skills/${skillPathName(editTarget.slug)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          description: editDesc.trim(),
          role: editRole,
          domains: editDomains,
          requiredMcps: editMcps,
          promptTemplate: editPrompt,
          enabled: editEnabled,
          bump: editBump,
          changeNote: editChangeNote.trim() || undefined,
        }),
      });
      applySync(res.sync);
      await onReloadSkills();
      if (res.unchanged) {
        onNotify(`No changes to ${editTarget.slug}`);
      } else {
        onNotify(`Updated ${editTarget.slug} to v${res.skill?.version || editDiffSummary.nextVersion}`);
      }
      closeEditModal();
    } catch (err: unknown) {
      setEditError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEditSaving(false);
    }
  };

  // Delete handler
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setViewError(null);
    try {
      const res = await hubFetch<{ deleted?: boolean; slug?: string; sync?: SkillsSyncStatus }>(
        `/api/skills/${skillPathName(deleteTarget.slug)}`,
        { method: 'DELETE' }
      );
      applySync(res.sync);
      await onReloadSkills();
      onNotify(`Deleted ${deleteTarget.slug}`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      setViewError(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  // Version History handlers
  const loadRevision = async (sk: SkillRecord, sha: string) => {
    setSelectedSha(sha);
    setRevisionLoading(true);
    setHistoryError(null);
    try {
      const detail = await hubFetch<SkillRevisionResponse>(
        `/api/skills/${skillPathName(sk.slug)}/history/${encodeURIComponent(sha)}`
      );
      setRevisionDetail(detail);
    } catch (err: unknown) {
      setRevisionDetail(null);
      setHistoryError(`Failed to load revision ${sha.slice(0, 7)}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRevisionLoading(false);
    }
  };

  const openHistoryModal = async (sk: SkillRecord) => {
    setHistoryTarget(sk);
    setHistoryCommits([]);
    setSelectedSha(null);
    setRevisionDetail(null);
    setHistoryViewMode('preview');
    setHistoryError(null);
    setHistoryLoading(true);
    try {
      const res = await hubFetch<{ slug: string; commits: SkillCommitEntry[] }>(
        `/api/skills/${skillPathName(sk.slug)}/history?limit=25`
      );
      const commits = Array.isArray(res.commits) ? res.commits : [];
      setHistoryCommits(commits);
      if (commits.length > 0) {
        void loadRevision(sk, commits[0].sha);
      }
    } catch (err: unknown) {
      setHistoryError(`Failed to load history: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleRestoreRevision = async () => {
    if (!historyTarget || !selectedSha) return;
    setRestoring(true);
    setHistoryError(null);
    try {
      const res = await hubFetch<{ skill?: SkillRecord; sync?: SkillsSyncStatus }>(
        `/api/skills/${skillPathName(historyTarget.slug)}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ sha: selectedSha }),
        }
      );
      applySync(res.sync);
      await onReloadSkills();
      onNotify(
        `Restored ${historyTarget.slug} as v${res.skill?.version || computeRestoreVersion(historyTarget.version)}`
      );
      setHistoryTarget(null);
    } catch (err: unknown) {
      setHistoryError(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestoring(false);
    }
  };

  const isSyncBusy = syncingNow || sync?.state === 'syncing';
  const pillMeta = sync ? getSyncPillStyle(sync.state, sync.aheadCount, t) : null;
  const hasSuggestedDiffs =
    editSuggestedFields.size > 0 || editSuggestedDomains.size > 0 || editSuggestedMcps.size > 0;
  const suggestedOutlineStyle = (highlighted: boolean): React.CSSProperties =>
    highlighted ? { outline: `1.5px dotted ${t.purple}`, outlineOffset: 1 } : {};
  const repoShort = formatRepoShort(sync?.repoUrl);
  const wizRoleOptions = useMemo(() => {
    if (!wizRole || roleKeys.includes(wizRole)) return roleKeys;
    return [wizRole, ...roleKeys];
  }, [roleKeys, wizRole]);

  const editRoleOptions = useMemo(() => {
    if (!editRole || roleKeys.includes(editRole)) return roleKeys;
    return [editRole, ...roleKeys];
  }, [roleKeys, editRole]);

  const parsedRevision = useMemo(
    () => normalizeHistoricalSkill(revisionDetail?.skill ?? null),
    [revisionDetail]
  );

  const isLatestCommitSelected =
    Boolean(selectedSha) && historyCommits.length > 0 && historyCommits[0].sha === selectedSha;

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      {/* Header Bar */}
      <div
        className="h-12 px-5 flex items-center justify-between gap-3 shrink-0"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Sparkles className="w-4 h-4 shrink-0" style={{ color: t.purple }} />
          <span className="text-sm font-semibold shrink-0" style={{ color: t.textPrimary }}>
            Skills
          </span>
          <span
            className="text-[11px] font-mono hidden md:inline truncate"
            style={{ color: t.textMuted }}
          >
            (Invoke via /slug in chat)
          </span>

          {pillMeta && (
            <span
              title={syncTooltip}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-mono text-[10px] font-medium shrink-0 cursor-default"
              style={{
                backgroundColor: `${pillMeta.color}1a`,
                color: pillMeta.color,
                border: `1px solid ${pillMeta.color}44`,
              }}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${pillMeta.pulse ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: pillMeta.color }}
              />
              {pillMeta.label}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={isSyncBusy}
            title="Fetch remote changes and push pending local commits"
            className="px-2.5 py-1 rounded-lg font-mono text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{
              backgroundColor: t.bgMain,
              color: t.textPrimary,
              border: `1px solid ${t.border}`,
            }}
          >
            <RefreshCw className={`w-3 h-3 ${isSyncBusy ? 'animate-spin' : ''}`} style={{ color: t.cyan }} />
            <span className="hidden sm:inline">Sync Now</span>
          </button>

          <div
            className="flex items-center rounded-lg p-0.5 text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            {[
              { id: 'catalog' as const, label: `Catalog (${skills.length})` },
              { id: 'wizard' as const, label: '+ Create Skill' },
              { id: 'stats' as const, label: 'Usage Stats' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className="px-3 py-1 rounded-md font-medium"
                style={{
                  backgroundColor: subTab === tab.id ? t.bgElevated : 'transparent',
                  color: subTab === tab.id ? t.textPrimary : t.textSecondary,
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Sync / Conflict / Offline Notice Banner */}
      {sync && (sync.state === 'offline' || sync.state === 'pending_push' || sync.state === 'conflict' || sync.state === 'error') && (
        <div
          role="status"
          className="mx-5 mt-3 rounded-xl px-3.5 py-2.5 font-mono text-xs flex items-center justify-between gap-3 flex-wrap shrink-0"
          style={
            sync.state === 'conflict' || sync.state === 'error'
              ? { backgroundColor: `${t.red}16`, border: `1px solid ${t.red}55`, color: t.red }
              : { backgroundColor: `${t.yellow}16`, border: `1px solid ${t.yellow}55`, color: t.yellow }
          }
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            {sync.state === 'offline' ? (
              <CloudOff className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5 min-w-0">
              {sync.state === 'conflict' && (
                <>
                  <div className="font-semibold">
                    Sync conflict detected
                    {sync.conflict?.files?.length ? ` in ${sync.conflict.files.join(', ')}` : ''}
                  </div>
                  <div className="text-[11px] opacity-90">
                    {sync.conflict?.backupBranch
                      ? `Local changes saved on backup branch ${sync.conflict.backupBranch}. `
                      : ''}
                    Choose which version to keep.
                  </div>
                </>
              )}
              {sync.state === 'pending_push' && (
                <>
                  <div className="font-semibold">
                    {sync.aheadCount} unpushed local commit{sync.aheadCount === 1 ? '' : 's'} queued
                  </div>
                  {sync.lastError && <div className="text-[11px] opacity-90 break-all">{sync.lastError}</div>}
                </>
              )}
              {sync.state === 'offline' && (
                <>
                  <div className="font-semibold">Skills repository offline — using cached local skills</div>
                  {sync.lastError && <div className="text-[11px] opacity-90 break-all">{sync.lastError}</div>}
                </>
              )}
              {sync.state === 'error' && (
                <>
                  <div className="font-semibold">Skills repository sync error</div>
                  {sync.lastError && <div className="text-[11px] opacity-90 break-all">{sync.lastError}</div>}
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {sync.state === 'conflict' ? (
              <>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => handleResolveConflict('keep_local')}
                  className="px-2.5 py-1 rounded-lg font-semibold text-[11px] disabled:opacity-50"
                  style={{ backgroundColor: `${t.blue}26`, color: t.blue, border: `1px solid ${t.blue}55` }}
                >
                  Keep My Version
                </button>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => handleResolveConflict('accept_remote')}
                  className="px-2.5 py-1 rounded-lg font-semibold text-[11px] disabled:opacity-50"
                  style={{ backgroundColor: `${t.red}24`, color: t.red, border: `1px solid ${t.red}55` }}
                >
                  Accept Remote
                </button>
              </>
            ) : (
              <>
                {onOpenGitSettings && (
                  <button
                    type="button"
                    onClick={() => onOpenGitSettings?.()}
                    className="px-2.5 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center gap-1.5"
                    style={{
                      backgroundColor: t.bgMain,
                      color: t.textPrimary,
                      border: `1px solid ${t.border}`,
                    }}
                  >
                    <Settings className="w-3 h-3" />
                    Configure Repo
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSyncBusy}
                  onClick={handleSyncNow}
                  className="px-2.5 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{
                    backgroundColor: t.bgMain,
                    color: sync.state === 'error' ? t.red : t.yellow,
                    border: `1px solid ${sync.state === 'error' ? `${t.red}55` : `${t.yellow}55`}`,
                  }}
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncBusy ? 'animate-spin' : ''}`} />
                  Retry Sync
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Dismissible Action Error Banner */}
      {viewError && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-xl px-3.5 py-2 font-mono text-xs flex items-center justify-between gap-2 shrink-0"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <span className="break-all">{viewError}</span>
          <button type="button" onClick={() => setViewError(null)} className="underline text-[11px] shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Unified Catalog Tab */}
      {subTab === 'catalog' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-4 max-w-5xl w-full">
          {/* Compact Filter Toolbar + Repo Summary */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[240px]">
              <div
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 font-mono text-xs flex-1 min-w-[180px] max-w-xs focus-within:outline-2 focus-within:outline-[var(--niu-focus-ring)]"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <Search className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter skills..."
                  className="flex-1 bg-transparent outline-none min-w-0"
                  style={{ color: t.textPrimary }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear filter"
                    style={{ color: t.textMuted }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div
                className="flex items-center rounded-lg p-0.5 font-mono text-[11px]"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                {(['ALL', 'WORK', 'PERSONAL', 'EXTRAS'] as DomainFilter[]).map((dom) => {
                  const active = domainFilter === dom;
                  return (
                    <button
                      key={dom}
                      type="button"
                      onClick={() => setDomainFilter(dom)}
                      className="px-2 py-1 rounded-md font-medium"
                      style={{
                        backgroundColor: active ? t.bgElevated : 'transparent',
                        color: active ? t.textPrimary : t.textMuted,
                      }}
                    >
                      {dom}
                    </button>
                  );
                })}
              </div>
            </div>

            {sync && repoShort && (
              <div
                className="flex items-center gap-1.5 font-mono text-[11px]"
                style={{ color: t.textMuted }}
                title={syncTooltip}
              >
                <GitBranch className="w-3 h-3 shrink-0" style={{ color: t.cyan }} />
                <span>
                  {repoShort} @ {sync.branch || 'main'}
                </span>
                <span>·</span>
                <span>synced <LiveText read={() => formatRelativeLabel(sync.lastSyncedAt)} /></span>
              </div>
            )}
          </div>

          {filteredSkills.length === 0 ? (
            <div
              className="rounded-xl p-8 text-center font-mono text-xs space-y-2"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textMuted }}
            >
              <div>
                {skills.length === 0
                  ? 'No skills in repository yet.'
                  : 'No skills match the current filter.'}
              </div>
              {skills.length === 0 && (
                <button
                  type="button"
                  onClick={() => setSubTab('wizard')}
                  className="px-3 py-1.5 rounded-lg font-semibold"
                  style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
                >
                  + Create First Skill
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredSkills.map((sk) => {
                const domains = parseJsonArray<string>(sk.domains_json);
                const mcps = parseJsonArray<string>(sk.required_mcps_json);
                const enabled = Boolean(sk.enabled);
                const isToggling = togglingSlug === sk.slug;

                return (
                  <div
                    key={sk.id}
                    className={`rounded-xl p-4 space-y-2.5 flex flex-col justify-between transition-opacity ${
                      enabled ? '' : 'opacity-65'
                    }`}
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-bold text-xs shrink-0" style={{ color: t.cyan }}>
                            {sk.slug}
                          </span>
                          <span className="text-xs font-semibold truncate" style={{ color: t.textPrimary }}>
                            {sk.name}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: t.bgMain,
                              color: t.textSecondary,
                              border: `1px solid ${t.borderSubtle}`,
                            }}
                          >
                            v{sk.version || '1.0.0'}
                          </span>

                          {sk.verified ? (
                            <span
                              title={sk.review_notes || 'Hub Guard verified'}
                              className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: `${t.green}20`, color: t.green }}
                            >
                              ✓ {sk.review_score || 'OK'}
                            </span>
                          ) : (
                            <span
                              title={sk.review_notes || 'Unverified — blocked in WORK sessions until fixed'}
                              className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
                            >
                              ⚠ Unverified
                            </span>
                          )}

                          <button
                            type="button"
                            role="switch"
                            aria-checked={enabled}
                            aria-label={`${enabled ? 'Disable' : 'Enable'} ${sk.slug}`}
                            disabled={isToggling}
                            onClick={() => handleToggleEnabled(sk)}
                            title={enabled ? 'Enabled (click to disable)' : 'Disabled (click to enable)'}
                            className="relative inline-flex h-4 w-7 items-center rounded-full transition-colors disabled:opacity-50"
                            style={{
                              backgroundColor: enabled ? `${t.green}55` : t.bgMain,
                              border: `1px solid ${enabled ? t.green : t.border}`,
                            }}
                          >
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-full transition-transform"
                              style={{
                                backgroundColor: enabled ? t.green : t.textMuted,
                                transform: enabled ? 'translateX(13px)' : 'translateX(2px)',
                              }}
                            />
                          </button>
                        </div>
                      </div>

                      {sk.description && (
                        <p className="text-[11px] leading-snug" style={{ color: t.textMuted }}>
                          {sk.description}
                        </p>
                      )}

                      <p
                        className="text-[11px] font-mono leading-relaxed line-clamp-3"
                        style={{ color: t.textSecondary }}
                      >
                        {sk.prompt_template}
                      </p>

                      <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                        <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: t.bgMain, color: t.purple }}>
                          role:{sk.role}
                        </span>
                        {domains.map((d) => (
                          <span
                            key={d}
                            className="px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: t.bgMain, color: t.yellow }}
                          >
                            {d}
                          </span>
                        ))}
                        {mcps.map((m) => (
                          <span
                            key={m}
                            className="px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: t.bgMain, color: t.cyan }}
                          >
                            {m}
                          </span>
                        ))}
                        <span style={{ color: t.textMuted }}>· {sk.runs_count} runs</span>
                      </div>
                    </div>

                    <div
                      className="pt-2.5 flex items-center justify-between gap-2"
                      style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                    >
                      <button
                        type="button"
                        disabled={!enabled}
                        onClick={() => onRunSkillInChat(sk)}
                        className="px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold disabled:opacity-40"
                        style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                      >
                        Run in Chat
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(sk)}
                          title={`Edit ${sk.slug}`}
                          className="px-2 py-1 rounded-md font-mono text-[11px] inline-flex items-center gap-1"
                          style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openHistoryModal(sk)}
                          title={`Version history for ${sk.slug}`}
                          className="px-2 py-1 rounded-md font-mono text-[11px] inline-flex items-center gap-1"
                          style={{ backgroundColor: t.bgMain, color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
                        >
                          <History className="w-3 h-3" />
                          <span>History</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(sk)}
                          title={`Delete ${sk.slug}`}
                          aria-label={`Delete ${sk.slug}`}
                          className="p-1.5 rounded-md font-mono text-[11px] inline-flex items-center"
                          style={{ backgroundColor: `${t.red}14`, color: t.red, border: `1px solid ${t.red}33` }}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Create Skill Wizard Tab */}
      {subTab === 'wizard' && (
        <div className="flex-1 overflow-y-auto p-6 max-w-3xl w-full space-y-5">
          <div className="flex items-center gap-2 font-mono text-xs flex-wrap">
            {[
              { n: 1, label: '1. Specs' },
              { n: 2, label: '2. Identity' },
              { n: 3, label: '3. Prompt & MCPs' },
              { n: 4, label: '4. Verify & Review' },
              { n: 5, label: '5. Save & Push' },
            ].map((s) => (
              <button
                key={s.n}
                type="button"
                disabled={wizDrafting}
                onClick={() => setWizStep(s.n)}
                className="px-3 py-1 rounded-lg font-medium disabled:opacity-50"
                style={{
                  backgroundColor: wizStep === s.n ? `${t.purple}28` : t.bgChrome,
                  color: wizStep === s.n ? t.purple : t.textSecondary,
                  border: `1px solid ${wizStep === s.n ? t.purple : t.border}`,
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div
            className="rounded-xl p-5 space-y-4 font-mono text-xs"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            {wizStep === 1 && (
              <div className="space-y-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-semibold text-sm" style={{ color: t.textPrimary }}>
                    <Sparkles className="w-4 h-4 shrink-0" style={{ color: t.purple }} />
                    <span>Start from Prompt / Specs</span>
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: t.textSecondary }}>
                    Describe what you want this skill to do or paste rough specs. The research agent will draft the
                    slug, metadata, prompt template, domain scope, and required MCPs for you to review and edit.
                  </p>
                </div>

                {wizDraftError && (
                  <div
                    role="alert"
                    className="rounded-lg px-3 py-2 text-[11px] flex items-center justify-between gap-2"
                    style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
                  >
                    <span className="break-all">{wizDraftError}</span>
                    <button
                      type="button"
                      onClick={() => setWizDraftError(null)}
                      className="underline shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Skill Prompt / Rough Specs</label>
                  <textarea
                    rows={7}
                    value={wizSpecs}
                    disabled={wizDrafting}
                    onChange={(e) => {
                      setWizSpecs(e.target.value);
                      if (wizDraftError) setWizDraftError(null);
                    }}
                    placeholder={
                      'Example: Create a /pr-triage skill for the reviewer role that inspects open pull requests on {{repo}}, summarizes risk areas and missing tests, checks CI status, and writes a prioritized review queue. Allowed in WORK and PERSONAL.'
                    }
                    className="w-full rounded-lg p-3 resize-y leading-relaxed disabled:opacity-60"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  />
                </div>

                <div
                  className="pt-2 flex items-center justify-between gap-3 flex-wrap"
                  style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                >
                  <button
                    type="button"
                    disabled={wizDrafting || !wizSpecs.trim()}
                    onClick={handleDraftFromSpecs}
                    className="px-4 py-2 rounded-lg font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                    style={{ backgroundColor: t.purple, color: getAccentTextColor(t) }}
                  >
                    {wizDrafting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Drafting…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Draft with Research Agent</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={wizDrafting}
                    onClick={() => setWizStep(2)}
                    className="px-3 py-1.5 rounded-lg font-medium disabled:opacity-40"
                    style={{
                      backgroundColor: t.bgMain,
                      color: t.textSecondary,
                      border: `1px solid ${t.border}`,
                    }}
                  >
                    Skip — Fill Manually →
                  </button>
                </div>
              </div>
            )}

            {wizStep === 2 && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label style={{ color: t.textMuted }}>Trigger Slug</label>
                    <input
                      value={wizSlug}
                      onChange={(e) => setWizSlug(e.target.value)}
                      className="w-full rounded px-2.5 py-1.5"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.cyan }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label style={{ color: t.textMuted }}>Display Name</label>
                    <input
                      value={wizName}
                      onChange={(e) => setWizName(e.target.value)}
                      className="w-full rounded px-2.5 py-1.5"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label style={{ color: t.textMuted }}>Short Description (optional)</label>
                  <input
                    value={wizDesc}
                    onChange={(e) => setWizDesc(e.target.value)}
                    placeholder="One-line summary stored in SKILL.md frontmatter"
                    className="w-full rounded px-2.5 py-1.5"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  />
                </div>
                <div className="space-y-1">
                  <label style={{ color: t.textMuted }}>Default Routed Agent Role</label>
                  <select
                    value={wizRole}
                    onChange={(e) => setWizRole(e.target.value)}
                    className="w-full rounded px-2.5 py-1.5"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  >
                    {wizRoleOptions.map((rk) => (
                      <option key={rk} value={rk}>
                        {rk}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Allowed Domains</label>
                  <div className="flex items-center gap-2">
                    {ALL_DOMAINS.map((dom) => {
                      const active = wizDomains.includes(dom);
                      return (
                        <button
                          key={dom}
                          type="button"
                          onClick={() =>
                            setWizDomains((prev) =>
                              prev.includes(dom) ? prev.filter((x) => x !== dom) : [...prev, dom]
                            )
                          }
                          className="px-2.5 py-1 rounded"
                          style={{
                            backgroundColor: active ? `${t.blue}24` : t.bgMain,
                            color: active ? t.blue : t.textMuted,
                            border: `1px solid ${active ? t.blue : t.border}`,
                          }}
                        >
                          {dom}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {wizStep === 3 && (
              <>
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Prompt Template</label>
                  <textarea
                    rows={6}
                    value={wizPrompt}
                    onChange={(e) => setWizPrompt(e.target.value)}
                    className="w-full rounded p-2.5 resize-y"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  />
                </div>
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Required MCP Servers</label>
                  <div className="flex items-center gap-2 flex-wrap">
                    {mcpServers.map((m) => {
                      const active = wizMcps.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setWizMcps((prev) =>
                              prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                            )
                          }
                          className="px-2 py-1 rounded text-[11px]"
                          style={{
                            backgroundColor: active ? `${t.cyan}24` : t.bgMain,
                            color: active ? t.cyan : t.textMuted,
                            border: `1px solid ${active ? t.cyan : t.border}`,
                          }}
                        >
                          {m.name} {!m.workAllowed ? '(no-WORK)' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {wizStep === 4 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: t.textPrimary }}>Run Hub Guard verification via /api/skills/verify:</span>
                  <button
                    type="button"
                    onClick={runVerify}
                    className="px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5"
                    style={{ backgroundColor: t.purple, color: getAccentTextColor(t) }}
                  >
                    <Shield className="w-3.5 h-3.5" /> Verify Skill
                  </button>
                </div>
                {verifyReport && (
                  <div
                    className="rounded-lg p-3.5 space-y-2"
                    style={{
                      backgroundColor: t.bgMain,
                      border: `1px solid ${verifyReport.passed ? t.green : t.red}`,
                    }}
                  >
                    <div className="flex justify-between font-semibold">
                      <span style={{ color: verifyReport.passed ? t.green : t.red }}>
                        {verifyReport.passed ? '✓ Passed' : '✕ Issues Found'}
                      </span>
                      <span style={{ color: t.cyan }}>Score: {verifyReport.score}</span>
                    </div>
                    {verifyReport.checks.map(normalizeCheck).map((c, idx) => (
                      <div key={idx} className="text-[11px] space-y-0.5">
                        <div>
                          <span style={{ color: c.ok ? t.green : t.red }}>{c.ok ? '✓' : '✕'}</span>{' '}
                          <span className="font-mono font-medium" style={{ color: t.textPrimary }}>{c.label}</span>
                          {c.message && !c.ok && (
                            <span style={{ color: t.textSecondary }}> — {c.message}</span>
                          )}
                        </div>
                        {!c.ok && c.fix && (
                          <div className="pl-4 text-[10.5px]" style={{ color: t.yellow }}>
                            Fix: {c.fix}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {wizStep === 5 && (
              <div className="space-y-3">
                <div className="text-sm font-semibold" style={{ color: t.green }}>
                  Ready to commit {wizSlug} (v1.0.0)
                </div>
                <p className="text-[11px]" style={{ color: t.textSecondary }}>
                  Writes <span style={{ color: t.cyan }}>skills/{wizSlug.replace(/^\/+/, '')}/SKILL.md</span>, commits
                  to the skills repository, and pushes to remote.
                </p>
                <button
                  type="button"
                  disabled={wizSubmitting}
                  onClick={handlePublishWizard}
                  className="px-4 py-2 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: t.green, color: '#1e2227' }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {wizSubmitting ? 'Saving & Pushing…' : 'Save & Push to Repo'}
                </button>
              </div>
            )}

            {wizStep > 1 && (
              <div className="pt-2 flex items-center justify-between" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                <button
                  type="button"
                  onClick={() => setWizStep((s) => Math.max(1, s - 1))}
                  className="px-3 py-1 rounded"
                  style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
                >
                  ← Back
                </button>
                {wizStep < 5 && (
                  <button
                    type="button"
                    onClick={() => setWizStep((s) => Math.min(5, s + 1))}
                    className="px-3 py-1 rounded font-semibold"
                    style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                  >
                    Next →
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Usage Stats Tab */}
      {subTab === 'stats' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-4xl w-full font-mono text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Total Skill Runs</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.blue }}>
                {totalRuns}
              </div>
            </div>
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Total Skills</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.green }}>
                {skills.length}
              </div>
            </div>
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Verified</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.purple }}>
                {skills.filter((s) => s.verified).length}/{skills.length}
              </div>
            </div>
          </div>

          {/* Daily Metrics Sync Card */}
          <div
            className="rounded-xl p-4 flex items-center justify-between gap-4 flex-wrap"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 font-semibold" style={{ color: t.textPrimary }}>
                <Clock className="w-3.5 h-3.5" style={{ color: t.cyan }} />
                <span>Daily Metrics Sync</span>
              </div>
              <div className="flex items-center gap-3 flex-wrap text-[11px]" style={{ color: t.textSecondary }}>
                <span>
                  EOD schedule:{' '}
                  <strong style={{ color: t.textPrimary }}>
                    {metricsInfo.enabled ? `${metricsInfo.eodLocalTime} local` : 'Disabled'}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Pending local runs:{' '}
                  <strong style={{ color: metricsInfo.pendingRuns > 0 ? t.yellow : t.textPrimary }}>
                    +{metricsInfo.pendingRuns}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Last metrics push:{' '}
                  <strong style={{ color: t.textPrimary }}><LiveText read={() => formatRelativeLabel(metricsInfo.lastFlushAt)} /></strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={flushingMetrics || isSyncBusy}
              onClick={handleFlushMetrics}
              className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{
                backgroundColor: `${t.cyan}20`,
                color: t.cyan,
                border: `1px solid ${t.cyan}55`,
              }}
            >
              <Upload className="w-3.5 h-3.5" />
              {flushingMetrics ? 'Flushing…' : 'Flush Metrics Now'}
            </button>
          </div>

          {/* Per-Skill Usage Breakdown */}
          <div className="rounded-xl p-4 space-y-3" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
            {sortedByRuns.length === 0 ? (
              <div className="text-center py-4" style={{ color: t.textMuted }}>
                No skill usage recorded yet.
              </div>
            ) : (
              sortedByRuns.map((sk) => {
                const pct = Math.round((sk.runs_count / maxRuns) * 100);
                return (
                  <div key={sk.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold" style={{ color: t.cyan }}>
                          {sk.slug}
                        </span>
                        <span
                          className="text-[10px] px-1.5 py-0.2 rounded"
                          style={{ backgroundColor: t.bgMain, color: t.textMuted }}
                        >
                          v{sk.version || '1.0.0'}
                        </span>
                      </div>
                      <span style={{ color: t.textPrimary }}>{sk.runs_count} runs</span>
                    </div>
                    <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: t.bgMain }}>
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${Math.max(4, pct)}%`, backgroundColor: t.purple }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Edit Skill Modal */}
      {editTarget && (
        <Modal
          onClose={() => !editSaving && !editSuggesting && closeEditModal()}
          ariaLabel={`Edit ${editTarget.slug}`}
        >
          <div
            className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl shadow-2xl overflow-hidden font-mono text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            <div
              className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Pencil className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />
                <span className="font-semibold text-sm truncate" style={{ color: t.textPrimary }}>
                  Edit Skill
                </span>
                <span
                  className="px-2 py-0.5 rounded text-[11px] font-bold"
                  style={{ backgroundColor: t.bgMain, color: t.cyan }}
                >
                  {editTarget.slug}
                </span>
              </div>
              <button
                type="button"
                disabled={editSaving || editSuggesting}
                onClick={closeEditModal}
                aria-label="Close edit modal"
                className="p-1 rounded hover:opacity-80 disabled:opacity-40"
                style={{ color: t.textMuted }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {editError && (
                <div
                  role="alert"
                  className="rounded-lg px-3 py-2 text-[11px]"
                  style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
                >
                  {editError}
                </div>
              )}

              {/* Research Agent Refinement Row */}
              <div
                className="rounded-xl p-3 space-y-2"
                style={{
                  backgroundColor: `${t.purple}10`,
                  border: `1px solid ${t.purple}38`,
                }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 font-semibold text-[11px]" style={{ color: t.purple }}>
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>Research Agent</span>
                  </div>
                  <span className="text-[10px]" style={{ color: t.textMuted }}>
                    Suggests edits in-place — review before saving
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                  <input
                    type="text"
                    value={editRefineFocus}
                    disabled={editSuggesting || editSaving}
                    onChange={(e) => setEditRefineFocus(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !editSuggesting && !editSaving) {
                        e.preventDefault();
                        void handleSuggestEditUpdates();
                      }
                    }}
                    placeholder="Optional focus (e.g. make it WORK-safe, tighten steps)…"
                    className="flex-1 min-w-[180px] rounded-lg px-2.5 py-1.5 text-[11px] disabled:opacity-60"
                    style={{
                      backgroundColor: t.bgMain,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                    }}
                  />
                  <button
                    type="button"
                    disabled={editSuggesting || editSaving}
                    onClick={handleSuggestEditUpdates}
                    className="px-3 py-1.5 rounded-lg font-semibold text-[11px] inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                    style={{ backgroundColor: t.purple, color: getAccentTextColor(t) }}
                  >
                    {editSuggesting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Suggesting…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Suggest Updates</span>
                      </>
                    )}
                  </button>
                </div>
                {hasSuggestedDiffs && (
                  <div
                    className="flex items-center gap-1.5 text-[10px] pt-0.5"
                    style={{ color: t.textMuted }}
                  >
                    <span
                      className="inline-block w-3 h-2 rounded-[2px] shrink-0"
                      style={{ outline: `1.5px dotted ${t.purple}`, outlineOffset: 1 }}
                    />
                    <span>Dotted outline indicates fields changed by Research Agent</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label style={{ color: t.textMuted }}>Display Name</label>
                  <input
                    value={editName}
                    onChange={(e) => {
                      setEditName(e.target.value);
                      clearSuggestedField('name');
                    }}
                    className="w-full rounded px-2.5 py-1.5"
                    style={{
                      backgroundColor: t.bgChrome,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                      ...suggestedOutlineStyle(editSuggestedFields.has('name')),
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label style={{ color: t.textMuted }}>Default Routed Role</label>
                  <select
                    value={editRole}
                    onChange={(e) => {
                      setEditRole(e.target.value);
                      clearSuggestedField('role');
                    }}
                    className="w-full rounded px-2.5 py-1.5"
                    style={{
                      backgroundColor: t.bgChrome,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                      ...suggestedOutlineStyle(editSuggestedFields.has('role')),
                    }}
                  >
                    {editRoleOptions.map((rk) => (
                      <option key={rk} value={rk}>
                        {rk}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label style={{ color: t.textMuted }}>Description</label>
                <input
                  value={editDesc}
                  onChange={(e) => {
                    setEditDesc(e.target.value);
                    clearSuggestedField('description');
                  }}
                  placeholder="Optional one-line summary"
                  className="w-full rounded px-2.5 py-1.5"
                  style={{
                    backgroundColor: t.bgChrome,
                    border: `1px solid ${t.border}`,
                    color: t.textPrimary,
                    ...suggestedOutlineStyle(editSuggestedFields.has('description')),
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Allowed Domains</label>
                  <div className="flex items-center gap-2">
                    {ALL_DOMAINS.map((dom) => {
                      const active = editDomains.includes(dom);
                      return (
                        <button
                          key={dom}
                          type="button"
                          onClick={() => {
                            setEditDomains((prev) =>
                              prev.includes(dom) ? prev.filter((x) => x !== dom) : [...prev, dom]
                            );
                            clearSuggestedDomain(dom);
                          }}
                          className="px-2.5 py-1 rounded"
                          style={{
                            backgroundColor: active ? `${t.blue}24` : t.bgChrome,
                            color: active ? t.blue : t.textMuted,
                            border: `1px solid ${active ? t.blue : t.border}`,
                            ...suggestedOutlineStyle(editSuggestedDomains.has(dom)),
                          }}
                        >
                          {dom}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Status</label>
                  <div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editEnabled}
                      onClick={() => setEditEnabled((v) => !v)}
                      className="px-2.5 py-1 rounded inline-flex items-center gap-2"
                      style={{
                        backgroundColor: editEnabled ? `${t.green}20` : t.bgChrome,
                        color: editEnabled ? t.green : t.textMuted,
                        border: `1px solid ${editEnabled ? t.green : t.border}`,
                      }}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: editEnabled ? t.green : t.textMuted }}
                      />
                      {editEnabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label style={{ color: t.textMuted }}>Required MCP Servers</label>
                <div className="flex items-center gap-2 flex-wrap">
                  {mcpServers.map((m) => {
                    const active = editMcps.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setEditMcps((prev) =>
                            prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                          );
                          clearSuggestedMcp(m.id);
                        }}
                        className="px-2 py-1 rounded text-[11px]"
                        style={{
                          backgroundColor: active ? `${t.cyan}24` : t.bgChrome,
                          color: active ? t.cyan : t.textMuted,
                          border: `1px solid ${active ? t.cyan : t.border}`,
                          ...suggestedOutlineStyle(editSuggestedMcps.has(m.id)),
                        }}
                      >
                        {m.name} {!m.workAllowed ? '(no-WORK)' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label style={{ color: t.textMuted }}>Prompt Template</label>
                <textarea
                  rows={6}
                  value={editPrompt}
                  onChange={(e) => {
                    setEditPrompt(e.target.value);
                    clearSuggestedField('promptTemplate');
                  }}
                  className="w-full rounded p-2.5 resize-y"
                  style={{
                    backgroundColor: t.bgChrome,
                    border: `1px solid ${t.border}`,
                    color: t.textPrimary,
                    ...suggestedOutlineStyle(editSuggestedFields.has('promptTemplate')),
                  }}
                />
              </div>

              {/* SemVer Bump Selector + Commit Note */}
              <div
                className="rounded-xl p-3.5 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span style={{ color: t.textMuted }}>Version:</span>
                    <span style={{ color: t.textSecondary }}>v{editTarget.version || '1.0.0'}</span>
                    <span style={{ color: t.textMuted }}>→</span>
                    <span
                      className="font-semibold"
                      style={{ color: editDiffSummary.anyChanged ? t.green : t.textMuted }}
                    >
                      {editDiffSummary.anyChanged ? `v${editDiffSummary.nextVersion}` : 'Unchanged'}
                    </span>
                  </div>

                  <div
                    className="flex items-center rounded-lg p-0.5 text-[11px]"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
                  >
                    {(
                      [
                        { id: 'auto', label: 'Auto' },
                        { id: 'patch', label: 'Patch' },
                        { id: 'minor', label: 'Minor' },
                        { id: 'major', label: 'Major' },
                      ] as Array<{ id: BumpMode; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEditBump(opt.id)}
                        className="px-2 py-0.5 rounded-md font-medium"
                        style={{
                          backgroundColor: editBump === opt.id ? t.bgElevated : 'transparent',
                          color: editBump === opt.id ? t.textPrimary : t.textMuted,
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  value={editChangeNote}
                  onChange={(e) => {
                    setEditChangeNote(e.target.value);
                    clearSuggestedField('changeNote');
                  }}
                  placeholder="Optional commit note (e.g. tighten review rubric)"
                  className="w-full rounded px-2.5 py-1.5 text-[11px]"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.border}`,
                    color: t.textPrimary,
                    ...suggestedOutlineStyle(editSuggestedFields.has('changeNote')),
                  }}
                />
              </div>

              {editVerifyReport && (
                <div
                  className="rounded-lg p-3 space-y-1.5"
                  style={{
                    backgroundColor: t.bgChrome,
                    border: `1px solid ${editVerifyReport.passed ? t.green : t.red}`,
                  }}
                >
                  <div className="flex justify-between font-semibold">
                    <span style={{ color: editVerifyReport.passed ? t.green : t.red }}>
                      {editVerifyReport.passed ? '✓ Guard Passed' : '✕ Guard Issues Found'}
                    </span>
                    <span style={{ color: t.cyan }}>Score: {editVerifyReport.score}</span>
                  </div>
                  {editVerifyReport.checks.map(normalizeCheck).map((c, idx) => (
                    <div key={idx} className="text-[11px] space-y-0.5">
                      <div>
                        <span style={{ color: c.ok ? t.green : t.red }}>{c.ok ? '✓' : '✕'}</span>{' '}
                        <span className="font-mono font-medium" style={{ color: t.textPrimary }}>{c.label}</span>
                        {c.message && !c.ok && (
                          <span style={{ color: t.textSecondary }}> — {c.message}</span>
                        )}
                      </div>
                      {!c.ok && c.fix && (
                        <div className="pl-4 text-[10.5px]" style={{ color: t.yellow }}>
                          Fix: {c.fix}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div
              className="px-5 py-3 flex items-center justify-between gap-2 shrink-0"
              style={{ backgroundColor: t.bgChrome, borderTop: `1px solid ${t.border}` }}
            >
              <button
                type="button"
                disabled={editSaving || editSuggesting}
                onClick={runEditVerify}
                className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{
                  backgroundColor: `${t.purple}22`,
                  color: t.purple,
                  border: `1px solid ${t.purple}55`,
                }}
              >
                <Shield className="w-3.5 h-3.5" />
                Verify
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={editSaving || editSuggesting}
                  onClick={closeEditModal}
                  className="px-3 py-1.5 rounded-lg font-medium disabled:opacity-50"
                  style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={editSaving || editSuggesting || !editName.trim() || !editPrompt.trim()}
                  onClick={handleSaveEdit}
                  className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {editSaving ? 'Saving…' : 'Save & Push'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteTarget && (
        <ConfirmDialog
          title={`Delete ${deleteTarget.slug}?`}
          onClose={() => !deleting && setDeleteTarget(null)}
          actions={[
            { label: 'Cancel', onClick: () => !deleting && setDeleteTarget(null) },
            {
              label: deleting ? 'Deleting…' : 'Delete & Push',
              onClick: () => {
                if (!deleting) void handleConfirmDelete();
              },
              color: t.red,
            },
          ]}
          t={t}
        >
          <p className="text-[11px] leading-relaxed" style={{ color: t.textSecondary }}>
            This removes <span style={{ color: t.cyan }}>{deleteTarget.slug}</span> (v{deleteTarget.version || '1.0.0'})
            from the skills repository in a new git commit and pushes to remote. The previous version remains recoverable
            from git history.
          </p>
        </ConfirmDialog>
      )}

      {/* Version History Modal */}
      {historyTarget && (
        <Modal onClose={() => !restoring && setHistoryTarget(null)} ariaLabel={`${historyTarget.slug} version history`}>
          <div
            className="w-full max-w-4xl h-[78vh] flex flex-col rounded-2xl shadow-2xl overflow-hidden font-mono text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            <div
              className="px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <History className="w-4 h-4 shrink-0" style={{ color: t.purple }} />
                <span className="font-semibold text-sm" style={{ color: t.textPrimary }}>
                  Version History
                </span>
                <span
                  className="px-2 py-0.5 rounded text-[11px] font-bold"
                  style={{ backgroundColor: t.bgMain, color: t.cyan }}
                >
                  {historyTarget.slug}
                </span>
                <span className="text-[11px]" style={{ color: t.textMuted }}>
                  current v{historyTarget.version || '1.0.0'}
                </span>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => setHistoryTarget(null)}
                aria-label="Close history modal"
                className="p-1 rounded hover:opacity-80"
                style={{ color: t.textMuted }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {historyError && (
              <div
                role="alert"
                className="mx-4 mt-3 rounded-lg px-3 py-2 text-[11px] shrink-0"
                style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
              >
                {historyError}
              </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
              {/* Left Column: Commit Timeline */}
              <div
                className="w-full sm:w-72 shrink-0 overflow-y-auto p-3 space-y-1.5"
                style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.border}` }}
              >
                {historyLoading ? (
                  <div className="p-4 text-center" style={{ color: t.textMuted }}>
                    Loading commits…
                  </div>
                ) : historyCommits.length === 0 ? (
                  <div className="p-4 text-center" style={{ color: t.textMuted }}>
                    No git history found for this skill.
                  </div>
                ) : (
                  historyCommits.map((c, idx) => {
                    const active = selectedSha === c.sha;
                    return (
                      <button
                        key={c.sha}
                        type="button"
                        onClick={() => void loadRevision(historyTarget, c.sha)}
                        className="w-full text-left rounded-lg p-2.5 space-y-1 transition-colors"
                        style={{
                          backgroundColor: active ? t.bgElevated : t.bgMain,
                          border: `1px solid ${active ? t.cyan : t.borderSubtle}`,
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {c.version && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
                              >
                                v{c.version}
                              </span>
                            )}
                            <span className="text-[10px]" style={{ color: t.cyan }}>
                              {c.shortSha}
                            </span>
                            {idx === 0 && (
                              <span className="text-[9px] uppercase" style={{ color: t.green }}>
                                HEAD
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                            <LiveText read={() => formatRelativeLabel(c.date)} />
                          </span>
                        </div>
                        <div className="text-[11px] leading-snug line-clamp-2" style={{ color: t.textPrimary }}>
                          {c.subject}
                        </div>
                        <div className="text-[10px]" style={{ color: t.textMuted }}>
                          {c.author}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Right Column: Revision Preview / Unified Diff */}
              <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                <div
                  className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0 flex-wrap"
                  style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
                >
                  <div
                    className="flex items-center rounded-lg p-0.5 text-[11px]"
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                  >
                    <button
                      type="button"
                      onClick={() => setHistoryViewMode('preview')}
                      className="px-2.5 py-1 rounded-md font-medium"
                      style={{
                        backgroundColor: historyViewMode === 'preview' ? t.bgElevated : 'transparent',
                        color: historyViewMode === 'preview' ? t.textPrimary : t.textMuted,
                      }}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryViewMode('diff')}
                      className="px-2.5 py-1 rounded-md font-medium"
                      style={{
                        backgroundColor: historyViewMode === 'diff' ? t.bgElevated : 'transparent',
                        color: historyViewMode === 'diff' ? t.textPrimary : t.textMuted,
                      }}
                    >
                      Unified Diff
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={!selectedSha || isLatestCommitSelected || restoring || revisionLoading}
                    onClick={handleRestoreRevision}
                    className="px-3 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center gap-1.5 disabled:opacity-40"
                    style={{
                      backgroundColor: `${t.green}22`,
                      color: t.green,
                      border: `1px solid ${t.green}55`,
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    {restoring
                      ? 'Restoring…'
                      : `Restore as v${computeRestoreVersion(historyTarget.version || '1.0.0')}`}
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4">
                  {revisionLoading ? (
                    <div className="p-6 text-center" style={{ color: t.textMuted }}>
                      Loading revision…
                    </div>
                  ) : !revisionDetail ? (
                    <div className="p-6 text-center" style={{ color: t.textMuted }}>
                      Select a commit to inspect its snapshot and diff.
                    </div>
                  ) : historyViewMode === 'preview' ? (
                    parsedRevision ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                            {parsedRevision.name}
                          </div>
                          <span
                            className="px-2 py-0.5 rounded text-[11px]"
                            style={{ backgroundColor: t.bgChrome, color: t.cyan, border: `1px solid ${t.border}` }}
                          >
                            v{parsedRevision.version} · {revisionDetail.sha.slice(0, 7)}
                          </span>
                        </div>

                        {parsedRevision.description && (
                          <p className="text-[11px]" style={{ color: t.textSecondary }}>
                            {parsedRevision.description}
                          </p>
                        )}

                        <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                          {parsedRevision.role && (
                            <span
                              className="px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: t.bgChrome, color: t.purple }}
                            >
                              role:{parsedRevision.role}
                            </span>
                          )}
                          {parsedRevision.domains.map((d) => (
                            <span
                              key={d}
                              className="px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: t.bgChrome, color: t.yellow }}
                            >
                              {d}
                            </span>
                          ))}
                          {parsedRevision.requiredMcps.map((m) => (
                            <span
                              key={m}
                              className="px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: t.bgChrome, color: t.cyan }}
                            >
                              {m}
                            </span>
                          ))}
                          <span
                            className="px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: t.bgChrome,
                              color: parsedRevision.enabled ? t.green : t.textMuted,
                            }}
                          >
                            {parsedRevision.enabled ? 'enabled' : 'disabled'}
                          </span>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider" style={{ color: t.textMuted }}>
                            Prompt Template
                          </div>
                          <pre
                            className="rounded-xl p-3.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words"
                            style={{
                              backgroundColor: t.bgChrome,
                              border: `1px solid ${t.border}`,
                              color: t.textPrimary,
                            }}
                          >
                            {parsedRevision.prompt}
                          </pre>
                        </div>
                      </div>
                    ) : (
                      <div className="p-6 text-center" style={{ color: t.textMuted }}>
                        No structured snapshot available for this commit.
                      </div>
                    )
                  ) : revisionDetail.diff?.trim() ? (
                    <pre
                      className="rounded-xl p-3 text-[11px] leading-relaxed overflow-x-auto"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                    >
                      {revisionDetail.diff.split('\n').map((line, idx) => {
                        let color = t.textSecondary;
                        let bg = 'transparent';
                        if (line.startsWith('+') && !line.startsWith('+++')) {
                          color = t.green;
                          bg = t.diffAddBg;
                        } else if (line.startsWith('-') && !line.startsWith('---')) {
                          color = t.red;
                          bg = t.diffDelBg;
                        } else if (line.startsWith('@@')) {
                          color = t.cyan;
                        } else if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')) {
                          color = t.textMuted;
                        }
                        return (
                          <div key={idx} className="px-1.5" style={{ color, backgroundColor: bg }}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </pre>
                  ) : (
                    <div className="p-6 text-center" style={{ color: t.textMuted }}>
                      No differences compared to current HEAD.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
