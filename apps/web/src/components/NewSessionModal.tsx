import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  FolderGit2,
  GitBranch,
  Loader2,
  Plug,
  Plus,
  Server,
  Shield,
  X,
} from 'lucide-react';
import type { ThemeTokens } from '../theme';
import { isConnectionAllowedInDomain } from '../lib/mcpConnections';
import { resolveLeadTargets } from '../lib/providers';
import type { McpServerConfig, ProjectConfig, ProviderEntry, RouteTarget, RoutingConfig } from '../types';
import { LeadModelSelector } from './LeadModelSelector';
import { Modal } from './Modal';

export interface NewSessionPayload {
  projectId: string;
  description: string;
  worktree: boolean;
  /** Omitted when the user keeps the default Lead. */
  lead?: RouteTarget;
  /** Enabled, domain-allowed MCP connections selected for the session (empty by default). */
  mcpConnections?: string[];
}

export interface NewSessionModalProps {
  projects: ProjectConfig[];
  initialProjectId: string;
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

  const selectedProject =
    projects.find((p) => p.id === projectId) || projects[0] || null;

  const eligibleMcps = useMemo(() => {
    if (!selectedProject) return [];
    return mcpServers.filter((conn) => isConnectionAllowedInDomain(conn, selectedProject.domain));
  }, [mcpServers, selectedProject]);

  useEffect(() => {
    const allowedIds = new Set(eligibleMcps.map((c) => c.id));
    setSelectedMcpIds((prev) => {
      const next = prev.filter((id) => allowedIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [eligibleMcps]);

  const toggleMcp = (id: string) => {
    setSelectedMcpIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const domainColor =
    selectedProject?.domain === 'WORK'
      ? t.yellow
      : selectedProject?.domain === 'EXTRAS'
        ? t.purple
        : t.cyan;

  // Mirrors the hub's branch naming; the session id is only assigned on create.
  const worktreeName = `wt/sess-…-${(selectedProject?.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')}`;
  const { primaryLead, secondaryLead } = resolveLeadTargets(routing);
  const selectedLead = lead || primaryLead;

  const submit = () => {
    if (busy || !selectedProject) return;
    onCreate({
      projectId: selectedProject.id,
      description: description.trim(),
      worktree,
      lead: lead || undefined,
      mcpConnections: selectedMcpIds.length > 0 ? selectedMcpIds : undefined,
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  return (
    <Modal onClose={busy ? () => {} : onCancel} labelledBy="niu-new-session-modal-title">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl rounded-xl p-5 space-y-4 font-mono text-xs shadow-2xl"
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
            {selectedProject && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                style={{
                  backgroundColor: `${domainColor}22`,
                  color: domainColor,
                  border: `1px solid ${domainColor}44`,
                }}
              >
                {selectedProject.domain}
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

        {/* Project selector */}
        {projects.length > 0 && (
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
              className="w-full rounded-lg px-2.5 py-2 outline-none disabled:opacity-50"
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
              {id === 'mcp' && selectedMcpIds.length > 0 && (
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
        {selectedProject && (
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

              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Bot className="w-3 h-3 shrink-0" />
                Main Lead
              </span>
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="truncate" style={{ color: t.textPrimary }}>
                  {selectedLead.provider}
                </span>
                <LeadModelSelector
                  currentProvider={selectedLead.provider}
                  currentModel={selectedLead.model}
                  primaryLead={primaryLead}
                  secondaryLead={secondaryLead}
                  providers={providers}
                  onSelect={(provider, model) => setLead({ provider, model })}
                  placement="bottom"
                  disabled={busy}
                  t={t}
                />
              </div>

              <span className="flex items-center gap-1.5" style={{ color: t.textMuted }}>
                <Shield className="w-3 h-3 shrink-0" />
                Policy
              </span>
              <span style={{ color: t.textSecondary }}>
                VCS: {selectedProject.vcs} ·{' '}
                {selectedProject.allowPersonalMcps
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
            autoFocus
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
            className="w-full rounded-lg px-3 py-2.5 text-sm leading-relaxed font-sans outline-none resize-y disabled:opacity-50 niu-composer-textarea"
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
        {selectedProject && (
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
                No enabled MCP connections available for {selectedProject.domain}.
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
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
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
            disabled={busy || !selectedProject}
            className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: '#fff' }}
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
            {busy ? 'Creating...' : 'Create Session'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
