import React, { useEffect, useState } from 'react';
import { AlertTriangle, FilePlus2, Layers, Loader2, Sparkles, Wand2, X } from 'lucide-react';
import { errorMessage, hubFetch } from '../../api';
import { Modal } from '../Modal';
import { getAccentTextColor, type ThemeTokens } from '../../theme';
import type { AutomationConfig, StarterTemplate } from '../../types';
import { getLimiterBadgeLabel, summarizeTrigger } from './helpers';

export interface TemplatePickerModalProps {
  config: AutomationConfig | null;
  onClose: () => void;
  onCreateFromTemplate: (template: StarterTemplate) => void;
  t: ThemeTokens;
}

const FALLBACK_TEMPLATES: StarterTemplate[] = [
  {
    id: 'daily-research-brief',
    name: 'Weekday Morning Research Brief',
    description: 'Refresh tracked Research Topics, synthesize a concise Daily Brief, and save it to your Vault.',
    enabled: false,
    trigger: { kind: 'cron', expression: '0 8 * * 1-5', timezone: 'local', catchUp: 'latest' },
    limiter: { enabled: true, preset: 'low', scope: 'per_run', allowZeroTokenCleanup: true },
    onLockPolicy: 'run_non_agent',
    notifyPolicy: 'on_change',
    steps: [
      {
        id: 'refresh_topics',
        name: 'Refresh tracked Research Topics',
        type: 'research.refresh',
        allTracked: true,
        concurrency: 2,
      },
      {
        id: 'synthesize_brief',
        name: 'Synthesize Daily Brief',
        type: 'agent.run',
        condition: 'on_previous_change',
        execution: 'headless_http',
        role: 'doc-writer',
        promptTemplate:
          'Compile a concise executive Daily Brief for {{date}} from these research updates:\n\n{{steps.refresh_topics.combinedDeltaMarkdown}}',
      },
      {
        id: 'save_daily_note',
        name: 'Write Daily Brief to Vault',
        type: 'vault.write_note',
        condition: 'on_previous_change',
        folder: 'Notes/DailyBriefs',
        targetMode: 'by_slug',
        slugTemplate: 'daily-brief-{{date}}',
        titleTemplate: 'Daily Brief — {{date}}',
        writeMode: 'upsert',
        tags: ['daily-brief', 'automation'],
        bodyTemplate:
          '# Daily Brief — {{date}}\n\n{{#if run.limitReached}}> Partial brief: token limit reached ({{run.tokensUsed}} / {{run.tokenLimit}}).\n\n{{/if}}{{steps.synthesize_brief.text}}',
      },
    ],
  },
  {
    id: 'eod-stop-idle-sessions',
    name: 'End-of-Day Stop Idle Sessions',
    description: 'Gracefully terminate idle workspace PTYs each evening while keeping sessions resumable.',
    enabled: false,
    trigger: { kind: 'cron', expression: '0 22 * * *', timezone: 'local', catchUp: 'none' },
    onLockPolicy: 'run_non_agent',
    notifyPolicy: 'on_error',
    steps: [
      {
        id: 'stop_idle',
        name: 'Terminate idle sessions (> 60m)',
        type: 'session.stop',
        targetMode: 'idle_older_than',
        idleMinutes: 60,
        stopMode: 'terminate',
      },
    ],
  },
];

