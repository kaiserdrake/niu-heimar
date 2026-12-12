import { AlertCircle, Loader2, Play, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { RoutingConfig } from '../types';
import { Modal } from './Modal';

export interface SpawnModalProps {
  routing: RoutingConfig | null;
  role: string;
  onRoleChange: (role: string) => void;
  task: string;
  onTaskChange: (task: string) => void;
  onCancel: () => void;
  onSpawn: () => void;
  busy?: boolean;
  error?: string | null;
  t: ThemeTokens;
}

export function SpawnModal({
  routing,
  role,
  onRoleChange,
  task,
  onTaskChange,
  onCancel,
  onSpawn,
  busy = false,
  error = null,
  t,
}: SpawnModalProps) {
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    onSpawn();
  };

  return (
    <Modal onClose={busy ? () => {} : onCancel} labelledBy="niu-spawn-modal-title">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl p-4 space-y-3.5 font-mono text-xs shadow-2xl"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="niu-spawn-modal-title" className="font-semibold text-sm" style={{ color: t.textPrimary }}>
            Spawn Routed Sub-Agent (hc run)
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close spawn dialog"
            className="p-1 rounded-md niu-hover-surface disabled:opacity-40"
            style={{ color: t.textSecondary }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="niu-spawn-role" className="block text-[11px] font-semibold" style={{ color: t.textSecondary }}>
            Agent Role &amp; Route
          </label>
          <select
            id="niu-spawn-role"
            value={role}
            disabled={busy}
            onChange={(e) => onRoleChange(e.target.value)}
            className="w-full rounded-lg px-2.5 py-2 outline-none disabled:opacity-50"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          >
            {routing
              ? Object.entries(routing.roles).map(([rk, rule]) => (
                  <option key={rk} value={rk}>
                    {rk} → {rule.default.provider}/{rule.default.model}
                  </option>
                ))
              : ['lead-orchestrator', 'ui-design', 'implementer-complex', 'implementer-medium', 'implementer-low', 'reviewer', 'tester', 'doc-writer'].map((rk) => (
                  <option key={rk} value={rk}>
                    {rk}
                  </option>
                ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="niu-spawn-task" className="block text-[11px] font-semibold" style={{ color: t.textSecondary }}>
            Task Description
          </label>
          <input
            id="niu-spawn-task"
            autoFocus
            disabled={busy}
            value={task}
            onChange={(e) => onTaskChange(e.target.value)}
            placeholder="Describe what this worker should do..."
            className="w-full rounded-lg px-2.5 py-2 outline-none disabled:opacity-50 niu-composer-textarea"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg px-2.5 py-2 flex items-start gap-2 text-[11px]"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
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
            disabled={busy}
            className="px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: '#fff' }}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3 h-3" />}
            {busy ? 'Spawning...' : 'Spawn'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
