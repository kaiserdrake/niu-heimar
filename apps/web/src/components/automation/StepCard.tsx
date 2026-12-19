import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bell,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  FlaskConical,
  Play,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { copyTextToClipboard } from '../../lib/clipboard';
import type { ThemeTokens } from '../../theme';
import type {
  AutomationStep,
  DomainName,
  PermissionMode,
  ProjectConfig,
  ProviderEntry,
  ResearchGroundingMode,
  ResearchTopicSummary,
  SessionRecord,
  SkillRecord,
  TaskComplexity,
} from '../../types';
import { BUILTIN_TEMPLATE_VARS, STEP_TYPE_META } from './helpers';

export interface StepCardProps {
  step: AutomationStep;
  index: number;
  totalSteps: number;
  previousSteps: AutomationStep[];
  projects: ProjectConfig[];
  sessions: SessionRecord[];
  skills: SkillRecord[];
  researchTopics: ResearchTopicSummary[];
  roleKeys: string[];
  providers: ProviderEntry[];
  onChange: (next: AutomationStep) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  onNotify?: (msg: string) => void;
  t: ThemeTokens;
}

function getStepIcon(type: AutomationStep['type']) {
  switch (type) {
    case 'research.refresh':
    case 'research.ask':
      return FlaskConical;
    case 'skill.invoke':
      return Sparkles;
    case 'agent.run':
      return Cpu;
    case 'vault.write_note':
      return BookOpen;
    case 'session.resume':
      return Play;
    case 'session.stop':
      return Square;
    case 'notify.discord':
      return Bell;
  }
}

