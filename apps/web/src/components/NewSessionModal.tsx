import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  Plug,
  Plus,
  Server,
  Shield,
  X,
} from 'lucide-react';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import { isConnectionAllowedInDomain } from '../lib/mcpConnections';
import { newSessionLead } from '../lib/providers';
import type { McpServerConfig, ProjectConfig, ProviderEntry, RouteTarget, RoutingConfig } from '../types';
import { LeadModelSelector } from './LeadModelSelector';
import { errorMessage, hubFetch } from '../api';
import { DirectoryBrowser } from './DirectoryBrowser';
import type { DomainName, SessionRecord, WorkspaceMachine } from '../types';
import { Modal } from './Modal';

interface CheckedDirectory {
  path: string;
  domain: DomainName;
  reason: string;
  warning?: string;
  project?: { id: string; name: string };
}

export type NewSessionPayload = (
  | { projectId: string; worktree: boolean }
  | { machineId: string; directory: string; expectedDomain: DomainName }
) & {
  description: string;
  /** Omitted when the user keeps the default Lead. */
  lead?: RouteTarget;
  /** Enabled, domain-allowed MCP connections selected for the session (empty by default). */
  mcpConnections?: string[];
}

export interface NewSessionModalProps {
  projects: ProjectConfig[];
  initialProjectId: string;
  initialMachineId?: string;
  machines: WorkspaceMachine[];
  sessions: SessionRecord[];
  machineStatus: Record<string, { online: boolean }>;
  worktreeByDefault: boolean;
  routing: RoutingConfig | null;
  providers: ProviderEntry[];
  mcpServers: McpServerConfig[];
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onCreate: (payload: NewSessionPayload) => void;
  t: ThemeTokens;
}

