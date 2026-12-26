import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Lock,
  Plug,
  Plus,
  X,
} from 'lucide-react';
import { hubFetch } from '../api';
import {
  formatMcpError,
  isConnectionAllowedInDomain,
  isPairedBrowserError,
} from '../lib/mcpConnections';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import type {
  DomainName,
  McpServerConfig,
  SessionMcpRequest,
  SessionMcpState,
} from '../types';
import { Modal } from './Modal';

function requesterLabel(req: SessionMcpRequest): string {
  if (req.source === 'user') return 'you';
  if (req.source === 'skill') {
    const slug = req.requested_by.startsWith('/') ? req.requested_by : `/${req.requested_by}`;
    return `skill ${slug}`;
  }
  return `lead ${req.requested_by}`;
}

export interface SessionMcpBarProps {
  sessionId: string;
  domain: DomainName;
  state: SessionMcpState;
  mcpServers: McpServerConfig[];
  onStateChange: (next: SessionMcpState) => void;
  onRefresh: () => Promise<void>;
  notify: (message: string, kind?: 'info' | 'success' | 'error') => void;
  t: ThemeTokens;
  /** Show only what needs a response: pending requests and errors. */
  pendingOnly?: boolean;
}

export function SessionMcpBar({
  sessionId,
  domain,
  state,
  mcpServers,
  onStateChange,
  onRefresh,
  notify,
  t,
  pendingOnly = false,
}: SessionMcpBarProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; pairing: boolean } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addConnId, setAddConnId] = useState('');
  const [addReason, setAddReason] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<{ message: string; pairing: boolean } | null>(null);

  const byId = useMemo(() => new Map(mcpServers.map((m) => [m.id, m])), [mcpServers]);
  const pendingConnIds = useMemo(
    () => new Set(state.pending.map((r) => r.connection_id)),
    [state.pending]
  );

  const addableConnections = useMemo(
    () =>
      mcpServers.filter(
        (c) =>
          isConnectionAllowedInDomain(c, domain) &&
          !state.selected.includes(c.id) &&
          !pendingConnIds.has(c.id)
      ),
    [mcpServers, domain, state.selected, pendingConnIds]
  );

  const openAddModal = () => {
    setAddError(null);
    setAddReason('');
    setAddConnId(addableConnections[0]?.id ?? '');
    setAddOpen(true);
  };

  const handleRemove = async (connectionId: string) => {
    if (busyKey) return;
    setBusyKey(`remove:${connectionId}`);
    setError(null);
    try {
      const next = await hubFetch<SessionMcpState>(
        `/api/sessions/${encodeURIComponent(sessionId)}/mcps/${encodeURIComponent(connectionId)}`,
        { method: 'DELETE' }
      );
      onStateChange(next);
      const name = byId.get(connectionId)?.name ?? connectionId;
      notify(`Removed ${name} from session`, 'info');
    } catch (err) {
      const message = formatMcpError(err, 'session');
      setError({ message, pairing: isPairedBrowserError(err) });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDecide = async (req: SessionMcpRequest, decision: 'confirm' | 'decline') => {
    if (busyKey) return;
    setBusyKey(`decide:${req.id}`);
    setError(null);
    try {
      const next = await hubFetch<SessionMcpState>(
        `/api/sessions/${encodeURIComponent(sessionId)}/mcps/requests/${encodeURIComponent(req.id)}`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        }
      );
      onStateChange(next);
      const name = byId.get(req.connection_id)?.name ?? req.connection_id;
      notify(
        decision === 'confirm' ? `Added ${name} to session` : `Declined ${name}`,
        decision === 'confirm' ? 'success' : 'info'
      );
    } catch (err) {
      const message = formatMcpError(err, 'session');
      setError({ message, pairing: isPairedBrowserError(err) });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRequestAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = addConnId || addableConnections[0]?.id;
    if (!targetId || addBusy) return;
    setAddBusy(true);
    setAddError(null);
    try {
      await hubFetch<{ request?: SessionMcpRequest }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/mcps/requests`,
        {
          method: 'POST',
          body: JSON.stringify({
            connectionId: targetId,
            source: 'user',
            reason: addReason.trim(),
          }),
        }
      );
      setAddOpen(false);
      setAddReason('');
      await onRefresh();
    } catch (err) {
      const message = formatMcpError(err, 'session');
      setAddError({ message, pairing: isPairedBrowserError(err) });
    } finally {
      setAddBusy(false);
    }
  };

  if (pendingOnly && state.pending.length === 0 && !error) return null;

  return (
    <div
      className="shrink-0 font-mono text-[11px]"
      style={{
        backgroundColor: t.bgChrome,
        borderBottom: `1px solid ${t.borderSubtle}`,
      }}
    >
      {/* Connection chips + Add connection */}
      {!pendingOnly && <div className="px-3 py-1.5 flex items-center flex-wrap gap-1.5">
        <span
          className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider shrink-0 mr-0.5"
          style={{ color: t.textMuted }}
        >
          <Plug className="w-3 h-3" />
          MCP
        </span>

        {state.selected.length === 0 ? (
          <span className="text-[10.5px]" style={{ color: t.textMuted }}>
            None
          </span>
        ) : (
          state.selected.map((id) => {
            const conn = byId.get(id);
            const label = conn?.name ?? id;
            const disabledOrBlocked = conn ? !isConnectionAllowedInDomain(conn, domain) : false;
            const removing = busyKey === `remove:${id}`;
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px]"
                style={{
                  backgroundColor: disabledOrBlocked ? `${t.yellow}18` : t.bgMain,
                  border: `1px solid ${disabledOrBlocked ? `${t.yellow}55` : t.border}`,
                  color: disabledOrBlocked ? t.yellow : t.textPrimary,
                }}
                title={
                  disabledOrBlocked
                    ? `${label} is currently disabled or not allowed in ${domain}`
                    : conn?.description || label
                }
              >
                <span className="truncate max-w-[160px]">{label}</span>
                {disabledOrBlocked && (
                  <span className="text-[9.5px] opacity-80">(inactive)</span>
                )}
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleRemove(id)}
                  aria-label={`Remove ${label} from session`}
                  title={`Remove ${label}`}
                  className="ml-0.5 rounded p-0.5 niu-hover-surface disabled:opacity-40"
                  style={{ color: t.textSecondary }}
                >
                  {removing ? (
                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  ) : (
                    <X className="w-2.5 h-2.5" />
                  )}
                </button>
              </span>
            );
          })
        )}

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium niu-hover-surface"
          style={{
            backgroundColor: `${t.blue}18`,
            color: t.blue,
            border: `1px solid ${t.blue}44`,
          }}
        >
          <Plus className="w-3 h-3" />
          Add connection
        </button>
      </div>}

      {/* Pending requests */}
      {state.pending.length > 0 && (
        <div
          className="px-3 py-1.5 space-y-1.5"
          style={{
            backgroundColor: `${t.yellow}10`,
            borderTop: `1px solid ${t.yellow}33`,
          }}
        >
          {state.pending.map((req) => {
            const conn = byId.get(req.connection_id);
            const name = conn?.name ?? req.connection_id;
            const deciding = busyKey === `decide:${req.id}`;
            return (
              <div
                key={req.id}
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.yellow}55`,
                }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold" style={{ color: t.textPrimary }}>
                      Add {name} to this session?
                    </span>
                    <span className="text-[10.5px]" style={{ color: t.textSecondary }}>
                      Requested by {requesterLabel(req)}
                      {req.reason ? `: ${req.reason}` : ''}
                    </span>
                  </div>
                  {conn?.description && (
                    <div className="text-[10px] truncate" style={{ color: t.textMuted }}>
                      {conn.description}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleDecide(req, 'decline')}
                    className="px-2 py-1 rounded-md text-[10.5px] font-medium niu-hover-surface disabled:opacity-40"
                    style={{
                      backgroundColor: t.bgElevated,
                      color: t.textSecondary,
                      border: `1px solid ${t.border}`,
                    }}
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleDecide(req, 'confirm')}
                    className="px-2.5 py-1 rounded-md text-[10.5px] font-semibold inline-flex items-center gap-1 disabled:opacity-40"
                    style={{
                      backgroundColor: `${t.green}24`,
                      color: t.green,
                      border: `1px solid ${t.green}55`,
                    }}
                  >
                    {deciding ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Check className="w-3 h-3" />
                    )}
                    Confirm
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Error banner (including paired-browser required messages) */}
      {error && (
        <div
          role="alert"
          className="px-3 py-1.5 flex items-start justify-between gap-2 text-[11px]"
          style={{
            backgroundColor: `${t.red}14`,
            borderTop: `1px solid ${t.red}44`,
            color: t.red,
          }}
        >
          <div className="flex items-start gap-1.5 min-w-0">
            {error.pairing ? (
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span className="break-words">{error.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss MCP error"
            className="p-0.5 rounded niu-hover-surface shrink-0"
            style={{ color: t.textSecondary }}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Add connection request modal */}
      {addOpen && (
        <Modal
          onClose={addBusy ? () => {} : () => setAddOpen(false)}
          labelledBy="niu-add-session-mcp-title"
        >
          <form
            onSubmit={handleRequestAdd}
            className="w-full max-w-md rounded-xl p-4 space-y-3 font-mono text-xs shadow-2xl"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Plug className="w-3.5 h-3.5 shrink-0" style={{ color: t.blue }} />
                <h2
                  id="niu-add-session-mcp-title"
                  className="font-semibold text-sm truncate"
                  style={{ color: t.textPrimary }}
                >
                  Add MCP Connection
                </h2>
              </div>
              <button
                type="button"
                disabled={addBusy}
                onClick={() => setAddOpen(false)}
                aria-label="Close add connection dialog"
                className="p-1 rounded-md niu-hover-surface disabled:opacity-40"
                style={{ color: t.textSecondary }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {addableConnections.length === 0 ? (
              <div
                className="rounded-lg p-3 text-[11px]"
                style={{
                  backgroundColor: t.bgMain,
                  border: `1px solid ${t.borderSubtle}`,
                  color: t.textMuted,
                }}
              >
                No additional enabled MCP connections are available for {domain}. Manage connections
                in Settings → MCP Connections.
              </div>
            ) : (
              <>
                <p className="text-[11px]" style={{ color: t.textSecondary }}>
                  Requesting a connection opens a confirmation prompt for this session. Running
                  agents can use it immediately once confirmed, without restarting.
                </p>

                <div className="space-y-1">
                  <label
                    htmlFor="niu-add-mcp-select"
                    className="block text-[11px] font-semibold"
                    style={{ color: t.textSecondary }}
                  >
                    Connection
                  </label>
                  <select
                    id="niu-add-mcp-select"
                    value={addConnId || addableConnections[0]?.id || ''}
                    disabled={addBusy}
                    onChange={(e) => setAddConnId(e.target.value)}
                    className="w-full rounded-lg px-2.5 py-2 disabled:opacity-50"
                    style={{
                      backgroundColor: t.bgMain,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                    }}
                  >
                    {addableConnections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.transport})
                        {typeof c.tokenEstimate === 'number'
                          ? ` · ~${c.tokenEstimate.toLocaleString()} tok`
                          : ''}
                      </option>
                    ))}
                  </select>
                  {(() => {
                    const chosen = addableConnections.find(
                      (c) => c.id === (addConnId || addableConnections[0]?.id)
                    );
                    return chosen?.description ? (
                      <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                        {chosen.description}
                      </div>
                    ) : null;
                  })()}
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="niu-add-mcp-reason"
                    className="block text-[11px] font-semibold"
                    style={{ color: t.textSecondary }}
                  >
                    Reason{' '}
                    <span className="font-normal" style={{ color: t.textMuted }}>
                      (optional)
                    </span>
                  </label>
                  <input
                    id="niu-add-mcp-reason"
                    type="text"
                    disabled={addBusy}
                    value={addReason}
                    onChange={(e) => setAddReason(e.target.value)}
                    placeholder="Why this session needs this connection"
                    className="w-full rounded-lg px-2.5 py-1.5 niu-composer-textarea disabled:opacity-50"
                    style={{
                      backgroundColor: t.bgMain,
                      border: `1px solid ${t.border}`,
                      color: t.textPrimary,
                    }}
                  />
                </div>
              </>
            )}

            {addError && (
              <div
                role="alert"
                className="rounded-lg px-2.5 py-2 flex items-start gap-2 text-[11px]"
                style={{
                  backgroundColor: `${t.red}18`,
                  border: `1px solid ${t.red}55`,
                  color: t.red,
                }}
              >
                {addError.pairing ? (
                  <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <span className="break-words">{addError.message}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={addBusy}
                onClick={() => setAddOpen(false)}
                className="px-3 py-1.5 rounded-lg niu-hover-surface disabled:opacity-40"
                style={{ color: t.textSecondary }}
              >
                Cancel
              </button>
              {addableConnections.length > 0 && (
                <button
                  type="submit"
                  disabled={addBusy || !(addConnId || addableConnections[0]?.id)}
                  className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
                >
                  {addBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Request connection
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

export interface SkillMcpConfirmModalProps {
  skillSlug: string;
  requests: SessionMcpRequest[];
  missingIds: string[];
  requestIds?: string[];
  mcpServers: McpServerConfig[];
  busy: boolean;
  error: { message: string; pairing: boolean } | null;
  onConfirm: () => void;
  onDecline: () => void;
  onDismiss: () => void;
  t: ThemeTokens;
}

export function SkillMcpConfirmModal({
  skillSlug,
  requests,
  missingIds,
  requestIds = [],
  mcpServers,
  busy,
  error,
  onConfirm,
  onDecline,
  onDismiss,
  t,
}: SkillMcpConfirmModalProps) {
  const byId = useMemo(() => new Map(mcpServers.map((m) => [m.id, m])), [mcpServers]);
  const displaySlug = skillSlug.startsWith('/') ? skillSlug : `/${skillSlug}`;
  const items = requests.length > 0
    ? requests.map((req) => ({
        id: req.connection_id,
        name: byId.get(req.connection_id)?.name ?? req.connection_id,
        transport: byId.get(req.connection_id)?.transport,
        description: byId.get(req.connection_id)?.description,
        reason: req.reason,
      }))
    : missingIds.map((id) => ({
        id,
        name: byId.get(id)?.name ?? id,
        transport: byId.get(id)?.transport,
        description: byId.get(id)?.description,
        reason: `Required by ${displaySlug}`,
      }));

  return (
    <Modal
      onClose={busy ? () => {} : onDismiss}
      labelledBy="niu-skill-mcp-confirm-title"
    >
      <div
        className="w-full max-w-md rounded-xl p-5 space-y-3.5 font-mono text-xs shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Plug className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
            <h2
              id="niu-skill-mcp-confirm-title"
              className="font-semibold text-sm truncate"
              style={{ color: t.textPrimary }}
            >
              Confirm MCP Connection for {displaySlug}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onDismiss}
            aria-label="Close skill MCP confirmation dialog"
            className="p-1 rounded-md niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[11.5px] leading-relaxed" style={{ color: t.textSecondary }}>
          Add{' '}
          <strong style={{ color: t.textPrimary }}>
            {items.map((item) => item.name).join(', ')}
          </strong>{' '}
          to this session? Requested by skill {displaySlug}. Confirming adds the connection without
          restarting agents and retries the skill.
        </p>

        <div className="space-y-1.5">
          {items.map((item) => (
            <div
              key={item.id}
              className="rounded-lg px-3 py-2 space-y-0.5"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.border}`,
              }}
            >
              <div className="flex items-center gap-1.5">
                <span className="font-semibold" style={{ color: t.textPrimary }}>
                  {item.name}
                </span>
                {item.transport && (
                  <span
                    className="px-1 py-0.2 rounded text-[9.5px] uppercase"
                    style={{
                      backgroundColor: t.bgElevated,
                      color: t.textMuted,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                  >
                    {item.transport}
                  </span>
                )}
              </div>
              {item.description && (
                <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                  {item.description}
                </div>
              )}
              {item.reason && (
                <div className="text-[10.5px]" style={{ color: t.textSecondary }}>
                  {item.reason}
                </div>
              )}
            </div>
          ))}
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
            {error.pairing ? (
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span className="break-words">{error.message}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onDecline}
            className="px-3 py-1.5 rounded-lg font-medium niu-hover-surface disabled:opacity-40"
            style={{
              backgroundColor: t.bgElevated,
              color: t.textSecondary,
              border: `1px solid ${t.border}`,
            }}
          >
            Decline
          </button>
          <button
            type="button"
            disabled={busy || (requests.length === 0 && requestIds.length === 0)}
            onClick={onConfirm}
            className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: t.green, color: t.bgMain }}
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            Confirm &amp; retry skill
          </button>
        </div>
      </div>
    </Modal>
  );
}
