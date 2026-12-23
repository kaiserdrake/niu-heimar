import { useEffect, useState } from 'react';
import { AlertCircle, Check, Folder, Loader2, Monitor, Plus, Server, X } from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { DomainName, ProjectConfig, WorkspaceMachine } from '../types';

interface AvailableProjectItem {
  domain: DomainName;
  name: string;
  path: string;
  enabled: boolean;
  isCustom?: boolean;
}

export function MachineProjectsModal({
  machine,
  onClose,
  onSaved,
  t,
}: {
  machine: WorkspaceMachine;
  onClose: () => void;
  onSaved: (machines: WorkspaceMachine[], projects: ProjectConfig[]) => void;
  t: ThemeTokens;
}) {
  const [items, setItems] = useState<AvailableProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [customDomain, setCustomDomain] = useState<DomainName>('PERSONAL');
  const [customPath, setCustomPath] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProbeError(null);
    void hubFetch<{
      items: AvailableProjectItem[];
      probeError?: string;
    }>(`/api/workspaces/machines/${encodeURIComponent(machine.id)}/available-projects`)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items || []);
        if (res.probeError) setProbeError(res.probeError);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [machine.id]);

  const toggleItem = (pathToToggle: string) => {
    setItems((prev) =>
      prev.map((item) => (item.path === pathToToggle ? { ...item, enabled: !item.enabled } : item))
    );
  };

  const handleAddCustom = () => {
    const clean = customPath.trim();
    if (!clean) return;
    if (items.some((i) => i.path === clean)) {
      setItems((prev) => prev.map((i) => (i.path === clean ? { ...i, enabled: true } : i)));
      setCustomPath('');
      return;
    }
    const inferredName = clean.replace(/\/+$/, '').split('/').pop() || 'project';
    setItems((prev) => [
      ...prev,
      { domain: customDomain, name: inferredName, path: clean, enabled: true, isCustom: true },
    ]);
    setCustomPath('');
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const enabledProjects = items
        .filter((i) => i.enabled)
        .map(({ domain, name, path }) => ({ domain, name, path }));
      const hiddenPaths = items.filter((i) => !i.enabled).map((i) => i.path);
      const res = await hubFetch<{
        ok: boolean;
        machines: WorkspaceMachine[];
        projects: ProjectConfig[];
      }>(`/api/workspaces/machines/${encodeURIComponent(machine.id)}/projects`, {
        method: 'PUT',
        body: JSON.stringify({ enabledProjects, hiddenPaths }),
      });
      onSaved(res.machines, res.projects);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const domains: DomainName[] = ['WORK', 'PERSONAL', 'EXTRAS'];
  const enabledCount = items.filter((i) => i.enabled).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.62)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[82vh]"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {machine.type === 'ssh' ? (
              <Server className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
            ) : (
              <Monitor className="w-4 h-4 shrink-0" style={{ color: t.green }} />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate" style={{ color: t.textPrimary }}>
                Projects on {machine.name}
              </div>
              <div className="text-[10.5px]" style={{ color: t.textMuted }}>
                Choose which workspace folders appear in Spaces ({enabledCount}/{items.length} shown)
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md hover:opacity-80"
            style={{ color: t.textMuted }}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {probeError && (
            <div
              className="px-3 py-2 rounded-lg text-[11px] flex items-center gap-2"
              style={{ backgroundColor: `${t.yellow}18`, color: t.yellow, border: `1px solid ${t.yellow}44` }}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">SSH scan failed: {probeError}</span>
            </div>
          )}

          {error && (
            <div
              className="px-3 py-2 rounded-lg text-[11px] flex items-center gap-2"
              style={{ backgroundColor: `${t.red}18`, color: t.red, border: `1px solid ${t.red}44` }}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: t.textSecondary }}>
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: t.blue }} />
              <span>Scanning {machine.name} workspace…</span>
            </div>
          ) : (
            <>
              {items.length > 0 && (
                <div className="flex items-center justify-between text-[11px]">
                  <span style={{ color: t.textMuted }}>Uncheck folders to hide them from Spaces</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.map((i) => ({ ...i, enabled: true })))}
                      className="hover:underline"
                      style={{ color: t.blue }}
                    >
                      Show all
                    </button>
                    <span style={{ color: t.textMuted }}>·</span>
                    <button
                      type="button"
                      onClick={() => setItems((prev) => prev.map((i) => ({ ...i, enabled: false })))}
                      className="hover:underline"
                      style={{ color: t.textSecondary }}
                    >
                      Hide all
                    </button>
                  </div>
                </div>
              )}

              {domains.map((dom) => {
                const domItems = items.filter((i) => i.domain === dom);
                if (domItems.length === 0) return null;
                const domColor = dom === 'WORK' ? t.yellow : dom === 'EXTRAS' ? t.purple : t.cyan;
                return (
                  <div key={dom} className="space-y-1.5">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: domColor }} />
                      <span style={{ color: t.textMuted }}>{dom}</span>
                    </div>
                    <div className="space-y-1">
                      {domItems.map((item) => (
                        <button
                          key={item.path}
                          type="button"
                          onClick={() => toggleItem(item.path)}
                          className="w-full px-2.5 py-2 rounded-lg text-left flex items-center gap-2.5 transition-colors"
                          style={{
                            backgroundColor: item.enabled ? t.bgElevated : t.bgMain,
                            border: `1px solid ${item.enabled ? `${domColor}55` : t.borderSubtle}`,
                          }}
                        >
                          <span
                            className="w-4 h-4 rounded flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: item.enabled ? `${domColor}26` : 'transparent',
                              border: `1px solid ${item.enabled ? domColor : t.border}`,
                              color: domColor,
                            }}
                          >
                            {item.enabled && <Check className="w-3 h-3" />}
                          </span>
                          <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: item.enabled ? domColor : t.textMuted }} />
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-xs font-medium truncate"
                              style={{ color: item.enabled ? t.textPrimary : t.textSecondary }}
                            >
                              {item.name}
                            </div>
                            <div className="text-[10.5px] font-mono truncate" style={{ color: t.textMuted }}>
                              {item.path}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}

              {items.length === 0 && (
                <div className="py-4 text-center text-xs" style={{ color: t.textMuted }}>
                  No workspace folders found under ~/WORKSPACE. Add a custom project path below.
                </div>
              )}

              {/* Add custom path */}
              <div
                className="pt-3 space-y-1.5"
                style={{ borderTop: `1px solid ${t.borderSubtle}` }}
              >
                <div className="text-[11px] font-medium" style={{ color: t.textSecondary }}>
                  Add Custom Project Path
                </div>
                <div className="flex gap-1.5">
                  <select
                    value={customDomain}
                    onChange={(e) => setCustomDomain(e.target.value as DomainName)}
                    className="px-2 py-1.5 rounded-lg text-xs outline-none shrink-0"
                    style={{
                      backgroundColor: t.bgMain,
                      color: t.textPrimary,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                  >
                    <option value="WORK">WORK</option>
                    <option value="PERSONAL">PERSONAL</option>
                    <option value="EXTRAS">EXTRAS</option>
                  </select>
                  <input
                    type="text"
                    value={customPath}
                    onChange={(e) => setCustomPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustom();
                      }
                    }}
                    placeholder="folder name or ~/path/to/repo"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                    style={{
                      backgroundColor: t.bgMain,
                      color: t.textPrimary,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                  />
                  <button
                    type="button"
                    disabled={!customPath.trim()}
                    onClick={handleAddCustom}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"
                    style={{
                      backgroundColor: t.bgElevated,
                      color: t.textPrimary,
                      border: `1px solid ${t.borderSubtle}`,
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-4 py-3 flex items-center justify-end gap-2 shrink-0"
          style={{ borderTop: `1px solid ${t.borderSubtle}` }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs font-medium"
            style={{ backgroundColor: t.bgElevated, color: t.textSecondary, border: `1px solid ${t.borderSubtle}` }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || saving}
            onClick={() => void handleSave()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-45"
            style={{ backgroundColor: `${t.blue}28`, color: t.blue, border: `1px solid ${t.blue}66` }}
          >
            {saving ? 'Saving…' : 'Save Projects'}
          </button>
        </div>
      </div>
    </div>
  );
}