export function NewSessionModal({
  projects,
  initialProjectId,
  machines,
  sessions,
  machineStatus,
  initialMachineId,
  worktreeByDefault,
  routing,
  providers,
  mcpServers,
  busy = false,
  error = null,
  onCancel,
  onCreate,
  t,
}: NewSessionModalProps) {
  const [projectId, setProjectId] = useState(
    () =>
      projects.find((p) => p.id === initialProjectId)?.id ||
      projects[0]?.id ||
      initialProjectId
  );
  const [description, setDescription] = useState('');
  const [worktree, setWorktree] = useState(worktreeByDefault);

  const [lead, setLead] = useState<RouteTarget | null>(null);
  const [selectedMcpIds, setSelectedMcpIds] = useState<string[]>([]);
  const [tab, setTab] = useState<'session' | 'mcp'>('session');

  useEffect(() => {
    setWorktree(worktreeByDefault);
  }, [worktreeByDefault]);

  const [directoryMode, setDirectoryMode] = useState(!initialProjectId || !projects.length);
  const [machineId, setMachineId] = useState(initialMachineId || machines.find(m => m.type === 'local')?.id || machines[0]?.id || '');
  const machine = machines.find(m => m.id === machineId);
  const remote = directoryMode && machine?.type === 'ssh';
  const [path, setPath] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [validation, setValidation] = useState<{ key: string; result?: CheckedDirectory; error?: string }>();
  const target = machine?.type === 'local' ? 'local' : machine?.sshAlias || machine?.host;
  const key = JSON.stringify([machineId, target, path]);
  const check = directoryMode && validation?.key === key ? validation : undefined;
  const checked = check?.result;
  const recent = useMemo(() => [...new Set(sessions.filter(s => s.workspace_mode === 'directory' &&
    s.machine_id === machineId && s.machine_target === target && s.worktree_path)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(s => s.worktree_path!))].slice(0, 4), [sessions, machineId, target]);

  useEffect(() => {
    setValidation(undefined);
    if (!directoryMode || !target || !path || browsing) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      hubFetch<CheckedDirectory>('/api/session-directories/check', {
        method: 'POST', body: JSON.stringify({ machineId, path }), signal: controller.signal,
      }).then(result => {
        if (!controller.signal.aborted) setValidation({ key, result });
      }).catch(err => {
        if (!controller.signal.aborted) setValidation({ key, error: errorMessage(err) });
      });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [directoryMode, target, machineId, path, key, browsing, error, retry]);

  const selectedProject = directoryMode ? undefined : projects.find(p => p.id === projectId);
  const matchingProject = checked?.project && projects.find(p => p.id === checked.project?.id && p.machineId === machineId);
  const domain = directoryMode ? checked?.domain : selectedProject?.domain;
  const eligibleMcps = useMemo(() => {
    if (!domain) return [];
    return mcpServers.filter(conn => isConnectionAllowedInDomain(conn, domain));
  }, [mcpServers, domain]);

  useEffect(() => { if (!domain) setTab('session'); }, [domain]);

  useEffect(() => {
    if (!domain) return;
    const allowedIds = new Set(eligibleMcps.map((c) => c.id));
    setSelectedMcpIds((prev) => {
      const next = prev.filter((id) => allowedIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [eligibleMcps, domain]);

  const toggleMcp = (id: string) => {
    setSelectedMcpIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const domainColor =
    domain === 'WORK'
      ? t.yellow
      : domain === 'EXTRAS'
        ? t.purple
        : t.cyan;

  // Mirrors the hub's branch naming; the session id is only assigned on create.
  const worktreeName = `wt/sess-…-${(selectedProject?.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')}`;
  const { primaryLead, secondaryLead, chosenLead, selectedLead, notice } =
    newSessionLead(routing, providers, domain, lead, remote);

  const canCreate = !!domain && !!selectedLead && !(remote && selectedLead.provider === 'codex');
  const submit = () => {
    if (busy || !canCreate) return;
    const location = directoryMode && checked ? { machineId, directory: path, expectedDomain: checked.domain }
      : selectedProject ? { projectId: selectedProject.id, worktree } : null;
    if (!location) return;
    const connections = selectedMcpIds.filter(id => eligibleMcps.some(conn => conn.id === id));
    onCreate({
      ...location,
      description: description.trim(),
      lead: chosenLead,
      mcpConnections: connections.length > 0 ? connections : undefined,
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  const noWorkspaceToggleLabel = directoryMode
    ? projects.length
      ? 'No workspace mode active — switch to project mode'
      : 'No workspace mode active (no projects available)'
    : 'Switch to no workspace mode (run in any directory)';

  if (browsing) return (
    <Modal onClose={() => setBrowsing(false)} labelledBy="niu-new-session-modal-title">
      <DirectoryBrowser machineId={machineId} initialPath={checked?.path || '~'} t={t}
        onBack={() => setBrowsing(false)} onSelect={value => { setPath(value); setBrowsing(false); }} />
    </Modal>
  );

  return (
    <Modal onClose={busy ? () => {} : onCancel} labelledBy="niu-new-session-modal-title">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto rounded-xl p-5 space-y-4 font-mono text-xs shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h2
              id="niu-new-session-modal-title"
              className="font-semibold text-sm truncate"
              style={{ color: t.textPrimary }}
            >
              New Session
            </h2>
            {domain && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                style={{
                  backgroundColor: `${domainColor}22`,
                  color: domainColor,
                  border: `1px solid ${domainColor}44`,
                }}
              >
                {domain}
              </span>
            )}
            {directoryMode && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                style={{
                  backgroundColor: `${t.cyan}22`,
                  color: t.cyan,
                  border: `1px solid ${t.cyan}44`,
                }}
              >
                No workspace
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close new session dialog"
            className="p-1 rounded-md niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {directoryMode && (
          <div className="space-y-2 break-all" style={{ color: t.textSecondary }}>
            <label className="block">Machine
              <select className="block w-full rounded-lg p-2 mt-1" style={{ background: t.bgMain, color: t.textPrimary }}
                value={machineId} disabled={busy} onChange={e => { setMachineId(e.target.value); setPath(''); }}>
                {!machine && <option value={machineId}>Select a machine</option>}
                {machines.map(m => <option key={m.id} value={m.id}>{m.name} ({m.type === 'local' ? 'hub · online'
                  : 'SSH · ' + (machineStatus[m.id] ? machineStatus[m.id].online ? 'online' : 'offline' : 'unknown')})</option>)}
              </select>
            </label>
            <label htmlFor="session-directory" className="block">Directory</label>
            <div className="flex gap-2">
              <input id="session-directory" className="min-w-0 flex-1 rounded-lg p-2" style={{ background: t.bgMain, color: t.textPrimary }}
                placeholder="/absolute/path or ~/folder" disabled={busy || !machine} value={path} onChange={e => setPath(e.target.value)} />
              <button type="button" disabled={busy || !machine} style={{ color: t.cyan }} onClick={() => setBrowsing(true)}>Browse…</button>
            </div>
            {!!recent.length && <div className="flex flex-wrap gap-2">Recent
              {recent.map(value => <button type="button" key={value} disabled={busy} title={value}
                className="max-w-full truncate hover:underline" style={{ color: t.cyan }} onClick={() => setPath(value)}>{value}</button>)}
            </div>}
            <div aria-live="polite">
              {path && !check && 'Checking directory…'}
              {check?.error && <span style={{ color: t.red }}>{check.error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry</button></span>}
              {checked && <>
                <p className="whitespace-pre-wrap">{checked.path}</p>
                <p style={{ color: domainColor }}>{checked.domain} · {checked.reason} {checked.warning}</p>
                {matchingProject && <button type="button" disabled={busy} style={{ color: t.cyan }}
                  onClick={() => { setProjectId(matchingProject.id); setDirectoryMode(false); }}>Use project {matchingProject.name} instead</button>}
              </>}
            </div>
            <p>No automatic wiki or memory entries. {remote ? 'Agents run on the hub and work in this directory over SSH.' : 'Runs directly in this directory.'}</p>
            {remote && <p style={{ color: t.yellow }}>Codex is unavailable for SSH directory sessions. Choose another lead.</p>}
          </div>
        )}
        {!directoryMode && projects.length > 0 && (
          <div className="space-y-1.5">
            <label
              htmlFor="niu-new-session-project"
              className="block text-[11px] font-semibold"
              style={{ color: t.textSecondary }}
            >
              Project
            </label>
            <select
              id="niu-new-session-project"
              value={selectedProject?.id || ''}
              disabled={busy}
              onChange={(e) => setProjectId(e.target.value)}
              className="w-full rounded-lg px-2.5 py-2 disabled:opacity-50"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.border}`,
                color: t.textPrimary,
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  [{p.domain}] {p.name} ({p.host})
                </option>
              ))}
            </select>
          </div>
        )}

        <div role="tablist" aria-label="New session settings" className="flex gap-1" style={{ borderBottom: `1px solid ${t.border}` }}>
          {(['session', 'mcp'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              disabled={id === 'mcp' && !domain}
              id={`niu-new-session-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`niu-new-session-panel-${id}`}
              onClick={() => setTab(id)}
              className="px-3 py-1.5 -mb-px text-[11px] font-semibold inline-flex items-center gap-1.5"
              style={{
                color: tab === id ? t.textPrimary : t.textMuted,
                borderBottom: `2px solid ${tab === id ? t.blue : 'transparent'}`,
              }}
            >
              {id === 'mcp' && <Plug className="w-3 h-3 shrink-0" />}
              {id === 'mcp' ? 'MCP' : 'Session'}
              {id === 'mcp' && domain && selectedMcpIds.length > 0 && (
                <span
                  className="px-1.5 rounded text-[10px]"
                  style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
                >
                  {selectedMcpIds.length}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Both panels share one cell, so the Session panel sets the height for both tabs. */}
        <div className="grid">
        <div
          role="tabpanel"
          id="niu-new-session-panel-session"
          aria-labelledby="niu-new-session-tab-session"
          className={`col-start-1 row-start-1 min-w-0 space-y-4 ${tab === 'session' ? '' : 'invisible'}`}
        >
        {/* Session Details summary */}
        {domain && (
          <div
            className="rounded-lg p-3 space-y-2 text-[11px]"
            style={{
              backgroundColor: t.bgMain,
              border: `1px solid ${t.borderSubtle}`,
            }}
          >
            <div
              className="text-[10px] font-semibold uppercase tracking-wider"
              style={{ color: t.textMuted }}
            >
              Session Details
            </div>

            <div className="grid grid-cols-[110px_1fr] gap-y-1.5 gap-x-2 items-center">
              {selectedProject && <>
              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <FolderGit2 className="w-3 h-3 shrink-0" />
                Workspace
              </span>
              <span
                className="truncate"
                style={{ color: t.textPrimary }}
                title={selectedProject.path}
              >
                {selectedProject.path}
              </span>

              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Server className="w-3 h-3 shrink-0" />
                Host
              </span>
              <span style={{ color: t.textPrimary }}>
                {selectedProject.host}{' '}
                <span style={{ color: t.textMuted }}>({selectedProject.type})</span>
                {selectedProject.type === 'ssh' && (
                  <span className="block mt-1" style={{ color: t.textSecondary }}>
                    Agents run on midgard and work over SSH. The remote folder must be reachable at launch.
                    {worktree && ' If Git cannot create the remote worktree, session creation stops.'}
                    {selectedLead?.provider === 'codex' && ' Codex may ask for SSH approval.'}
                  </span>
                )}
              </span>

              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <GitBranch className="w-3 h-3 shrink-0" />
                Worktree
              </span>
              <div className="flex items-center justify-between gap-2">
                <span
                  className="truncate"
                  style={{ color: worktree ? t.green : t.textSecondary }}
                >
                  {worktree ? worktreeName : 'Direct project directory'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={worktree}
                  aria-label="Worktree"
                  disabled={busy}
                  onClick={() => setWorktree((w) => !w)}
                  className={`w-12 h-5 rounded-full p-0.5 flex items-center shrink-0 transition-colors disabled:opacity-40 ${
                    worktree ? 'flex-row-reverse' : ''
                  }`}
                  style={{ backgroundColor: worktree ? t.green : t.bgElevated }}
                >
                  <span className="w-4 h-4 rounded-full bg-white shadow-sm shrink-0" />
                  <span
                    className="flex-1 text-center text-[9px] font-bold leading-none"
                    style={{ color: worktree ? t.bgMain : t.textSecondary }}
                  >
                    {worktree ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>

              </>}
              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Bot className="w-3 h-3 shrink-0" />
                Main Lead
              </span>
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="truncate" style={{ color: t.textPrimary }}>
                  {selectedLead?.provider ?? 'Choose provider'}
                </span>
                <LeadModelSelector
                  domain={domain}
                  currentProvider={selectedLead?.provider ?? ''}
                  currentModel={selectedLead?.model ?? 'Select lead'}
                  primaryLead={primaryLead}
                  secondaryLead={secondaryLead}
                  remoteDirectory={remote}
                  providers={providers}
                  onSelect={(provider, model) => setLead({ provider, model })}
                  placement="bottom"
                  disabled={busy}
                  t={t}
                />
              </div>
              {notice && <span className="col-span-2" style={{ color: t.yellow }}>{notice}</span>}

              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Shield className="w-3 h-3 shrink-0" />
                Policy
              </span>
              <span style={{ color: t.textSecondary }}>
                {selectedProject && <>VCS: {selectedProject.vcs} · </>}
                {domain !== 'WORK'
                  ? 'Personal MCPs allowed'
                  : 'WORK domain isolated'}
              </span>
            </div>
          </div>
        )}

        {/* Optional Brief Description */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="niu-new-session-description"
              className="block text-[11px] font-semibold"
              style={{ color: t.textSecondary }}
            >
              Brief Description{' '}
              <span className="font-normal" style={{ color: t.textMuted }}>
                (optional)
              </span>
            </label>
            <span className="text-[10px]" style={{ color: t.textMuted }}>
              Ctrl+Enter to create
            </span>
          </div>
          <textarea
            id="niu-new-session-description"
            autoFocus={!directoryMode}
            rows={4}
            disabled={busy}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="What will this session be about? (e.g. Fix auth token refresh, refactor sidebar layout...)"
            className="w-full rounded-lg px-3 py-2.5 text-sm leading-relaxed font-sans resize-y disabled:opacity-50 niu-composer-textarea"
            style={{
              backgroundColor: t.bgMain,
              border: `1px solid ${t.border}`,
              color: t.textPrimary,
            }}
          />
        </div>

        </div>

        <div
          role="tabpanel"
          id="niu-new-session-panel-mcp"
          aria-labelledby="niu-new-session-tab-mcp"
          className={`col-start-1 row-start-1 min-w-0 relative ${tab === 'mcp' ? '' : 'invisible'}`}
        >
          {/* Out of flow, so a long list scrolls instead of growing the modal. */}
          <div className="absolute inset-0 flex flex-col">
        {/* Optional MCP Connections */}
        {domain && (
          <div className="flex-1 min-h-0 flex flex-col gap-1.5">
            <p className="text-[10px]" style={{ color: t.textMuted }}>
              Optional. None are selected by default.
            </p>
            {eligibleMcps.length === 0 ? (
              <div
                className="rounded-lg px-3 py-2 text-[11px]"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.borderSubtle}`,
                  color: t.textMuted,
                }}
              >
                No enabled MCP connections available for {domain}.
              </div>
            ) : (
              <div
                role="group"
                aria-label="MCP Connections"
                className="rounded-lg p-1.5 space-y-1 min-h-0 overflow-y-auto"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.border}`,
                }}
              >
                {eligibleMcps.map((conn) => {
                  const checked = selectedMcpIds.includes(conn.id);
                  return (
                    <label
                      key={conn.id}
                      className={`flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer transition-colors ${
                        busy ? 'opacity-50 pointer-events-none' : 'niu-hover-surface'
                      }`}
                      style={{
                        backgroundColor: checked ? `${t.blue}18` : 'transparent',
                        border: `1px solid ${checked ? `${t.blue}55` : 'transparent'}`,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() => toggleMcp(conn.id)}
                        className="mt-0.5 accent-current shrink-0"
                        style={{ color: t.blue }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-[11px]" style={{ color: t.textPrimary }}>
                            {conn.name}
                          </span>
                          <span
                            className="px-1 py-0.2 rounded text-[9.5px] uppercase"
                            style={{
                              backgroundColor: t.bgElevated,
                              color: t.textMuted,
                              border: `1px solid ${t.borderSubtle}`,
                            }}
                          >
                            {conn.transport}
                          </span>
                          {typeof conn.tokenEstimate === 'number' && (
                            <span
                              className="px-1 py-0.2 rounded text-[9.5px]"
                              style={{
                                backgroundColor: `${t.cyan}18`,
                                color: t.cyan,
                              }}
                              title="Approximate schema token cost"
                            >
                              ~{conn.tokenEstimate.toLocaleString()} tok
                            </span>
                          )}
                        </div>
                        {conn.description && (
                          <div className="text-[10.5px] truncate" style={{ color: t.textMuted }}>
                            {conn.description}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
          </div>
        </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg px-2.5 py-2 flex items-start gap-2 text-[11px]"
            style={{
              backgroundColor: `${t.red}18`,
              border: `1px solid ${t.red}55`,
              color: t.red,
            }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span role="alert" className="min-w-0 break-words">{error}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            aria-pressed={directoryMode}
            aria-label={noWorkspaceToggleLabel}
            title={noWorkspaceToggleLabel}
            disabled={busy || (directoryMode && !projects.length)}
            onClick={() => setDirectoryMode((m) => !m)}
            className="inline-flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 rounded-lg shrink-0 transition-colors niu-hover-surface disabled:opacity-40"
            style={{
              backgroundColor: directoryMode ? `${t.cyan}22` : 'transparent',
              border: `1px solid ${directoryMode ? `${t.cyan}66` : t.border}`,
              color: directoryMode ? t.cyan : t.textSecondary,
            }}
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="px-3 py-1.5 rounded-lg niu-hover-surface disabled:opacity-40"
              style={{ color: t.textSecondary }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !canCreate}
              className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              {busy ? 'Creating...' : 'Create Session'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
