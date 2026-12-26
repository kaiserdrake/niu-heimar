import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  Clock,
  Copy,
  Download,
  Eye,
  Loader2,
  Play,
  Plus,
  Save,
  Search,
  Settings2,
  Trash2,
  Upload,
  Workflow,
} from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import { DryRunModal } from '../components/automation/DryRunModal';
import {
  ALL_STEP_TYPES,
  createDefaultStep,
  formatNextRunRelative,
  getLimiterBadgeLabel,
  getRunStatusStyle,
  normalizeAutomation,
  STEP_TYPE_META,
  summarizeTrigger,
  type NormalizedAutomation,
} from '../components/automation/helpers';
import { LimiterCard } from '../components/automation/LimiterCard';
import { RunHistoryPanel } from '../components/automation/RunHistoryPanel';
import { StepCard } from '../components/automation/StepCard';
import { TemplatePickerModal } from '../components/automation/TemplatePickerModal';
import { TriggerEditor } from '../components/automation/TriggerEditor';
import { formatRelativeShort } from '../lib/format';
import { LiveText } from '../lib/liveText';
import { useConfirm } from '../lib/useConfirm';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import type {
  Automation,
  AutomationConcurrencyPolicy,
  AutomationConfig,
  AutomationLimiter,
  AutomationNotifyPolicy,
  AutomationOnLockPolicy,
  AutomationRun,
  AutomationStep,
  AutomationStepType,
  AutomationTrigger,
  DomainName,
  ProjectConfig,
  ProviderEntry,
  ResearchTopicSummary,
  SessionRecord,
  SkillRecord,
  StarterTemplate,
} from '../types';