export function TemplatePickerModal({
  config,
  onClose,
  onCreateFromTemplate,
  t,
}: TemplatePickerModalProps) {
  const [tab, setTab] = useState<'templates' | 'ai'>('templates');
  const [templates, setTemplates] = useState<StarterTemplate[]>([]);
  const [loading, setLoading] = useState(true);

  // Draft with AI tab state
  const [aiGoal, setAiGoal] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    hubFetch<{ templates?: StarterTemplate[] } | StarterTemplate[]>('/api/automations/templates')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res.templates || [];
        setTemplates(list.length > 0 ? list : FALLBACK_TEMPLATES);
      })
      .catch(() => {
        if (!cancelled) setTemplates(FALLBACK_TEMPLATES);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleBlank = () => {
    onCreateFromTemplate({
      id: 'blank',
      name: 'New Automation',
      description: '',
      enabled: false,
      trigger: { kind: 'manual' },
      limiter: { enabled: false, preset: 'medium', scope: 'per_run', allowZeroTokenCleanup: true },
      onLockPolicy: 'run_non_agent',
      notifyPolicy: 'on_error',
      concurrencyPolicy: 'skip',
      steps: [],
    });
  };

  const handleDraftWithAi = async () => {
    if (!aiGoal.trim() || drafting) return;
    setDrafting(true);
    setDraftError(null);
    try {
      const res = await hubFetch<{ draft?: StarterTemplate } & StarterTemplate>('/api/automations/draft', {
        method: 'POST',
        body: JSON.stringify({ goal: aiGoal.trim() }),
      });
      const draft = res.draft ?? res;
      onCreateFromTemplate({
        ...draft,
        id: draft.id || `ai-draft-${Date.now()}`,
        enabled: false,
        trigger: draft.trigger || { kind: 'manual' },
        steps: Array.isArray(draft.steps) ? draft.steps : [],
      });
    } catch (err) {
      setDraftError(errorMessage(err));
    } finally {
      setDrafting(false);
    }
  };

  const presets = config?.limiterPresets;

  return (
    <Modal onClose={onClose} ariaLabel="New Automation">
      <div
        className="w-full max-w-2xl max-h-[85vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4" style={{ color: t.blue }} />
            <h2 className="text-sm font-semibold" style={{ color: t.textPrimary }}>
              New Automation
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg niu-hover-surface"
            style={{ color: t.textSecondary }}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          className="px-4 pt-2.5 flex items-center gap-2 shrink-0"
          style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <button
            type="button"
            onClick={() => setTab('templates')}
            className="px-3 py-2 text-xs font-medium border-b-2 transition-colors"
            style={{
              borderColor: tab === 'templates' ? t.blue : 'transparent',
              color: tab === 'templates' ? t.blue : t.textSecondary,
            }}
          >
            Starter Recipes
          </button>
          <button
            type="button"
            onClick={() => setTab('ai')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors"
            style={{
              borderColor: tab === 'ai' ? t.purple : 'transparent',
              color: tab === 'ai' ? t.purple : t.textSecondary,
            }}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Draft with AI</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {tab === 'templates' ? (
            <>
              <button
                type="button"
                onClick={handleBlank}
                className="w-full p-3.5 rounded-xl text-left flex items-center justify-between gap-3 transition-colors niu-hover-surface"
                style={{ backgroundColor: t.bgMain, border: `1px dashed ${t.border}` }}
              >
                <div className="flex items-center gap-2.5">
                  <FilePlus2 className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
                  <div>
                    <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                      Blank Workflow
                    </div>
                    <div className="text-[11px]" style={{ color: t.textMuted }}>
                      Start from scratch with an empty step pipeline.
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-medium" style={{ color: t.blue }}>
                  Create →
                </span>
              </button>

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs" style={{ color: t.textMuted }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading starter templates…</span>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5">
                  {templates.map((tpl) => {
                    const limLabel = getLimiterBadgeLabel(tpl.limiter, presets);
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => onCreateFromTemplate(tpl)}
                        className="w-full p-3.5 rounded-xl text-left space-y-1.5 transition-colors niu-hover-surface"
                        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                            {tpl.name}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {limLabel && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                                style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
                              >
                                {limLabel}
                              </span>
                            )}
                          </div>
                        </div>
                        <p className="text-[11.5px]" style={{ color: t.textSecondary }}>
                          {tpl.description}
                        </p>
                        <div className="flex items-center gap-2 text-[10.5px] font-mono" style={{ color: t.textMuted }}>
                          <span>{summarizeTrigger(tpl.trigger)}</span>
                          <span>·</span>
                          <span>{tpl.steps.length} step{tpl.steps.length === 1 ? '' : 's'}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs" style={{ color: t.textSecondary }}>
                Describe what you want to automate in plain English. 9hub will generate a draft workflow with
                schedule, token limiter, and steps.
              </p>

              <textarea
                rows={4}
                value={aiGoal}
                onChange={(e) => setAiGoal(e.target.value)}
                placeholder="Example: Every weekday at 8:00 AM, refresh my tracked AI research topics, compile a concise Daily Brief, and save it to Notes/DailyBriefs with a Low token limit."
                className="w-full p-3 rounded-xl text-xs resize-y"
                style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
              />

              {draftError && (
                <div
                  className="rounded-lg p-2.5 flex items-start gap-2 text-xs"
                  style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}44`, color: t.red }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{draftError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!aiGoal.trim() || drafting}
                  onClick={() => void handleDraftWithAi()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold disabled:opacity-40"
                  style={{ backgroundColor: t.purple, color: getAccentTextColor(t) }}
                >
                  {drafting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{drafting ? 'Drafting…' : 'Generate Draft'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