export function StepCard({
  step,
  index,
  totalSteps,
  previousSteps,
  projects,
  sessions,
  skills,
  researchTopics,
  roleKeys,
  providers,
  onChange,
  onMoveUp,
  onMoveDown,
  onDelete,
  onNotify,
  t,
}: StepCardProps) {
  const [expanded, setExpanded] = useState(true);
  const [copiedChip, setCopiedChip] = useState<string | null>(null);
  const meta = STEP_TYPE_META[step.type] ?? STEP_TYPE_META['notify.discord'];
  const Icon = getStepIcon(step.type);
  const isEnabled = step.enabled !== false;

  const enabledProviders = useMemo(
    () => providers.filter((p) => p.enabled),
    [providers]
  );

  // Compute inline safety warnings for this step
  const warnings = useMemo(() => {
    const list: string[] = [];
    if (step.type === 'skill.invoke' && step.skillSlug) {
      const sk = skills.find((s) => s.slug === step.skillSlug || s.slug === (step.skillSlug!.startsWith('/') ? step.skillSlug : '/' + step.skillSlug));
      if (!sk) {
        list.push(`Skill "${step.skillSlug}" was not found.`);
      }
    }
    if (step.type === 'vault.write_note' && typeof step.folder === 'string' && /^wiki\/projects/i.test(step.folder.trim())) {
      list.push('Wiki/Projects/* is write-protected; automations cannot write there.');
    }
    if (step.type === 'session.resume' && step.permissionMode === 'auto') {
      list.push('Auto-approve permission mode runs without interactive confirmations and is blocked while screen-locked.');
    }
    return list;
  }, [step, skills]);

  // Output chips from previous steps + builtins
  const availableChips = useMemo(() => {
    const chips: string[] = [];
    for (const prev of previousSteps) {
      const prevMeta = STEP_TYPE_META[prev.type];
      if (!prevMeta) continue;
      for (const field of prevMeta.outputFields.slice(0, 3)) {
        chips.push(`{{steps.${prev.id}.${field}}}`);
      }
    }
    return [...chips, ...BUILTIN_TEMPLATE_VARS];
  }, [previousSteps]);

  const ownOutputChips = useMemo(
    () => meta.outputFields.map((f) => `{{steps.${step.id}.${f}}}`),
    [meta.outputFields, step.id]
  );

  const handleCopyChip = async (chip: string) => {
    const ok = await copyTextToClipboard(chip);
    if (ok) {
      setCopiedChip(chip);
      onNotify?.(`Copied ${chip}`);
      window.setTimeout(() => setCopiedChip((cur) => (cur === chip ? null : cur)), 1200);
    }
  };

  const inputStyle: React.CSSProperties = {
    backgroundColor: t.bgMain,
    border: `1px solid ${t.border}`,
    color: t.textPrimary,
  };

  return (
    <div
      className="rounded-xl overflow-hidden transition-opacity"
      style={{
        backgroundColor: t.bgChrome,
        border: `1px solid ${warnings.length > 0 ? `${t.red}88` : t.border}`,
        opacity: isEnabled ? 1 : 0.65,
      }}
    >
      {/* Card Header */}
      <div
        className="px-3.5 py-2.5 flex items-center justify-between gap-2"
        style={{ backgroundColor: t.bgElevated, borderBottom: expanded ? `1px solid ${t.borderSubtle}` : undefined }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="p-0.5 rounded niu-hover-surface shrink-0"
            style={{ color: t.textSecondary }}
            aria-label={expanded ? 'Collapse step' : 'Expand step'}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
          <span
            className="w-5 h-5 rounded-md text-[10.5px] font-mono font-bold flex items-center justify-center shrink-0"
            style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
          >
            {index + 1}
          </span>
          <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: t.purple }} />
          <input
            type="text"
            value={step.name}
            onChange={(e) => onChange({ ...step, name: e.target.value })}
            className="bg-transparent text-xs font-semibold outline-none min-w-[120px] truncate"
            style={{ color: t.textPrimary }}
            aria-label="Step name"
          />
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
            style={{ backgroundColor: t.bgMain, color: t.cyan }}
          >
            {step.type}
          </span>
          {meta.consumesTokens === 'no' && (
            <span
              className="px-1.5 py-0.5 rounded text-[9.5px] font-mono shrink-0"
              style={{ backgroundColor: `${t.green}1a`, color: t.green }}
              title="Zero-token step (eligible for cleanup when token limit is reached)"
            >
              0-token
            </span>
          )}
          {warnings.length > 0 && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
              style={{ backgroundColor: `${t.red}22`, color: t.red }}
            >
              <AlertTriangle className="w-3 h-3" />
              {warnings.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <label className="inline-flex items-center gap-1 text-[10.5px] mr-1 cursor-pointer" style={{ color: t.textSecondary }}>
            <input
              type="checkbox"
              checked={isEnabled}
              onChange={(e) => onChange({ ...step, enabled: e.target.checked })}
            />
            <span>On</span>
          </label>
          <button
            type="button"
            disabled={index === 0}
            onClick={onMoveUp}
            title="Move step up"
            className="p-1 rounded niu-hover-surface disabled:opacity-30"
            style={{ color: t.textSecondary }}
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={index === totalSteps - 1}
            onClick={onMoveDown}
            title="Move step down"
            className="p-1 rounded niu-hover-surface disabled:opacity-30"
            style={{ color: t.textSecondary }}
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            title="Delete step"
            className="p-1 rounded niu-hover-surface"
            style={{ color: t.red }}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Inline Warnings */}
      {warnings.length > 0 && (
        <div
          className="px-3.5 py-2 space-y-1 text-[11px]"
          style={{ backgroundColor: `${t.red}14`, borderBottom: `1px solid ${t.red}33`, color: t.red }}
        >
          {warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {expanded && (
        <div className="p-3.5 space-y-3 text-xs">
          {/* Common envelope: Step ID, Condition, Timeout, ContinueOnError */}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
              <span>Step ID</span>
              <input
                type="text"
                value={step.id}
                onChange={(e) =>
                  onChange({
                    ...step,
                    id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                  })
                }
                className="w-36 px-2 py-1 rounded text-[11px] font-mono outline-none"
                style={inputStyle}
              />
            </label>
            <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
              <span>Run condition</span>
              <select
                value={step.condition || 'always'}
                onChange={(e) =>
                  onChange({ ...step, condition: e.target.value as 'always' | 'on_previous_change' })
                }
                className="px-2 py-1 rounded text-[11px] outline-none"
                style={inputStyle}
              >
                <option value="always">Always</option>
                <option value="on_previous_change">Only if previous step had changes</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
              <span>Timeout (s)</span>
              <input
                type="number"
                min={10}
                max={3600}
                value={step.timeoutSec ?? 300}
                onChange={(e) => onChange({ ...step, timeoutSec: Number(e.target.value) || 300 })}
                className="w-20 px-2 py-1 rounded text-[11px] font-mono outline-none"
                style={inputStyle}
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textSecondary }}>
              <input
                type="checkbox"
                checked={Boolean(step.continueOnError)}
                onChange={(e) => onChange({ ...step, continueOnError: e.target.checked })}
              />
              <span>Continue on error</span>
            </label>
          </div>

          {/* Step-type-specific fields */}
          {step.type === 'research.refresh' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textPrimary }}>
                  <input
                    type="checkbox"
                    checked={Boolean(step.allTracked)}
                    onChange={(e) => onChange({ ...step, allTracked: e.target.checked })}
                  />
                  <span>All tracked topics</span>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Match tags (comma-separated)</span>
                  <input
                    type="text"
                    value={(step.matchTags || []).join(', ')}
                    onChange={(e) => {
                      const tags = e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean);
                      onChange({ ...step, matchTags: tags.length > 0 ? tags : undefined });
                    }}
                    placeholder="daily-brief, ai"
                    className="w-48 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  />
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Concurrency</span>
                  <select
                    value={step.concurrency ?? 2}
                    onChange={(e) => onChange({ ...step, concurrency: Number(e.target.value) })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                  </select>
                </label>
              </div>
              {researchTopics.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px]" style={{ color: t.textSecondary }}>
                    Specific Topics (optional):
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {researchTopics
                      .filter((tp) => !tp.archived)
                      .map((tp) => {
                        const selected = (step.topicIds || []).includes(tp.id);
                        return (
                          <button
                            key={tp.id}
                            type="button"
                            onClick={() => {
                              const cur = new Set(step.topicIds || []);
                              if (cur.has(tp.id)) cur.delete(tp.id);
                              else cur.add(tp.id);
                              onChange({ ...step, topicIds: cur.size > 0 ? [...cur] : undefined });
                            }}
                            className="px-2 py-0.5 rounded-md text-[11px] transition-colors"
                            style={{
                              backgroundColor: selected ? `${t.purple}24` : t.bgMain,
                              border: `1px solid ${selected ? `${t.purple}66` : t.borderSubtle}`,
                              color: selected ? t.purple : t.textSecondary,
                            }}
                          >
                            {tp.title}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Query override (optional)</span>
                <input
                  type="text"
                  value={step.queryOverride || ''}
                  onChange={(e) => onChange({ ...step, queryOverride: e.target.value || undefined })}
                  placeholder="Optional custom focus for this refresh…"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs outline-none"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'research.ask' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Mode</span>
                  <select
                    value={step.mode}
                    onChange={(e) => onChange({ ...step, mode: e.target.value as 'resume' | 'create' })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="resume">Resume existing topic</option>
                    <option value="create">Create new topic</option>
                  </select>
                </label>

                {step.mode === 'resume' ? (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Topic</span>
                    <select
                      value={step.topicId || ''}
                      onChange={(e) => onChange({ ...step, topicId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    >
                      <option value="">Select research topic…</option>
                      {researchTopics
                        .filter((tp) => !tp.archived)
                        .map((tp) => (
                          <option key={tp.id} value={tp.id}>
                            {tp.title} ({tp.id})
                          </option>
                        ))}
                    </select>
                  </label>
                ) : (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Title template</span>
                    <input
                      type="text"
                      value={step.titleTemplate || ''}
                      onChange={(e) => onChange({ ...step, titleTemplate: e.target.value })}
                      placeholder="Topic title — {{date}}"
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    />
                  </label>
                )}

                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Grounding</span>
                  <select
                    value={step.grounding || 'auto'}
                    onChange={(e) => onChange({ ...step, grounding: e.target.value as ResearchGroundingMode })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="auto">Auto</option>
                    <option value="always">Always</option>
                    <option value="off">Off</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Prompt template</span>
                <textarea
                  rows={3}
                  value={step.promptTemplate}
                  onChange={(e) => onChange({ ...step, promptTemplate: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'skill.invoke' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                  <span>Skill</span>
                  <select
                    value={skills.find((sk) => sk.slug === step.skillSlug || sk.slug === (step.skillSlug?.startsWith('/') ? step.skillSlug : '/' + step.skillSlug))?.slug || ''}
                    onChange={(e) => onChange({ ...step, skillSlug: e.target.value })}
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">Select skill…</option>
                    {skills.map((sk) => (
                      <option key={sk.id} value={sk.slug}>
                        {sk.slug} — {sk.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Target</span>
                  <select
                    value={step.target}
                    onChange={(e) =>
                      onChange({ ...step, target: e.target.value as 'headless' | 'session_lead' | 'session_worker' })
                    }
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="headless">Headless synthesis</option>
                    <option value="session_lead">Session Lead</option>
                    <option value="session_worker">Session Worker</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Complexity</span>
                  <select
                    value={step.complexity || 'medium'}
                    onChange={(e) => onChange({ ...step, complexity: e.target.value as TaskComplexity })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </label>
              </div>
              {step.target !== 'headless' && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Session</span>
                    <select
                      value={step.sessionId || ''}
                      onChange={(e) => onChange({ ...step, sessionId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    >
                      <option value="">Select session (or use template)…</option>
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title} ({s.status})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textSecondary }}>
                    <input
                      type="checkbox"
                      checked={step.waitForDone !== false}
                      onChange={(e) => onChange({ ...step, waitForDone: e.target.checked })}
                    />
                    <span>Wait for completion</span>
                  </label>
                </div>
              )}
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Additional instructions / prompt template (optional)</span>
                <textarea
                  rows={3}
                  value={step.promptTemplate || ''}
                  onChange={(e) => onChange({ ...step, promptTemplate: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'agent.run' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Execution</span>
                  <select
                    value={step.execution}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        execution: e.target.value as 'headless_http' | 'headless_cli' | 'session_worker',
                      })
                    }
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="headless_http">Headless HTTP (fast synthesis)</option>
                    <option value="headless_cli">Headless CLI (isolated single-turn)</option>
                    <option value="session_worker">Session Worker (coding tools)</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Role</span>
                  <select
                    value={step.role || ''}
                    onChange={(e) => onChange({ ...step, role: e.target.value || undefined })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">Default route</option>
                    {roleKeys.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Provider override</span>
                  <select
                    value={step.provider || ''}
                    onChange={(e) => onChange({ ...step, provider: e.target.value || undefined })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">Auto (via Agent Router)</option>
                    {enabledProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {step.execution === 'session_worker' && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Target Session</span>
                    <select
                      value={step.sessionId || ''}
                      onChange={(e) => onChange({ ...step, sessionId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    >
                      <option value="">Select session…</option>
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title} ({s.status})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textSecondary }}>
                    <input
                      type="checkbox"
                      checked={step.waitForDone !== false}
                      onChange={(e) => onChange({ ...step, waitForDone: e.target.checked })}
                    />
                    <span>Wait for completion</span>
                  </label>
                </div>
              )}
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Prompt template</span>
                <textarea
                  rows={4}
                  value={step.promptTemplate}
                  onChange={(e) => onChange({ ...step, promptTemplate: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'vault.write_note' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Vault</span>
                  <select
                    value={step.domain || 'PERSONAL'}
                    onChange={(e) => onChange({ ...step, domain: e.target.value as DomainName })}
                    className="px-2 py-1 rounded text-[11px] font-mono outline-none"
                    style={inputStyle}
                  >
                    <option value="PERSONAL">PERSONAL</option>
                    <option value="WORK">WORK</option>
                    <option value="EXTRAS">EXTRAS</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Folder</span>
                  <input
                    type="text"
                    value={step.folder}
                    onChange={(e) => onChange({ ...step, folder: e.target.value })}
                    placeholder="Notes/DailyBriefs"
                    className="w-44 px-2 py-1 rounded text-[11px] font-mono outline-none"
                    style={inputStyle}
                  />
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Write mode</span>
                  <select
                    value={step.writeMode}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        writeMode: e.target.value as 'upsert' | 'create_only' | 'append' | 'replace_section',
                      })
                    }
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="upsert">Upsert (create or overwrite)</option>
                    <option value="create_only">Create only (fail if exists)</option>
                    <option value="append">Append block</option>
                    <option value="replace_section">Replace ## section</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Target</span>
                  <select
                    value={step.targetMode}
                    onChange={(e) => onChange({ ...step, targetMode: e.target.value as 'by_slug' | 'by_id' })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="by_slug">By slug template</option>
                    <option value="by_id">By existing Note ID</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {step.targetMode === 'by_slug' ? (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[180px]" style={{ color: t.textSecondary }}>
                    <span>Slug</span>
                    <input
                      type="text"
                      value={step.slugTemplate || ''}
                      onChange={(e) => onChange({ ...step, slugTemplate: e.target.value })}
                      placeholder="daily-brief-{{date}}"
                      className="flex-1 px-2 py-1 rounded text-[11px] font-mono outline-none"
                      style={inputStyle}
                    />
                  </label>
                ) : (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[180px]" style={{ color: t.textSecondary }}>
                    <span>Note ID</span>
                    <input
                      type="text"
                      value={step.noteId || ''}
                      onChange={(e) => onChange({ ...step, noteId: e.target.value })}
                      placeholder="note-id"
                      className="flex-1 px-2 py-1 rounded text-[11px] font-mono outline-none"
                      style={inputStyle}
                    />
                  </label>
                )}
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[180px]" style={{ color: t.textSecondary }}>
                  <span>Title</span>
                  <input
                    type="text"
                    value={step.titleTemplate || ''}
                    onChange={(e) => onChange({ ...step, titleTemplate: e.target.value })}
                    placeholder="Daily Brief — {{date}}"
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  />
                </label>
                {step.writeMode === 'replace_section' && (
                  <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                    <span>Section heading</span>
                    <input
                      type="text"
                      value={step.sectionHeading || ''}
                      onChange={(e) => onChange({ ...step, sectionHeading: e.target.value })}
                      placeholder="Latest Updates"
                      className="w-40 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    />
                  </label>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[180px]" style={{ color: t.textSecondary }}>
                  <span>Tags</span>
                  <input
                    type="text"
                    value={(step.tags || []).join(', ')}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        tags: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="daily-brief, automation"
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textSecondary }}>
                  <input
                    type="checkbox"
                    checked={Boolean(step.isProposal)}
                    onChange={(e) => onChange({ ...step, isProposal: e.target.checked })}
                  />
                  <span>Create as Proposal (status: review)</span>
                </label>
              </div>
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Markdown body template</span>
                <textarea
                  rows={4}
                  value={step.bodyTemplate}
                  onChange={(e) => onChange({ ...step, bodyTemplate: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'session.resume' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Target</span>
                  <select
                    value={step.targetMode}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        targetMode: e.target.value as 'by_id' | 'latest_for_project' | 'create_new',
                      })
                    }
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="by_id">Specific Session</option>
                    <option value="latest_for_project">Latest for Project</option>
                    <option value="create_new">Create New Session</option>
                  </select>
                </label>
                {step.targetMode === 'by_id' ? (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Session</span>
                    <select
                      value={step.sessionId || ''}
                      onChange={(e) => onChange({ ...step, sessionId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    >
                      <option value="">Select session…</option>
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title} ({s.status})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                    <span>Project</span>
                    <select
                      value={step.projectId || ''}
                      onChange={(e) => onChange({ ...step, projectId: e.target.value || undefined })}
                      className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                      style={inputStyle}
                    >
                      <option value="">Select project…</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Permissions</span>
                  <select
                    value={step.permissionMode || 'ask'}
                    onChange={(e) => onChange({ ...step, permissionMode: e.target.value as PermissionMode })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="ask">Ask (safe default)</option>
                    <option value="accept-edits">Accept Edits</option>
                    <option value="plan">Plan only</option>
                    <option value="auto">Auto-approve (caution)</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: t.textSecondary }}>
                  <input
                    type="checkbox"
                    checked={Boolean(step.unarchiveIfArchived)}
                    onChange={(e) => onChange({ ...step, unarchiveIfArchived: e.target.checked })}
                  />
                  <span>Unarchive if archived</span>
                </label>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Optional Skill</span>
                  <select
                    value={skills.find((sk) => sk.slug === step.skillSlug || sk.slug === (step.skillSlug?.startsWith('/') ? step.skillSlug : '/' + step.skillSlug))?.slug || ''}
                    onChange={(e) => onChange({ ...step, skillSlug: e.target.value || undefined })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">None</option>
                    {skills.map((sk) => (
                      <option key={sk.id} value={sk.slug}>
                        {sk.slug} — {sk.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Initial prompt template (optional)</span>
                <textarea
                  rows={2}
                  value={step.initialPromptTemplate || ''}
                  onChange={(e) => onChange({ ...step, initialPromptTemplate: e.target.value || undefined })}
                  placeholder="Optional prompt sent to Lead once ready…"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {step.type === 'session.stop' && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Target</span>
                <select
                  value={step.targetMode}
                  onChange={(e) =>
                    onChange({
                      ...step,
                      targetMode: e.target.value as 'by_id' | 'all_in_project' | 'idle_older_than',
                    })
                  }
                  className="px-2 py-1 rounded text-[11px] outline-none"
                  style={inputStyle}
                >
                  <option value="by_id">Specific Session</option>
                  <option value="all_in_project">All in Project</option>
                  <option value="idle_older_than">Idle older than N min</option>
                </select>
              </label>

              {step.targetMode === 'by_id' && (
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                  <span>Session</span>
                  <select
                    value={step.sessionId || ''}
                    onChange={(e) => onChange({ ...step, sessionId: e.target.value || undefined })}
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">Select session…</option>
                    {sessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({s.status})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {step.targetMode === 'all_in_project' && (
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                  <span>Project</span>
                  <select
                    value={step.projectId || ''}
                    onChange={(e) => onChange({ ...step, projectId: e.target.value || undefined })}
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="">Select project…</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {step.targetMode === 'idle_older_than' && (
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Idle minutes</span>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={step.idleMinutes ?? 60}
                    onChange={(e) => onChange({ ...step, idleMinutes: Number(e.target.value) || 60 })}
                    className="w-20 px-2 py-1 rounded text-[11px] font-mono outline-none"
                    style={inputStyle}
                  />
                </label>
              )}

              <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Stop mode</span>
                <select
                  value={step.stopMode}
                  onChange={(e) =>
                    onChange({ ...step, stopMode: e.target.value as 'interrupt' | 'terminate' | 'archive' })
                  }
                  className="px-2 py-1 rounded text-[11px] outline-none"
                  style={inputStyle}
                >
                  <option value="terminate">Terminate PTYs (resumable)</option>
                  <option value="interrupt">Interrupt (Ctrl-C only)</option>
                  <option value="archive">Archive session (+ wiki snapshot)</option>
                </select>
              </label>
            </div>
          )}

          {step.type === 'notify.discord' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: t.textSecondary }}>
                  <span>Channel</span>
                  <select
                    value={step.channel}
                    onChange={(e) => onChange({ ...step, channel: e.target.value as 'briefs' | 'alerts' })}
                    className="px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  >
                    <option value="briefs">Briefs Webhook</option>
                    <option value="alerts">Alerts Webhook</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]" style={{ color: t.textSecondary }}>
                  <span>Title</span>
                  <input
                    type="text"
                    value={step.titleTemplate}
                    onChange={(e) => onChange({ ...step, titleTemplate: e.target.value })}
                    className="flex-1 px-2 py-1 rounded text-[11px] outline-none"
                    style={inputStyle}
                  />
                </label>
              </div>
              <label className="block space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                <span>Message body template</span>
                <textarea
                  rows={3}
                  value={step.bodyTemplate}
                  onChange={(e) => onChange({ ...step, bodyTemplate: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none resize-y"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {/* Clickable Variable Chips */}
          <div
            className="pt-2 space-y-1.5"
            style={{ borderTop: `1px solid ${t.borderSubtle}` }}
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10.5px] font-medium" style={{ color: t.textMuted }}>
                Outputs (click to copy):
              </span>
              {ownOutputChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => void handleCopyChip(chip)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] hover:opacity-85"
                  style={{
                    backgroundColor: copiedChip === chip ? `${t.green}22` : `${t.cyan}16`,
                    color: copiedChip === chip ? t.green : t.cyan,
                    border: `1px solid ${copiedChip === chip ? `${t.green}55` : `${t.cyan}33`}`,
                  }}
                >
                  <span>{chip}</span>
                  {copiedChip === chip ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5 opacity-60" />}
                </button>
              ))}
            </div>
            {availableChips.length > 0 && (
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-[10.5px]" style={{ color: t.textMuted }}>
                  Available vars:
                </span>
                {availableChips.slice(0, 12).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void handleCopyChip(chip)}
                    className="px-1.5 py-0.5 rounded font-mono text-[10px] hover:opacity-85"
                    style={{
                      backgroundColor: t.bgMain,
                      color: copiedChip === chip ? t.green : t.textSecondary,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