export interface AutomationViewProps {
  selectedAutomationId?: string | null;
  onSelectAutomationId?: (id: string | null) => void;
  projects: ProjectConfig[];
  sessions: SessionRecord[];
  skills: SkillRecord[];
  researchTopics: ResearchTopicSummary[];
  roleKeys: string[];
  providers: ProviderEntry[];
  refreshSeq?: number;
  liveStepUpdates?: Record<string, Record<string, { status: string; tokensIn?: number; tokensOut?: number; durationMs?: number; error?: string }>>;
  onAutomationsChanged?: () => void;
  onOpenNoteInVault?: (noteId: string) => void;
  onOpenResearchTopic?: (topicId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onNotify?: (msg: string, kind?: 'info' | 'error') => void;
  t: ThemeTokens;
}

type DetailTab = 'builder' | 'runs' | 'settings';

interface AutomationDraft {
  name: string;
  description: string;
  domain?: DomainName;
  projectId: string | null;
  enabled: boolean;
  trigger: AutomationTrigger;
  limiter: AutomationLimiter;
  steps: AutomationStep[];
  concurrencyPolicy: AutomationConcurrencyPolicy;
  onLockPolicy: AutomationOnLockPolicy;
  notifyPolicy: AutomationNotifyPolicy;
}

function toDraft(a: NormalizedAutomation): AutomationDraft {
  return {
    name: a.name,
    description: a.description,
    domain: a.domain,
    projectId: a.projectId,
    enabled: a.enabled,
    trigger: a.trigger,
    limiter: a.limiter,
    steps: a.steps,
    concurrencyPolicy: a.concurrencyPolicy,
    onLockPolicy: a.onLockPolicy,
    notifyPolicy: a.notifyPolicy,
  };
}

function templateNeedsProjectId(tpl: StarterTemplate): boolean {
  if (tpl.projectId) return false;
  const triggerNeedsProject =
    tpl.trigger.kind === 'event' &&
    Boolean(
      tpl.trigger.filter &&
        Object.prototype.hasOwnProperty.call(tpl.trigger.filter, 'projectId') &&
        !tpl.trigger.filter.projectId
    );
  const stepNeedsProject = tpl.steps.some(
    (step) =>
      (step.type === 'session.resume' &&
        (step.targetMode === 'latest_for_project' || step.targetMode === 'create_new') &&
        !step.projectId) ||
      (step.type === 'session.stop' && step.targetMode === 'all_in_project' && !step.projectId)
  );
  return triggerNeedsProject || stepNeedsProject;
}

export function AutomationView({
  selectedAutomationId,
  onSelectAutomationId,
  projects,
  sessions,
  skills,
  researchTopics,
  roleKeys,
  providers,
  refreshSeq = 0,
  liveStepUpdates,
  onAutomationsChanged,
  onOpenNoteInVault,
  onOpenResearchTopic,
  onOpenSession,
  onNotify,
  t,
}: AutomationViewProps) {
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm(t);
  const [config, setConfig] = useState<AutomationConfig | null>(null);
  const [automations, setAutomations] = useState<NormalizedAutomation[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Left pane mode & filters
  const [leftMode, setLeftMode] = useState<'workflows' | 'all_runs'>('workflows');
  const [searchQuery, setSearchQuery] = useState('');

  // Selected automation & draft editor state
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(selectedAutomationId ?? null);
  const activeId = selectedAutomationId !== undefined ? selectedAutomationId : internalSelectedId;
  const setSelectedId = useCallback(
    (id: string | null) => {
      setInternalSelectedId(id);
      onSelectAutomationId?.(id);
    },
    [onSelectAutomationId]
  );

  const [detailTab, setDetailTab] = useState<DetailTab>('builder');
  const [draft, setDraft] = useState<AutomationDraft | null>(null);
  const [isUnsavedDraft, setIsUnsavedDraft] = useState(false);
  const isUnsavedDraftRef = useRef(isUnsavedDraft);
  isUnsavedDraftRef.current = isUnsavedDraft;
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [runningNow, setRunningNow] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Runs state
  const [selectedRuns, setSelectedRuns] = useState<AutomationRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [allRuns, setAllRuns] = useState<AutomationRun[]>([]);
  const [loadingAllRuns, setLoadingAllRuns] = useState(false);

  // Modals & popovers
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [addStepOpen, setAddStepOpen] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const res = await hubFetch<AutomationConfig & { config?: AutomationConfig }>('/api/automations/config');
      setConfig(res.config ?? res);
    } catch {
      // Optional fallback to defaults in helpers
    }
  }, []);

  const loadAutomations = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await hubFetch<{ automations?: Automation[] } | Automation[]>('/api/automations');
      const rawList = Array.isArray(res) ? res : res.automations || [];
      const normalized = rawList.map(normalizeAutomation);
      setAutomations(normalized);
      if (normalized.length > 0 && !activeId && !isUnsavedDraftRef.current) {
        setSelectedId(normalized[0].id);
      }
    } catch (err) {
      setListError(errorMessage(err));
    } finally {
      setLoadingList(false);
    }
  }, [activeId, setSelectedId]);

  const loadRunsForSelected = useCallback(async (id: string) => {
    setLoadingRuns(true);
    try {
      const res = await hubFetch<{ runs?: AutomationRun[] }>(
        `/api/automations/${encodeURIComponent(id)}?runsLimit=25`
      );
      setSelectedRuns(res.runs || []);
    } catch {
      // Fallback to /api/automations/runs?automationId=...
      try {
        const res2 = await hubFetch<{ runs?: AutomationRun[] } | AutomationRun[]>(
          `/api/automations/runs?automationId=${encodeURIComponent(id)}&limit=25`
        );
        setSelectedRuns(Array.isArray(res2) ? res2 : res2.runs || []);
      } catch {
        // ignore
      }
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  const loadAllRuns = useCallback(async () => {
    setLoadingAllRuns(true);
    try {
      const res = await hubFetch<{ runs?: AutomationRun[] } | AutomationRun[]>(
        '/api/automations/runs?limit=50'
      );
      setAllRuns(Array.isArray(res) ? res : res.runs || []);
    } catch {
      // ignore
    } finally {
      setLoadingAllRuns(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void loadAutomations();
  }, [loadConfig, loadAutomations]);

  useEffect(() => {
    if (refreshSeq > 0) {
      void loadAutomations();
      if (activeId) void loadRunsForSelected(activeId);
      if (leftMode === 'all_runs') void loadAllRuns();
    }
  }, [refreshSeq, activeId, leftMode, loadAutomations, loadRunsForSelected, loadAllRuns]);

  useEffect(() => {
    if (leftMode === 'all_runs') {
      void loadAllRuns();
    }
  }, [leftMode, loadAllRuns]);

  const selectedAutomation = useMemo(
    () => automations.find((a) => a.id === activeId) || null,
    [automations, activeId]
  );

  // Sync draft when switching selected automation (or when clean and reloaded)
  const prevSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedAutomation) {
      if (!isUnsavedDraft) {
        setDraft(null);
        setDirty(false);
        prevSelectedIdRef.current = null;
      }
      return;
    }
    if (isUnsavedDraft) {
      setIsUnsavedDraft(false);
    }
    if (prevSelectedIdRef.current !== selectedAutomation.id || !dirty) {
      setDraft(toDraft(selectedAutomation));
      setDirty(false);
      setSaveError(null);
      prevSelectedIdRef.current = selectedAutomation.id;
    }
  }, [selectedAutomation, dirty, isUnsavedDraft]);

  // Load runs when selecting an automation
  useEffect(() => {
    if (!activeId) {
      setSelectedRuns([]);
      return;
    }
    void loadRunsForSelected(activeId);
  }, [activeId, loadRunsForSelected]);

  // Acknowledge unread failures once the selected automation has loaded
  const clearingUnreadIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const id = selectedAutomation?.id;
    const unread = selectedAutomation?.unreadFailures ?? 0;
    if (!id || unread <= 0) return;
    if (clearingUnreadIdsRef.current.has(id)) return;
    clearingUnreadIdsRef.current.add(id);
    hubFetch(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ clearUnreadFailures: true }),
    })
      .then(() => {
        setAutomations((prev) =>
          prev.map((a) => (a.id === id ? { ...a, unreadFailures: 0 } : a))
        );
        onAutomationsChanged?.();
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        clearingUnreadIdsRef.current.delete(id);
      });
  }, [selectedAutomation?.id, selectedAutomation?.unreadFailures, onAutomationsChanged]);

  const filteredAutomations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return automations.filter((a) => {
      if (q && !a.name.toLowerCase().includes(q) && !a.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [automations, searchQuery]);

  const updateDraft = (patch: Partial<AutomationDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setDirty(true);
    setSaveError(null);
  };

  const handleSave = async () => {
    if ((!selectedAutomation && !isUnsavedDraft) || !draft || saving) return;
    setSaving(true);
    setSaveError(null);
    const payload = {
      name: draft.name.trim() || 'Untitled Automation',
      description: draft.description,
      ...(draft.domain ? { domain: draft.domain } : {}),
      projectId: draft.projectId,
      enabled: draft.enabled,
      trigger: draft.trigger,
      limiter: draft.limiter,
      steps: draft.steps,
      concurrencyPolicy: draft.concurrencyPolicy,
      onLockPolicy: draft.onLockPolicy,
      notifyPolicy: draft.notifyPolicy,
    };
    try {
      if (isUnsavedDraft || !selectedAutomation) {
        const res = await hubFetch<{ automation?: Automation } & Automation>('/api/automations', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const created = res.automation ?? res;
        setIsUnsavedDraft(false);
        setDirty(false);
        await loadAutomations();
        onAutomationsChanged?.();
        if (created?.id) {
          setSelectedId(created.id);
        }
        onNotify?.(`Created "${payload.name}"`);
      } else {
        await hubFetch(`/api/automations/${encodeURIComponent(selectedAutomation.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setDirty(false);
        await loadAutomations();
        onAutomationsChanged?.();
        onNotify?.(`Saved "${payload.name}"`);
      }
    } catch (err) {
      const msg = errorMessage(err);
      setSaveError(msg);
      onNotify?.(`Save failed: ${msg}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (auto: NormalizedAutomation) => {
    if (togglingId === auto.id) return;
    setTogglingId(auto.id);
    try {
      await hubFetch(`/api/automations/${encodeURIComponent(auto.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !auto.enabled }),
      });
      if (selectedAutomation?.id === auto.id && draft) {
        setDraft({ ...draft, enabled: !auto.enabled });
      }
      await loadAutomations();
      onAutomationsChanged?.();
    } catch (err) {
      onNotify?.(`Toggle failed: ${errorMessage(err)}`, 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleCreateFromTemplate = async (tpl: StarterTemplate) => {
    setTemplateModalOpen(false);
    const limiter: AutomationLimiter = tpl.limiter || {
      enabled: false,
      preset: 'medium',
      scope: 'per_run',
      allowZeroTokenCleanup: true,
    };
    const knownProjectIds = new Set(projects.map((p) => p.id));
    let resolvedProjectId: string | null = tpl.projectId && knownProjectIds.has(tpl.projectId) ? tpl.projectId : null;
    let resolvedTrigger: AutomationTrigger = tpl.trigger;
    if (!resolvedTrigger || typeof resolvedTrigger !== 'object' || !['manual', 'cron', 'interval', 'event'].includes(resolvedTrigger.kind)) {
      resolvedTrigger = { kind: 'manual' };
    } else if (resolvedTrigger.kind === 'cron' && typeof resolvedTrigger.expression !== 'string') {
      resolvedTrigger = { ...resolvedTrigger, expression: '' };
    }
    const name = typeof tpl.name === 'string' && tpl.name.trim() ? tpl.name : 'New Automation';
    const description = typeof tpl.description === 'string' ? tpl.description : '';
    let resolvedSteps = Array.isArray(tpl.steps) ? tpl.steps.filter((step) => !!step && typeof step === 'object') : [];
    if (
      resolvedTrigger.kind === 'event' &&
      typeof resolvedTrigger.filter?.projectId === 'string' &&
      !knownProjectIds.has(resolvedTrigger.filter.projectId)
    ) {
      const filter = { ...resolvedTrigger.filter };
      delete filter.projectId;
      resolvedTrigger = { ...resolvedTrigger, filter };
    }
    resolvedSteps = resolvedSteps.map((step) => {
      if ((step.type === 'session.resume' || step.type === 'session.stop') && step.projectId && !knownProjectIds.has(step.projectId)) {
        const clean = { ...step };
        delete clean.projectId;
        return clean;
      }
      return step;
    });
    const resolvedTemplate = { ...tpl, projectId: resolvedProjectId ?? undefined, trigger: resolvedTrigger, steps: resolvedSteps };

    if (templateNeedsProjectId(resolvedTemplate)) {
      const matchingProject = projects[0] ?? null;
      if (matchingProject) {
        resolvedProjectId = matchingProject.id;
        if (
          resolvedTrigger.kind === 'event' &&
          resolvedTrigger.filter &&
          Object.prototype.hasOwnProperty.call(resolvedTrigger.filter, 'projectId') &&
          !resolvedTrigger.filter.projectId
        ) {
          resolvedTrigger = {
            ...resolvedTrigger,
            filter: { ...resolvedTrigger.filter, projectId: matchingProject.id },
          };
        }
      } else {
        setSelectedId(null);
        setIsUnsavedDraft(true);
        setDraft({
          name,
          description,
          domain: tpl.domain,
          projectId: null,
          enabled: false,
          trigger: resolvedTrigger,
          limiter,
          steps: resolvedSteps,
          concurrencyPolicy: tpl.concurrencyPolicy || 'skip',
          onLockPolicy: tpl.onLockPolicy || 'run_non_agent',
          notifyPolicy: tpl.notifyPolicy || 'on_error',
        });
        setDirty(true);
        setSaveError(
          'No projects found. Pick a project in Settings (or configure each step) before saving.'
        );
        setLeftMode('workflows');
        setDetailTab('builder');
        onNotify?.(`Opened "${tpl.name}" as an unsaved draft — select a project before saving.`);
        return;
      }
    }

    try {
      const res = await hubFetch<{ automation?: Automation } & Automation>('/api/automations', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          ...(tpl.domain ? { domain: tpl.domain } : {}),
          projectId: resolvedProjectId,
          enabled: false,
          trigger: resolvedTrigger,
          limiter,
          steps: resolvedSteps,
          concurrencyPolicy: tpl.concurrencyPolicy || 'skip',
          onLockPolicy: tpl.onLockPolicy || 'run_non_agent',
          notifyPolicy: tpl.notifyPolicy || 'on_error',
        }),
      });
      const created = res.automation ?? res;
      setIsUnsavedDraft(false);
      await loadAutomations();
      onAutomationsChanged?.();
      if (created?.id) {
        setSelectedId(created.id);
        setLeftMode('workflows');
        setDetailTab('builder');
      }
      onNotify?.(`Created "${tpl.name}"`);
    } catch (err) {
      const msg = `Failed to create automation: ${errorMessage(err)}`;
      onNotify?.(msg, 'error');
      setSelectedId(null);
      setIsUnsavedDraft(true);
      setDraft({
          name,
          description,
        domain: tpl.domain,
        projectId: resolvedProjectId,
        enabled: false,
        trigger: resolvedTrigger,
        limiter,
        steps: resolvedSteps,
        concurrencyPolicy: tpl.concurrencyPolicy || 'skip',
        onLockPolicy: tpl.onLockPolicy || 'run_non_agent',
        notifyPolicy: tpl.notifyPolicy || 'on_error',
      });
      setDirty(true);
      setSaveError(msg);
      setLeftMode('workflows');
      setDetailTab('builder');
    }
  };

  const handleRunNow = async (automationId: string, ignoreLimiterOnce = false) => {
    if (runningNow) return;
    setRunningNow(true);
    try {
      await hubFetch(`/api/automations/${encodeURIComponent(automationId)}/run`, {
        method: 'POST',
        body: JSON.stringify({ dryRun: false, ignoreLimiterOnce }),
      });
      onNotify?.(ignoreLimiterOnce ? 'Started one-time unlimited run' : 'Automation run started');
      setDetailTab('runs');
      await loadRunsForSelected(automationId);
      await loadAutomations();
      onAutomationsChanged?.();
    } catch (err) {
      onNotify?.(`Run failed: ${errorMessage(err)}`, 'error');
    } finally {
      setRunningNow(false);
    }
  };

  const handleDuplicate = async () => {
    if (!selectedAutomation) return;
    try {
      const res = await hubFetch<{ automation?: Automation } & Automation>(
        `/api/automations/${encodeURIComponent(selectedAutomation.id)}/duplicate`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      const dup = res.automation ?? res;
      await loadAutomations();
      onAutomationsChanged?.();
      if (dup?.id) setSelectedId(dup.id);
      onNotify?.(`Duplicated "${selectedAutomation.name}"`);
    } catch (err) {
      onNotify?.(`Duplicate failed: ${errorMessage(err)}`, 'error');
    }
  };

  const handleDelete = async () => {
    if (!selectedAutomation) return;
    const confirmed = await askConfirm({
      title: `Delete "${selectedAutomation.name}"?`,
      detail: 'This aborts any active run and permanently removes this automation and its run history.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await hubFetch(`/api/automations/${encodeURIComponent(selectedAutomation.id)}`, {
        method: 'DELETE',
      });
      setSelectedId(null);
      await loadAutomations();
      onAutomationsChanged?.();
      onNotify?.(`Deleted "${selectedAutomation.name}"`);
    } catch (err) {
      onNotify?.(`Delete failed: ${errorMessage(err)}`, 'error');
    }
  };

  const handleCancelRun = async (runId: string) => {
    try {
      await hubFetch(`/api/automations/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify?.('Cancellation requested');
      if (activeId) void loadRunsForSelected(activeId);
      if (leftMode === 'all_runs') void loadAllRuns();
    } catch (err) {
      onNotify?.(`Cancel failed: ${errorMessage(err)}`, 'error');
    }
  };

  const handleExportJson = () => {
    if (!draft) return;
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(draft.name || 'automation').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.('Exported automation JSON');
  };

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<StarterTemplate>;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.steps)) {
        throw new Error('Invalid automation JSON (missing steps array)');
      }
      await handleCreateFromTemplate({
        id: `import-${Date.now()}`,
        name: parsed.name || file.name.replace(/\.json$/i, ''),
        description: parsed.description || '',
        domain: parsed.domain,
        enabled: false,
        projectId: parsed.projectId,
        trigger: parsed.trigger || { kind: 'manual' },
        limiter: parsed.limiter,
        onLockPolicy: parsed.onLockPolicy || 'run_non_agent',
        notifyPolicy: parsed.notifyPolicy || 'on_error',
        concurrencyPolicy: parsed.concurrencyPolicy || 'skip',
        steps: parsed.steps,
      });
    } catch (err) {
      onNotify?.(`Import failed: ${errorMessage(err)}`, 'error');
    }
  };

  const addStep = (type: AutomationStepType) => {
    if (!draft) return;
    const nextStep = createDefaultStep(type, draft.steps);
    updateDraft({ steps: [...draft.steps, nextStep] });
    setAddStepOpen(false);
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    if (!draft) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= draft.steps.length) return;
    const next = [...draft.steps];
    const [item] = next.splice(index, 1);
    next.splice(nextIdx, 0, item);
    updateDraft({ steps: next });
  };

  const presets = config?.limiterPresets;

  return (
    <div
      className="flex-1 flex flex-col lg:flex-row min-w-0 min-h-0 overflow-hidden"
      style={{ backgroundColor: t.bgMain, color: t.textPrimary }}
    >
      {/* Left List Pane (w-72 on desktop, stacked on narrow viewports) */}
      <aside
        className="w-full max-h-56 lg:max-h-none lg:w-72 shrink-0 flex flex-col overflow-hidden border-b lg:border-b-0 lg:border-r"
        style={{ backgroundColor: t.bgChrome, borderColor: t.border }}
      >
        <div
          className="px-3.5 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Workflow className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
            <span className="text-sm font-semibold truncate">Automations</span>
          </div>
          <button
            type="button"
            onClick={() => setTemplateModalOpen(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold shrink-0"
            style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </div>

        {/* Workflows / All Runs toggle */}
        <div className="px-3 pt-2.5 space-y-2 shrink-0">
          <div
            className="grid grid-cols-2 p-0.5 rounded-lg text-[11.5px] font-medium"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
          >
            <button
              type="button"
              onClick={() => setLeftMode('workflows')}
              className="py-1 rounded-md transition-colors"
              style={{
                backgroundColor: leftMode === 'workflows' ? t.bgElevated : 'transparent',
                color: leftMode === 'workflows' ? t.textPrimary : t.textMuted,
              }}
            >
              Workflows ({automations.length})
            </button>
            <button
              type="button"
              onClick={() => setLeftMode('all_runs')}
              className="py-1 rounded-md transition-colors"
              style={{
                backgroundColor: leftMode === 'all_runs' ? t.bgElevated : 'transparent',
                color: leftMode === 'all_runs' ? t.textPrimary : t.textMuted,
              }}
            >
              All Runs
            </button>
          </div>

          {/* Search */}
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: t.textMuted }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search automations…"
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg text-xs"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary }}
            />
          </div>
        </div>

        {/* Workflows list */}
        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {loadingList && automations.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs" style={{ color: t.textMuted }}>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Loading…</span>
            </div>
          ) : listError ? (
            <div className="p-3 rounded-lg text-xs" style={{ backgroundColor: `${t.red}14`, color: t.red }}>
              {listError}
            </div>
          ) : filteredAutomations.length === 0 ? (
            <div className="py-10 px-3 text-center text-xs space-y-2" style={{ color: t.textMuted }}>
              <div>No automations match.</div>
              <button
                type="button"
                onClick={() => setTemplateModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium"
                style={{ backgroundColor: `${t.blue}20`, color: t.blue }}
              >
                <Plus className="w-3 h-3" />
                <span>Create from Template</span>
              </button>
            </div>
          ) : (
            filteredAutomations.map((auto) => {
              const isSelected = leftMode === 'workflows' && activeId === auto.id;
              const statusStyle = getRunStatusStyle(auto.running ? 'running' : auto.lastRunStatus, t);
              const limBadge = getLimiterBadgeLabel(auto.limiter, presets);
              return (
                <div
                  key={auto.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setLeftMode('workflows');
                    setSelectedId(auto.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setLeftMode('workflows');
                      setSelectedId(auto.id);
                    }
                  }}
                  className="p-2.5 rounded-xl cursor-pointer transition-colors space-y-1.5"
                  style={{
                    backgroundColor: isSelected ? t.bgElevated : t.bgMain,
                    border: `1px solid ${isSelected ? `${t.blue}66` : t.borderSubtle}`,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${auto.running ? 'animate-pulse' : ''}`}
                        style={{ backgroundColor: statusStyle.color }}
                        title={statusStyle.label}
                      />
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: auto.enabled ? t.textPrimary : t.textMuted }}
                      >
                        {auto.name}
                      </span>
                    </div>

                    {/* Inline Enable Toggle */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={auto.enabled}
                      aria-label={`Toggle ${auto.name}`}
                      disabled={togglingId === auto.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleEnabled(auto);
                      }}
                      className="w-7 h-4 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                      style={{
                        backgroundColor: auto.enabled ? t.green : t.bgElevated,
                        justifyContent: auto.enabled ? 'flex-end' : 'flex-start',
                      }}
                    >
                      <span className="w-3 h-3 rounded-full bg-white shadow-sm block" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                    <span className="truncate">{summarizeTrigger(auto.trigger)}</span>
                    {auto.enabled && auto.nextRunAt && (
                      <span className="shrink-0" style={{ color: t.cyan }}>
                        <LiveText read={() => formatNextRunRelative(auto.nextRunAt)} />
                      </span>
                    )}
                  </div>

                  {(limBadge || auto.lastRunAt) && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {limBadge && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[9.5px] font-mono"
                          style={{ backgroundColor: `${t.yellow}1e`, color: t.yellow }}
                        >
                          {limBadge}
                        </span>
                      )}
                      {auto.lastRunAt && (
                        <span className="text-[9.5px] font-mono ml-auto" style={{ color: t.textMuted }}>
                          <LiveText read={() => formatRelativeShort(auto.lastRunAt)} /> ago
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Detail Pane */}
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {leftMode === 'all_runs' ? (
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div>
              <h1 className="text-base font-semibold" style={{ color: t.textPrimary }}>
                All Automation Runs
              </h1>
              <p className="text-xs" style={{ color: t.textMuted }}>
                Cross-automation execution audit log.
              </p>
            </div>
            <RunHistoryPanel
              runs={allRuns}
              loading={loadingAllRuns}
              showAutomationName
              liveStepUpdates={liveStepUpdates}
              onRefresh={() => void loadAllRuns()}
              onCancelRun={handleCancelRun}
              onRunWithoutLimit={(id) => handleRunNow(id, true)}
              onOpenNoteInVault={onOpenNoteInVault}
              onOpenResearchTopic={onOpenResearchTopic}
              onOpenSession={onOpenSession}
              onSelectAutomation={(id) => {
                setSelectedId(id);
                setLeftMode('workflows');
              }}
              t={t}
            />
          </div>
        ) : (!selectedAutomation && !isUnsavedDraft) || !draft ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <Workflow className="w-10 h-10 opacity-40" style={{ color: t.blue }} />
            <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
              Select or create an Automation
            </div>
            <p className="text-xs max-w-md" style={{ color: t.textMuted }}>
              Schedule Research Topic refreshes, synthesize Daily Briefs into Vault Notes, invoke Skills, or
              resume &amp; stop workspace sessions — with an optional Token Limiter circuit breaker.
            </p>
            <button
              type="button"
              onClick={() => setTemplateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold"
              style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Automation</span>
            </button>
          </div>
        ) : (
          <>
            {/* Detail Header */}
            <header
              className="px-4 md:px-5 py-3.5 shrink-0 space-y-2.5"
              style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
            >
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => updateDraft({ name: e.target.value })}
                    className="bg-transparent text-base font-semibold min-w-0 sm:min-w-[160px] flex-1 truncate"
                    style={{ color: t.textPrimary }}
                    aria-label="Automation name"
                  />
                  {isUnsavedDraft && (
                    <span
                      className="px-2 py-0.5 rounded text-[10.5px] font-mono shrink-0"
                      style={{ backgroundColor: `${t.yellow}22`, color: t.yellow }}
                    >
                      Unsaved Draft
                    </span>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.enabled}
                    onClick={() => updateDraft({ enabled: !draft.enabled })}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0"
                    style={{
                      backgroundColor: draft.enabled ? `${t.green}22` : t.bgElevated,
                      color: draft.enabled ? t.green : t.textMuted,
                      border: `1px solid ${draft.enabled ? `${t.green}55` : t.borderSubtle}`,
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: draft.enabled ? t.green : t.textMuted }}
                    />
                    <span>{draft.enabled ? 'Enabled' : 'Disabled'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {dirty && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
                      style={{ backgroundColor: t.green, color: '#11161d' }}
                    >
                      {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      <span>{isUnsavedDraft ? 'Create Automation' : 'Save Changes'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={runningNow || dirty || !selectedAutomation}
                    title={
                      !selectedAutomation
                        ? 'Save this draft before running'
                        : dirty
                          ? 'Save changes before running'
                          : 'Run this automation now'
                    }
                    onClick={() => selectedAutomation && void handleRunNow(selectedAutomation.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-40"
                    style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                  >
                    {runningNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    <span>Run Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={dirty || !selectedAutomation}
                    title={
                      !selectedAutomation
                        ? 'Save this draft before dry run'
                        : dirty
                          ? 'Save changes before dry run'
                          : 'Preview resolved targets and token budget without side effects'
                    }
                    onClick={() => setDryRunOpen(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium niu-hover-surface disabled:opacity-40"
                    style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
                  >
                    <Eye className="w-3.5 h-3.5" style={{ color: t.cyan }} />
                    <span>Dry Run</span>
                  </button>
                  {selectedAutomation && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleDuplicate()}
                        title="Duplicate automation"
                        className="p-1.5 rounded-lg niu-hover-surface"
                        style={{ border: `1px solid ${t.border}`, color: t.textSecondary }}
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete()}
                        title="Delete automation"
                        className="p-1.5 rounded-lg niu-hover-surface"
                        style={{ border: `1px solid ${t.border}`, color: t.red }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap text-[11.5px]" style={{ color: t.textSecondary }}>
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" style={{ color: t.blue }} />
                    <span>{summarizeTrigger(draft.trigger)}</span>
                  </span>
                  {selectedAutomation?.enabled && selectedAutomation.nextRunAt && (
                    <span className="font-mono" style={{ color: t.cyan }}>
                      Next: <LiveText read={() => formatNextRunRelative(selectedAutomation.nextRunAt)} />
                    </span>
                  )}
                  {getLimiterBadgeLabel(draft.limiter, presets) && (
                    <span
                      className="px-2 py-0.5 rounded font-mono text-[10.5px]"
                      style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
                    >
                      Limiter: {getLimiterBadgeLabel(draft.limiter, presets)}
                    </span>
                  )}
                </div>

                {/* Tabs */}
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'builder', label: `Builder (${draft.steps.length})` },
                      { id: 'runs', label: `Runs & Logs (${selectedRuns.length})` },
                      { id: 'settings', label: 'Settings' },
                    ] as Array<{ id: DetailTab; label: string }>
                  ).map((tab) => {
                    const active = detailTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDetailTab(tab.id)}
                        className="px-3 py-1 rounded-lg text-xs font-medium transition-colors"
                        style={{
                          backgroundColor: active ? `${t.blue}22` : 'transparent',
                          color: active ? t.blue : t.textSecondary,
                        }}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {saveError && (
                <div
                  className="rounded-lg px-3 py-2 flex items-center gap-2 text-xs"
                  style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}44`, color: t.red }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{saveError}</span>
                </div>
              )}
            </header>

            {/* Detail Body */}
            <div className="flex-1 overflow-y-auto p-5">
              {detailTab === 'builder' && (
                <div className="max-w-4xl space-y-4">
                  <TriggerEditor
                    trigger={draft.trigger}
                    defaultTimezone={config?.timezone || 'local'}
                    onChange={(next) => updateDraft({ trigger: next })}
                    t={t}
                  />

                  <LimiterCard
                    limiter={draft.limiter}
                    config={config}
                    windowTokensUsed={selectedAutomation?.windowTokensUsed ?? 0}
                    onChange={(next) => updateDraft({ limiter: next })}
                    t={t}
                  />

                  {/* Steps Pipeline */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: t.textSecondary }}>
                        Steps Pipeline ({draft.steps.length})
                      </h3>
                    </div>

                    {draft.steps.length === 0 ? (
                      <div
                        className="rounded-xl p-6 text-center text-xs"
                        style={{ backgroundColor: t.bgChrome, border: `1px dashed ${t.border}`, color: t.textMuted }}
                      >
                        No steps yet. Add a step below to compose Research, Skills, Agent Routes, Vault Notes, or Sessions.
                      </div>
                    ) : (
                      draft.steps.map((step, idx) => (
                        <React.Fragment key={`${step.id}-${idx}`}>
                          {idx > 0 && (
                            <div className="flex justify-center">
                              <ArrowDown className="w-4 h-4" style={{ color: t.textMuted }} />
                            </div>
                          )}
                          <StepCard
                            step={step}
                            index={idx}
                            totalSteps={draft.steps.length}
                            previousSteps={draft.steps.slice(0, idx)}
                            projects={projects}
                            sessions={sessions}
                            skills={skills}
                            researchTopics={researchTopics}
                            roleKeys={roleKeys}
                            providers={providers}
                            onChange={(nextStep) => {
                              const nextSteps = [...draft.steps];
                              nextSteps[idx] = nextStep;
                              updateDraft({ steps: nextSteps });
                            }}
                            onMoveUp={() => moveStep(idx, -1)}
                            onMoveDown={() => moveStep(idx, 1)}
                            onDelete={() => {
                              const nextSteps = draft.steps.filter((_, i) => i !== idx);
                              updateDraft({ steps: nextSteps });
                            }}
                            onNotify={(m) => onNotify?.(m)}
                            t={t}
                          />
                        </React.Fragment>
                      ))
                    )}

                    {/* + Add Step */}
                    <div className="relative pt-1">
                      <button
                        type="button"
                        onClick={() => setAddStepOpen((v) => !v)}
                        className="w-full py-2.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors niu-hover-surface"
                        style={{
                          backgroundColor: t.bgChrome,
                          border: `1px dashed ${t.blue}77`,
                          color: t.blue,
                        }}
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add Step</span>
                      </button>

                      {addStepOpen && (
                        <div
                          className="mt-2 p-2 rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-1.5 shadow-xl"
                          style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                        >
                          {ALL_STEP_TYPES.map((type) => {
                            const meta = STEP_TYPE_META[type];
                            return (
                              <button
                                key={type}
                                type="button"
                                onClick={() => addStep(type)}
                                className="p-2.5 rounded-lg text-left transition-colors niu-hover-surface"
                                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                                    {meta.label}
                                  </span>
                                  <span className="text-[10px] font-mono" style={{ color: t.cyan }}>
                                    {meta.consumesTokens === 'no' ? '0-token' : type}
                                  </span>
                                </div>
                                <div className="text-[11px] mt-0.5" style={{ color: t.textMuted }}>
                                  {meta.description}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {detailTab === 'runs' && (
                <div className="max-w-4xl">
                  {selectedAutomation ? (
                    <RunHistoryPanel
                      runs={selectedRuns}
                      loading={loadingRuns}
                      liveStepUpdates={liveStepUpdates}
                      onRefresh={() => void loadRunsForSelected(selectedAutomation.id)}
                      onCancelRun={handleCancelRun}
                      onRunWithoutLimit={(id) => handleRunNow(id, true)}
                      onOpenNoteInVault={onOpenNoteInVault}
                      onOpenResearchTopic={onOpenResearchTopic}
                      onOpenSession={onOpenSession}
                      t={t}
                    />
                  ) : (
                    <div
                      className="rounded-xl p-8 text-center text-xs"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textMuted }}
                    >
                      Save this draft automation to run it and view execution history.
                    </div>
                  )}
                </div>
              )}

              {detailTab === 'settings' && (
                <div className="max-w-2xl space-y-4 text-xs">
                  <section
                    className="rounded-xl p-4 space-y-3"
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                  >
                    <div className="flex items-center gap-2">
                      <Settings2 className="w-4 h-4" style={{ color: t.blue }} />
                      <h3 className="text-xs font-semibold uppercase tracking-wide">Workflow Settings</h3>
                    </div>

                    <label className="block space-y-1" style={{ color: t.textSecondary }}>
                      <span>Description</span>
                      <textarea
                        rows={2}
                        value={draft.description}
                        onChange={(e) => updateDraft({ description: e.target.value })}
                        placeholder="What does this automation do?"
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs resize-y"
                        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                      />
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1" style={{ color: t.textSecondary }}>
                        <span>Default Project (optional)</span>
                        <select
                          value={draft.projectId || ''}
                          onChange={(e) => updateDraft({ projectId: e.target.value || null })}
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs"
                          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                        >
                          <option value="">None</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1" style={{ color: t.textSecondary }}>
                        <span>Concurrency Policy</span>
                        <select
                          value={draft.concurrencyPolicy}
                          onChange={(e) =>
                            updateDraft({ concurrencyPolicy: e.target.value as AutomationConcurrencyPolicy })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs"
                          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                        >
                          <option value="skip">Skip if already running</option>
                          <option value="queue">Queue (max depth 1)</option>
                          <option value="cancel_previous">Cancel previous run</option>
                        </select>
                      </label>

                      <label className="block space-y-1" style={{ color: t.textSecondary }}>
                        <span>When Screen Is Locked</span>
                        <select
                          value={draft.onLockPolicy}
                          onChange={(e) =>
                            updateDraft({ onLockPolicy: e.target.value as AutomationOnLockPolicy })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs"
                          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                        >
                          <option value="run_non_agent">Run non-agent steps only (recommended)</option>
                          <option value="defer">Defer until unlocked</option>
                          <option value="skip">Skip run while locked</option>
                        </select>
                      </label>

                      <label className="block space-y-1" style={{ color: t.textSecondary }}>
                        <span>Discord Notification Policy</span>
                        <select
                          value={draft.notifyPolicy}
                          onChange={(e) =>
                            updateDraft({ notifyPolicy: e.target.value as AutomationNotifyPolicy })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs"
                          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                        >
                          <option value="on_error">On error or limit reached</option>
                          <option value="on_change">On changes or errors</option>
                          <option value="always">Always notify</option>
                          <option value="never">Never</option>
                        </select>
                      </label>
                    </div>
                  </section>

                  {/* JSON Export / Import */}
                  <section
                    className="rounded-xl p-4 space-y-2.5"
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                  >
                    <h3 className="text-xs font-semibold uppercase tracking-wide">Portable JSON Export / Import</h3>
                    <p className="text-[11.5px]" style={{ color: t.textMuted }}>
                      Export this workflow definition as JSON for backup/sharing, or import a saved recipe JSON as a new disabled automation.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleExportJson}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium niu-hover-surface"
                        style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
                      >
                        <Download className="w-3.5 h-3.5" style={{ color: t.blue }} />
                        <span>Export JSON</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => importFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium niu-hover-surface"
                        style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
                      >
                        <Upload className="w-3.5 h-3.5" style={{ color: t.purple }} />
                        <span>Import JSON</span>
                      </button>
                      <input
                        ref={importFileInputRef}
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleImportJson(file);
                          e.target.value = '';
                        }}
                      />
                    </div>
                  </section>
                </div>
              )}
            </div>
          </>
        )}
      </main>

      {templateModalOpen && (
        <TemplatePickerModal
          config={config}
          onClose={() => setTemplateModalOpen(false)}
          onCreateFromTemplate={(tpl) => void handleCreateFromTemplate(tpl)}
          t={t}
        />
      )}

      {dryRunOpen && selectedAutomation && (
        <DryRunModal
          automationId={selectedAutomation.id}
          automationName={selectedAutomation.name}
          onClose={() => setDryRunOpen(false)}
          onRunNow={() => void handleRunNow(selectedAutomation.id)}
          t={t}
        />
      )}

      {confirmDialog}
    </div>
  );
}
