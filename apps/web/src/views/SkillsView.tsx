import React, { useState } from 'react';
import {
  Download,
  Shield,
  Sparkles,
} from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { DomainName, McpServerConfig, SkillRecord } from '../types';
import { parseJsonArray } from '../lib/format';

// ============================================================================
// Installable Skills View (Wired to /api/skills, /api/skills/verify)
// ============================================================================

export function SkillsView({
  skills,
  mcpServers,
  roleKeys,
  onReloadSkills,
  onRunSkillInChat,
  onNotify,
  t,
}: {
  skills: SkillRecord[];
  mcpServers: McpServerConfig[];
  roleKeys: string[];
  onReloadSkills: () => Promise<void>;
  onRunSkillInChat: (sk: SkillRecord) => void;
  onNotify: (msg: string) => void;
  t: ThemeTokens;
}) {
  const [subTab, setSubTab] = useState<'catalog' | 'wizard' | 'stats'>('catalog');
  const [installUrl, setInstallUrl] = useState('');

  const [wizStep, setWizStep] = useState(1);
  const [wizSlug, setWizSlug] = useState('/perf-profile');
  const [wizName, setWizName] = useState('Zero-Copy Perf Profiler');
  const [wizRole, setWizRole] = useState('tester');
  const [wizDomains, setWizDomains] = useState<DomainName[]>(['WORK', 'PERSONAL']);
  const [wizMcps, setWizMcps] = useState<string[]>(['herdr-core', 'remote-ssh']);
  const [wizPrompt, setWizPrompt] = useState(
    'Run benchmarks on {{branch}}, compare against baseline, and attach a summary note to Vault/Learnings/.'
  );
  const [verifyReport, setVerifyReport] = useState<{
    passed: boolean;
    score: string;
    checks: Array<{ label: string; ok: boolean }>;
  } | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);

  const totalRuns = skills.reduce((acc, s) => acc + s.runs_count, 0);
  const maxRuns = Math.max(1, ...skills.map((s) => s.runs_count));

  const runVerify = async () => {
    setViewError(null);
    try {
      const res = await hubFetch<{ passed: boolean; score: string; checks: Array<{ label: string; ok: boolean }> }>(
        '/api/skills/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            slug: wizSlug,
            promptTemplate: wizPrompt,
            domains: wizDomains,
            requiredMcps: wizMcps,
          }),
        }
      );
      setVerifyReport(res);
    } catch (err: unknown) {
      setViewError(`Verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePublishWizard = async () => {
    setViewError(null);
    try {
      await hubFetch('/api/skills', {
        method: 'POST',
        body: JSON.stringify({
          slug: wizSlug,
          name: wizName,
          role: wizRole,
          domains: wizDomains,
          requiredMcps: wizMcps,
          promptTemplate: wizPrompt,
          source: 'local/wizard',
        }),
      });
      await onReloadSkills();
      onNotify(`Installed skill ${wizSlug}`);
      setSubTab('catalog');
      setWizStep(1);
      setVerifyReport(null);
    } catch (err: unknown) {
      setViewError(`Publish failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleQuickInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!installUrl.trim()) return;
    setViewError(null);
    const raw = installUrl.trim().split('/').pop() || 'custom-skill';
    const slug = `/${raw.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`;
    try {
      await hubFetch('/api/skills', {
        method: 'POST',
        body: JSON.stringify({
          slug,
          name: raw,
          role: 'implementer',
          domains: ['PERSONAL', 'EXTRAS'],
          requiredMcps: ['herdr-core'],
          promptTemplate: `Execute installed skill ${slug} from ${installUrl.trim()}.`,
          source: installUrl.trim(),
        }),
      });
      await onReloadSkills();
      onNotify(`Installed ${slug}`);
      setInstallUrl('');
    } catch (err: unknown) {
      setViewError(`Install failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <div
        className="h-12 px-5 flex items-center justify-between gap-4 shrink-0"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4" style={{ color: t.purple }} />
          <span className="text-sm font-semibold" style={{ color: t.textPrimary }}>Installable Skills</span>
          <span className="text-[11px] font-mono" style={{ color: t.textMuted }}>(Invoke via /slug in chat)</span>
        </div>

        <div
          className="flex items-center rounded-lg p-0.5 text-xs"
          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
        >
          {[
            { id: 'catalog' as const, label: `Installed (${skills.length})` },
            { id: 'wizard' as const, label: '+ Create Skill Wizard' },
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

      {viewError && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-xl px-3.5 py-2 font-mono text-xs flex items-center justify-between gap-2"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <span>{viewError}</span>
          <button type="button" onClick={() => setViewError(null)} className="underline text-[11px]">
            Dismiss
          </button>
        </div>
      )}

      {subTab === 'catalog' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-5xl">
          <form
            onSubmit={handleQuickInstall}
            className="rounded-xl p-3.5 flex items-center gap-2 flex-wrap font-mono text-xs"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <Download className="w-4 h-4 shrink-0" style={{ color: t.cyan }} />
            <input
              type="text"
              value={installUrl}
              onChange={(e) => setInstallUrl(e.target.value)}
              placeholder="Install from repo/registry (e.g. github:kaiserdrake/niu-skills/yocto-audit)"
              className="flex-1 min-w-[220px] bg-transparent outline-none"
              style={{ color: t.textPrimary }}
            />
            <button type="submit" className="px-3 py-1.5 rounded-lg font-semibold" style={{ backgroundColor: t.blue, color: '#fff' }}>
              Install & Verify
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {skills.map((sk) => {
              const domains = parseJsonArray<string>(sk.domains_json);
              return (
                <div
                  key={sk.id}
                  className="rounded-xl p-4 space-y-2.5 flex flex-col justify-between"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-xs" style={{ color: t.cyan }}>{sk.slug}</span>
                        <span className="text-xs font-semibold truncate" style={{ color: t.textPrimary }}>{sk.name}</span>
                      </div>
                      <span
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                        style={{ backgroundColor: `${t.green}20`, color: t.green }}
                      >
                        ✓ {sk.review_score}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono leading-relaxed" style={{ color: t.textSecondary }}>
                      {sk.prompt_template}
                    </p>
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                      <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: t.bgMain, color: t.purple }}>
                        role:{sk.role}
                      </span>
                      {domains.map((d) => (
                        <span key={d} className="px-1.5 py-0.5 rounded" style={{ backgroundColor: t.bgMain, color: t.yellow }}>
                          {d}
                        </span>
                      ))}
                      <span style={{ color: t.textMuted }}>· {sk.runs_count} runs</span>
                    </div>
                  </div>
                  <div className="pt-2.5 flex items-center justify-between" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                    <button
                      type="button"
                      onClick={() => onRunSkillInChat(sk)}
                      className="px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold"
                      style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                    >
                      Run in Chat
                    </button>
                    <span className="text-[10px] font-mono" style={{ color: t.textMuted }}>{sk.source}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === 'wizard' && (
        <div className="flex-1 overflow-y-auto p-6 max-w-3xl space-y-5">
          <div className="flex items-center gap-2 font-mono text-xs flex-wrap">
            {[
              { n: 1, label: '1. Metadata' },
              { n: 2, label: '2. Prompt & MCPs' },
              { n: 3, label: '3. Verify & Review' },
              { n: 4, label: '4. Install' },
            ].map((s) => (
              <button
                key={s.n}
                type="button"
                onClick={() => setWizStep(s.n)}
                className="px-3 py-1 rounded-lg font-medium"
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

          <div className="rounded-xl p-5 space-y-4 font-mono text-xs" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
            {wizStep === 1 && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label style={{ color: t.textMuted }}>Trigger Slug</label>
                    <input
                      value={wizSlug}
                      onChange={(e) => setWizSlug(e.target.value)}
                      className="w-full rounded px-2.5 py-1.5 outline-none"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.cyan }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label style={{ color: t.textMuted }}>Display Name</label>
                    <input
                      value={wizName}
                      onChange={(e) => setWizName(e.target.value)}
                      className="w-full rounded px-2.5 py-1.5 outline-none"
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label style={{ color: t.textMuted }}>Default Routed Agent Role</label>
                  <select
                    value={wizRole}
                    onChange={(e) => setWizRole(e.target.value)}
                    className="w-full rounded px-2.5 py-1.5 outline-none"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                  >
                    {roleKeys.map((rk) => (
                      <option key={rk} value={rk}>{rk}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Allowed Domains</label>
                  <div className="flex items-center gap-2">
                    {(['WORK', 'PERSONAL', 'EXTRAS'] as DomainName[]).map((dom) => {
                      const active = wizDomains.includes(dom);
                      return (
                        <button
                          key={dom}
                          type="button"
                          onClick={() =>
                            setWizDomains((prev) => (prev.includes(dom) ? prev.filter((x) => x !== dom) : [...prev, dom]))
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

            {wizStep === 2 && (
              <>
                <div className="space-y-1.5">
                  <label style={{ color: t.textMuted }}>Prompt Template</label>
                  <textarea
                    rows={5}
                    value={wizPrompt}
                    onChange={(e) => setWizPrompt(e.target.value)}
                    className="w-full rounded p-2.5 outline-none resize-none"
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
                            setWizMcps((prev) => (prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]))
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

            {wizStep === 3 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: t.textPrimary }}>Run Hub Guard verification via /api/skills/verify:</span>
                  <button
                    type="button"
                    onClick={runVerify}
                    className="px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5"
                    style={{ backgroundColor: t.purple, color: '#fff' }}
                  >
                    <Shield className="w-3.5 h-3.5" /> Verify Skill
                  </button>
                </div>
                {verifyReport && (
                  <div
                    className="rounded-lg p-3.5 space-y-2"
                    style={{ backgroundColor: t.bgMain, border: `1px solid ${verifyReport.passed ? t.green : t.red}` }}
                  >
                    <div className="flex justify-between font-semibold">
                      <span style={{ color: verifyReport.passed ? t.green : t.red }}>
                        {verifyReport.passed ? '✓ Passed' : '✕ Issues Found'}
                      </span>
                      <span style={{ color: t.cyan }}>Score: {verifyReport.score}</span>
                    </div>
                    {verifyReport.checks.map((c, idx) => (
                      <div key={idx} className="text-[11px]">
                        <span style={{ color: c.ok ? t.green : t.red }}>{c.ok ? '✓' : '✕'}</span>{' '}
                        <span style={{ color: t.textPrimary }}>{c.label}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {wizStep === 4 && (
              <div className="space-y-3">
                <div className="text-sm font-semibold" style={{ color: t.green }}>Ready to install {wizSlug}</div>
                <button
                  type="button"
                  onClick={handlePublishWizard}
                  className="px-4 py-2 rounded-lg font-semibold"
                  style={{ backgroundColor: t.green, color: '#1e2227' }}
                >
                  Install Skill to Hub
                </button>
              </div>
            )}

            <div className="pt-2 flex items-center justify-between" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
              <button
                type="button"
                disabled={wizStep === 1}
                onClick={() => setWizStep((s) => Math.max(1, s - 1))}
                className="px-3 py-1 rounded disabled:opacity-40"
                style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
              >
                ← Back
              </button>
              {wizStep < 4 && (
                <button
                  type="button"
                  onClick={() => setWizStep((s) => Math.min(4, s + 1))}
                  className="px-3 py-1 rounded font-semibold"
                  style={{ backgroundColor: t.blue, color: '#fff' }}
                >
                  Next →
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'stats' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-4xl font-mono text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Total Skill Runs</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.blue }}>{totalRuns}</div>
            </div>
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Installed Skills</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.green }}>{skills.length}</div>
            </div>
            <div className="rounded-xl p-4" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
              <div style={{ color: t.textMuted }}>Verified</div>
              <div className="text-2xl font-bold mt-1" style={{ color: t.purple }}>
                {skills.filter((s) => s.verified).length}/{skills.length}
              </div>
            </div>
          </div>

          <div className="rounded-xl p-4 space-y-3" style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}>
            {skills.map((sk) => {
              const pct = Math.round((sk.runs_count / maxRuns) * 100);
              return (
                <div key={sk.id} className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: t.cyan }}>{sk.slug}</span>
                    <span style={{ color: t.textPrimary }}>{sk.runs_count} runs</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: t.bgMain }}>
                    <div className="h-full rounded-full" style={{ width: `${Math.max(4, pct)}%`, backgroundColor: t.purple }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
