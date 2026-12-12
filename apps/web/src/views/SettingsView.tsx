import { useState, useEffect } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  Cpu,
  Download,
  ExternalLink,
  Minus,
  Monitor,
  Palette,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { HealthcheckPanel, type HealthcheckReport } from '../HealthcheckPanel';
import { ProvidersManager, type ProvidersManagerProps } from '../components/ProvidersManager';
import { hubFetch } from '../api';
import {
  FONT_SIZE_OPTIONS,
  IDE_FONT_OPTIONS,
  ONE_DARK_PRO_THEMES,
  VIEW_SCALE_OPTIONS,
  resolveFontStack,
  type ThemeTokens,
} from '../theme';
import type {
  DepStatusItem,
  DomainName,
  McpServerConfig,
  ProjectConfig,
  ProviderEntry,
  RouteTarget,
  UiPluginConfig,
  WorkspaceMachine,
} from '../types';

export interface HealthcheckFixOptions {
  installDeps: boolean;
  includeOptional: boolean;
}

export type SettingsTabId = 'look' | 'providers' | 'machines' | 'mcp' | 'plugins' | 'alerts' | 'updates' | 'privacy';

export interface SettingsViewProps {
  initialTab?: SettingsTabId;
  initialAddMachineOpen?: boolean;
  onClose?: () => void;
  providers?: ProviderEntry[];
  defaultLead?: RouteTarget;
  providerActions?: Omit<ProvidersManagerProps, 'mode' | 'providers' | 'defaultLead' | 'onOpenOnboarding' | 't'>;
  onOpenOnboarding?: () => void;
  machines?: WorkspaceMachine[];
  onWorkspacesChange?: (machines: WorkspaceMachine[], projects: ProjectConfig[]) => void;
  healthReport: HealthcheckReport | null;
  healthBusy: 'check' | 'fix' | null;
  healthError: string | null;
  onRunHealthcheck: () => void;
  onRunHealthcheckFix: (opts: HealthcheckFixOptions) => Promise<void>;
  worktreeByDefault: boolean;
  onWorktreeByDefaultChange: (value: boolean) => void;
  mcpServers: McpServerConfig[];
  onMcpServersChange: (servers: McpServerConfig[]) => void;
  onToggleMcp?: (mcpId: string, enabled: boolean) => Promise<void> | void;
  plugins: UiPluginConfig[];
  onPluginsChange: (plugins: UiPluginConfig[]) => void;
  onOpenPluginSpec: () => void;
  onOpenNotifications?: () => void;
  themeId: string;
  onThemeChange: (themeId: string) => void;
  fontId: string;
  onFontChange: (fontId: string) => void;
  fontSize: number;
  onFontSizeChange: (fontSize: number) => void;
  viewScale: number;
  onViewScaleChange: (scale: number) => void;
  paneGaps: boolean;
  onPaneGapsChange: (value: boolean) => void;
  onNotify: (message: string) => void;
  t: ThemeTokens;
}

const SETTINGS_NAV: Array<{ id: SettingsTabId; label: string; icon: typeof Palette }> = [
  { id: 'look', label: 'Look', icon: Palette },
  { id: 'providers', label: 'Providers', icon: Cpu },
  { id: 'machines', label: 'Machines', icon: Server },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'alerts', label: 'Alerts', icon: Bell },
  { id: 'updates', label: 'Updates', icon: RefreshCw },
  { id: 'privacy', label: 'Privacy', icon: Shield },
];

export function SettingsView({
  initialTab = 'look',
  initialAddMachineOpen = false,
  onClose,
  providers = [],
  defaultLead,
  providerActions,
  onOpenOnboarding,
  machines = [],
  onWorkspacesChange,
  healthReport,
  healthBusy,
  healthError,
  onRunHealthcheck,
  onRunHealthcheckFix,
  worktreeByDefault,
  onWorktreeByDefaultChange,
  mcpServers,
  onMcpServersChange,
  onToggleMcp,
  plugins,
  onPluginsChange,
  onOpenPluginSpec,
  onOpenNotifications,
  themeId,
  onThemeChange,
  fontId,
  onFontChange,
  fontSize,
  onFontSizeChange,
  viewScale,
  onViewScaleChange,
  paneGaps,
  onPaneGapsChange,
  onNotify,
  t,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [depsStatus, setDepsStatus] = useState<DepStatusItem[]>([]);
  const [depsBusy, setDepsBusy] = useState<string | null>(null);
  const [depsLog, setDepsLog] = useState('');
  const [depsError, setDepsError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [pluginBusy, setPluginBusy] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpCmd, setNewMcpCmd] = useState('');
  const [newPluginTitle, setNewPluginTitle] = useState('');
  const [newPluginUrl, setNewPluginUrl] = useState('');
  const [addMachineOpen, setAddMachineOpen] = useState(initialAddMachineOpen);
  const [newMachineName, setNewMachineName] = useState('');
  const [newMachineSsh, setNewMachineSsh] = useState('');
  const [newMachineRoot, setNewMachineRoot] = useState('~/WORKSPACE');
  const [newMachineProjDomain, setNewMachineProjDomain] = useState<DomainName>('PERSONAL');
  const [newMachineProjPath, setNewMachineProjPath] = useState('');
  const [machineBusy, setMachineBusy] = useState<'test' | 'save' | string | null>(null);
  const [sshTestResult, setSshTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialAddMachineOpen) {
      setActiveTab('machines');
      setAddMachineOpen(true);
    }
  }, [initialAddMachineOpen]);

  const loadDepsStatus = async () => {
    try {
      const res = await hubFetch<{ dependencies: DepStatusItem[] }>('/api/deps/status');
      setDepsStatus(res.dependencies);
      setDepsError(null);
    } catch (err: unknown) {
      setDepsError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (activeTab === 'updates') {
      void loadDepsStatus();
    }
    if (activeTab === 'providers' && providerActions && !providers.some((p) => p.status)) {
      void providerActions.onRecheckAll();
    }
  }, [activeTab]);

  const handleRunFix = async (opts: HealthcheckFixOptions) => {
    await onRunHealthcheckFix(opts);
    await loadDepsStatus();
  };

  const runDepsMutation = async (
    busyKey: string,
    initialLog: string,
    url: string,
    body: Record<string, unknown>,
    successMsg: (ok: boolean) => string
  ) => {
    setDepsBusy(busyKey);
    setDepsError(null);
    setDepsLog(initialLog);
    try {
      const res = await hubFetch<{ ok: boolean; output: string }>(url, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setDepsLog(res.output);
      await loadDepsStatus();
      onNotify(successMsg(res.ok));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setDepsError(msg);
      setDepsLog((prev) => `${prev}\nError: ${msg}`);
      onNotify(`Operation failed: ${msg}`);
    } finally {
      setDepsBusy(null);
    }
  };

  const clampFontSize = (next: number) => Math.max(10, Math.min(18, next));

  return (
    <div
      className="flex h-full w-full overflow-hidden"
      style={{ backgroundColor: t.bgMain, color: t.textPrimary }}
    >
      {/* Left Settings Navigation (matches reference image) */}
      <aside
        className="w-52 shrink-0 flex flex-col p-4 select-none"
        style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.borderSubtle}` }}
      >
        <h1 className="text-base font-semibold px-2 mb-4" style={{ color: t.textPrimary }}>
          Settings
        </h1>
        <nav aria-label="Settings sections" className="space-y-1">
          {SETTINGS_NAV.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            const hasUpdatesIssue = id === 'updates' && healthReport && healthReport.status !== 'healthy';
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? 'page' : undefined}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-3 text-[13px] transition-colors niu-hover-surface"
                style={{
                  backgroundColor: active ? t.bgElevated : 'transparent',
                  color: active ? t.textPrimary : t.textSecondary,
                }}
              >
                <Icon
                  className="w-4 h-4 shrink-0"
                  style={{ color: active ? t.blue : t.textMuted }}
                />
                <span className="truncate font-medium">{label}</span>
                {hasUpdatesIssue && (
                  <span
                    className="ml-auto w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: healthReport.status === 'unhealthy' ? t.red : t.yellow }}
                  />
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Settings Content Pane */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {onClose && (
          <div className="flex justify-end px-5 pt-4 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg niu-hover-surface transition-colors"
              style={{ color: t.textMuted }}
              title="Close settings"
              aria-label="Close settings"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-7 pb-8 pt-2 space-y-6">
          {settingsError && (
            <div
              role="alert"
              className="rounded-xl p-3 font-mono text-xs flex items-center justify-between gap-2"
              style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="break-words">{settingsError}</span>
              </span>
              <button
                type="button"
                onClick={() => setSettingsError(null)}
                className="text-[11px] underline shrink-0"
                style={{ color: t.red }}
              >
                Dismiss
              </button>
            </div>
          )}

          {/* ======================== LOOK TAB ======================== */}
          {activeTab === 'look' && (
            <div className="space-y-6 max-w-2xl">
              {/* Layout Card (matches reference image) */}
              <section className="space-y-2.5">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  Layout
                </h2>
                <div
                  className="rounded-2xl overflow-hidden"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                >
                  {/* Herdr Layout Preview */}
                  <div className="p-4 flex items-center gap-4">
                    <div
                      className="w-44 h-24 rounded-xl p-2 shrink-0 flex gap-1.5"
                      style={{
                        backgroundColor: t.bgPty,
                        border: `2px solid ${t.blue}`,
                      }}
                    >
                      {/* Mini sidebar */}
                      <div className="w-10 flex flex-col gap-1.5 pt-0.5">
                        <div className="h-2 rounded-sm w-8" style={{ backgroundColor: t.textMuted, opacity: 0.45 }} />
                        <div className="space-y-1 mt-1">
                          <div className="h-1 rounded-sm w-7" style={{ backgroundColor: t.textMuted, opacity: 0.35 }} />
                          <div className="h-1 rounded-sm w-5" style={{ backgroundColor: t.textMuted, opacity: 0.25 }} />
                          <div className="h-1 rounded-sm w-6" style={{ backgroundColor: t.textMuted, opacity: 0.25 }} />
                        </div>
                        <div className="space-y-1 mt-auto pb-0.5">
                          <div className="h-1 rounded-sm w-6" style={{ backgroundColor: t.textMuted, opacity: 0.3 }} />
                          <div className="h-1 rounded-sm w-8" style={{ backgroundColor: t.textMuted, opacity: 0.2 }} />
                        </div>
                      </div>
                      {/* Mini main tabs + split panes */}
                      <div className="flex-1 flex flex-col gap-1">
                        <div className="flex items-center gap-1">
                          <div className="h-2 w-9 rounded-t-sm" style={{ backgroundColor: t.bgElevated }} />
                          <div className="h-1.5 w-5 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.3 }} />
                        </div>
                        <div className={`flex-1 grid grid-cols-2 ${paneGaps ? 'gap-1' : 'gap-0.5'}`}>
                          <div className="rounded-sm p-1.5 space-y-1" style={{ backgroundColor: t.bgElevated }}>
                            <div className="h-1 w-8 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.5 }} />
                            <div className="h-1 w-6 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.3 }} />
                            <div className="h-1 w-7 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.3 }} />
                          </div>
                          <div className={`flex flex-col ${paneGaps ? 'gap-1' : 'gap-0.5'}`}>
                            <div className="flex-1 rounded-sm p-1 space-y-1" style={{ backgroundColor: t.bgElevated }}>
                              <div className="h-1 w-6 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.4 }} />
                              <div className="h-1 w-4 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.25 }} />
                            </div>
                            <div className="flex-1 rounded-sm p-1 space-y-1" style={{ backgroundColor: t.bgElevated }}>
                              <div className="h-1 w-5 rounded-sm" style={{ backgroundColor: t.textMuted, opacity: 0.4 }} />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                        Herdr
                      </div>
                      <div className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                        Session tabs on top with Spaces &amp; ATTENTION NEEDED sidebar and split agent PTY/Stream panes.
                      </div>
                    </div>
                  </div>

                  {/* Herdr options */}
                  <div
                    className="px-4 py-3.5 space-y-3"
                    style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                  >
                    <div className="flex items-center gap-2 text-[11px]" style={{ color: t.textMuted }}>
                      <span className="font-medium" style={{ color: t.textSecondary }}>
                        Herdr options
                      </span>
                      <span>Only affects this layout</span>
                    </div>

                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[13px] font-medium" style={{ color: t.textPrimary }}>
                          Pane gaps
                        </div>
                        <div className="text-[11px]" style={{ color: t.textMuted }}>
                          Add spacing and rounded corners between split agent panes
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={paneGaps}
                        onClick={() => onPaneGapsChange(!paneGaps)}
                        className="w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                        style={{
                          backgroundColor: paneGaps ? t.blue : t.bgElevated,
                          justifyContent: paneGaps ? 'flex-end' : 'flex-start',
                        }}
                      >
                        <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* View Scaling */}
              <section className="space-y-2.5">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  View Scaling
                </h2>
                <div
                  className="rounded-2xl p-4 space-y-3"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                >
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div>
                      <div className="text-[13px] font-medium" style={{ color: t.textPrimary }}>
                        Interface scale
                      </div>
                      <div className="text-[11px]" style={{ color: t.textMuted }}>
                        Default 100% (1080p) · recommended 125% for 4K monitors
                      </div>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                      {VIEW_SCALE_OPTIONS.map((pct) => {
                        const active = viewScale === pct;
                        return (
                          <button
                            key={pct}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onViewScaleChange(pct)}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors"
                            style={{
                              backgroundColor: active ? t.blue : t.bgMain,
                              color: active ? '#ffffff' : t.textSecondary,
                              border: `1px solid ${active ? t.blue : t.border}`,
                            }}
                          >
                            {pct}%
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* Typography (Font Selector + Font Size Selector) */}
              <section className="space-y-2.5">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  Typography
                </h2>
                <div
                  className="rounded-2xl p-4 space-y-4"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                >
                  {/* Font Family Selector */}
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div>
                      <div className="text-[13px] font-medium" style={{ color: t.textPrimary }}>
                        Font
                      </div>
                      <div className="text-[11px]" style={{ color: t.textMuted }}>
                        Applied across the IDE UI and all agent PTYs
                      </div>
                    </div>
                    <select
                      aria-label="IDE Font"
                      value={fontId}
                      onChange={(e) => onFontChange(e.target.value)}
                      className="rounded-lg px-3 py-1.5 text-xs outline-none cursor-pointer min-w-[220px]"
                      style={{
                        backgroundColor: t.bgMain,
                        border: `1px solid ${t.border}`,
                        color: t.textPrimary,
                      }}
                    >
                      {IDE_FONT_OPTIONS.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Font Size Selector (default 12) */}
                  <div
                    className="pt-3.5 flex items-center justify-between gap-4 flex-wrap"
                    style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                  >
                    <div>
                      <div className="text-[13px] font-medium" style={{ color: t.textPrimary }}>
                        Font size
                      </div>
                      <div className="text-[11px]" style={{ color: t.textMuted }}>
                        Default 12px · updates UI and live terminals immediately
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onFontSizeChange(clampFontSize(fontSize - 1))}
                        disabled={fontSize <= 10}
                        className="w-7 h-7 rounded-lg flex items-center justify-center niu-hover-surface disabled:opacity-40"
                        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textSecondary }}
                        aria-label="Decrease font size"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <select
                        aria-label="Font size"
                        value={fontSize}
                        onChange={(e) => onFontSizeChange(Number(e.target.value))}
                        className="rounded-lg px-2.5 py-1 text-xs outline-none cursor-pointer"
                        style={{
                          backgroundColor: t.bgMain,
                          border: `1px solid ${t.border}`,
                          color: t.textPrimary,
                        }}
                      >
                        {FONT_SIZE_OPTIONS.map((sz) => (
                          <option key={sz} value={sz}>
                            {sz} px
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => onFontSizeChange(clampFontSize(fontSize + 1))}
                        disabled={fontSize >= 16}
                        className="w-7 h-7 rounded-lg flex items-center justify-center niu-hover-surface disabled:opacity-40"
                        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textSecondary }}
                        aria-label="Increase font size"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Live Typography Preview */}
                  <div
                    className="rounded-xl px-3.5 py-2.5"
                    style={{
                      backgroundColor: t.bgPty,
                      border: `1px solid ${t.borderSubtle}`,
                      fontFamily: resolveFontStack(fontId),
                      fontSize: `${fontSize}px`,
                      color: t.textPrimary,
                    }}
                  >
                    <span style={{ color: t.cyan }}>❯</span>{' '}
                    <span>The quick brown fox jumps over 0123456789 != =&gt; ===</span>
                  </div>
                </div>
              </section>

              {/* Theme Picker */}
              <section className="space-y-2.5">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  Theme
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {Object.values(ONE_DARK_PRO_THEMES).map((thm) => {
                    const active = thm.id === themeId;
                    return (
                      <button
                        key={thm.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onThemeChange(thm.id)}
                        className="p-3.5 rounded-xl text-left space-y-2.5 transition-colors"
                        style={{
                          backgroundColor: t.bgChrome,
                          border: `1.5px solid ${active ? t.blue : t.borderSubtle}`,
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                          <span className="flex items-center gap-1.5" style={{ color: t.textPrimary }}>
                            {active && <Check className="w-3.5 h-3.5" style={{ color: t.blue }} />}
                            {thm.name}
                          </span>
                          <span className="text-[10px]" style={{ color: t.textMuted }}>
                            {thm.variant}
                          </span>
                        </div>
                        <div className="text-[11px]" style={{ color: t.textSecondary }}>
                          {thm.notes}
                        </div>
                        <div
                          className="rounded-lg p-2 flex items-center justify-between gap-2"
                          style={{ backgroundColor: thm.bgMain, border: `1px solid ${thm.border}` }}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="w-4 h-4 rounded" style={{ backgroundColor: thm.bgChrome, border: `1px solid ${thm.border}` }} />
                            <span className="w-4 h-4 rounded" style={{ backgroundColor: thm.bgElevated, border: `1px solid ${thm.border}` }} />
                            <span className="w-4 h-4 rounded" style={{ backgroundColor: thm.bgPty, border: `1px solid ${thm.border}` }} />
                          </div>
                          <div className="flex items-center gap-1">
                            {[thm.blue, thm.cyan, thm.green, thm.yellow, thm.purple, thm.red].map((c, idx) => (
                              <span key={idx} className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c }} />
                            ))}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {/* ======================== MACHINES TAB ======================== */}
          {activeTab === 'providers' && providerActions && (
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold" style={{ color: t.textPrimary }}>
                  Providers
                </h2>
                <p className="text-xs mt-1" style={{ color: t.textSecondary }}>
                  Enable or register AI providers, verify CLI &amp; auth status, and fetch available models or agents on demand.
                </p>
              </div>
              <ProvidersManager
                mode="settings"
                providers={providers}
                defaultLead={defaultLead}
                onOpenOnboarding={onOpenOnboarding}
                {...providerActions}
                t={t}
              />
            </div>
          )}

          {activeTab === 'machines' && (
            <div className="space-y-6 max-w-2xl">
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                    Machines &amp; Workspaces
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setAddMachineOpen((v) => !v);
                      setSshTestResult(null);
                      setSettingsError(null);
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity"
                    style={{
                      backgroundColor: addMachineOpen ? t.bgElevated : `${t.blue}22`,
                      color: addMachineOpen ? t.textSecondary : t.blue,
                      border: `1px solid ${addMachineOpen ? t.borderSubtle : `${t.blue}55`}`,
                    }}
                  >
                    {addMachineOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                    {addMachineOpen ? 'Cancel' : 'Add SSH Connection'}
                  </button>
                </div>

                {addMachineOpen && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!newMachineName.trim() || !newMachineSsh.trim()) return;
                      setMachineBusy('save');
                      setSettingsError(null);
                      try {
                        const res = await hubFetch<{
                          machine: WorkspaceMachine;
                          discoveredCount: number;
                          machines: WorkspaceMachine[];
                          projects: ProjectConfig[];
                        }>('/api/workspaces/machines', {
                          method: 'POST',
                          body: JSON.stringify({
                            name: newMachineName.trim(),
                            sshAlias: newMachineSsh.trim(),
                            host: newMachineSsh.trim(),
                            workspaceRoot: newMachineRoot.trim() || '~/WORKSPACE',
                            discoverProjects: true,
                            initialProject: newMachineProjPath.trim()
                              ? {
                                  domain: newMachineProjDomain,
                                  name:
                                    newMachineProjPath.trim().replace(/\/+$/, '').split('/').pop() ||
                                    'project',
                                  path: newMachineProjPath.trim(),
                                }
                              : undefined,
                          }),
                        });
                        onWorkspacesChange?.(res.machines, res.projects);
                        setNewMachineName('');
                        setNewMachineSsh('');
                        setNewMachineRoot('~/WORKSPACE');
                        setNewMachineProjPath('');
                        setSshTestResult(null);
                        setAddMachineOpen(false);
                        onNotify(
                          res.discoveredCount > 0
                            ? `Added ${res.machine.name} (${res.discoveredCount} projects discovered)`
                            : `Added SSH machine ${res.machine.name}`
                        );
                      } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        setSshTestResult({ ok: false, message: msg });
                        setSettingsError(msg);
                      } finally {
                        setMachineBusy(null);
                      }
                    }}
                    className="rounded-xl p-4 space-y-3"
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: t.textPrimary }}>
                      <Server className="w-3.5 h-3.5" style={{ color: t.blue }} />
                      <span>New Remote SSH Machine</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                        <span>Display Name</span>
                        <input
                          type="text"
                          required
                          value={newMachineName}
                          onChange={(e) => setNewMachineName(e.target.value)}
                          placeholder="e.g. Vanaheim"
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs outline-none"
                          style={{
                            backgroundColor: t.bgMain,
                            color: t.textPrimary,
                            border: `1px solid ${t.borderSubtle}`,
                          }}
                        />
                      </label>
                      <label className="space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                        <span>SSH Host / Alias</span>
                        <input
                          type="text"
                          required
                          value={newMachineSsh}
                          onChange={(e) => {
                            setNewMachineSsh(e.target.value);
                            setSshTestResult(null);
                          }}
                          placeholder="~/.ssh/config alias or user@host"
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                          style={{
                            backgroundColor: t.bgMain,
                            color: t.textPrimary,
                            border: `1px solid ${t.borderSubtle}`,
                          }}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                        <span>Remote Workspace Root (auto-discover)</span>
                        <input
                          type="text"
                          value={newMachineRoot}
                          onChange={(e) => setNewMachineRoot(e.target.value)}
                          placeholder="~/WORKSPACE"
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                          style={{
                            backgroundColor: t.bgMain,
                            color: t.textPrimary,
                            border: `1px solid ${t.borderSubtle}`,
                          }}
                        />
                      </label>
                      <div className="space-y-1 text-[11px]" style={{ color: t.textSecondary }}>
                        <span>Optional Initial Project Path</span>
                        <div className="flex gap-1.5">
                          <select
                            value={newMachineProjDomain}
                            onChange={(e) => setNewMachineProjDomain(e.target.value as DomainName)}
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
                            value={newMachineProjPath}
                            onChange={(e) => setNewMachineProjPath(e.target.value)}
                            placeholder="~/path/to/repo (optional)"
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono outline-none"
                            style={{
                              backgroundColor: t.bgMain,
                              color: t.textPrimary,
                              border: `1px solid ${t.borderSubtle}`,
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {sshTestResult && (
                      <div
                        className="px-2.5 py-1.5 rounded-lg text-[11px] flex items-center gap-1.5"
                        style={{
                          backgroundColor: sshTestResult.ok ? `${t.green}18` : `${t.red}18`,
                          color: sshTestResult.ok ? t.green : t.red,
                          border: `1px solid ${sshTestResult.ok ? `${t.green}44` : `${t.red}44`}`,
                        }}
                      >
                        {sshTestResult.ok ? (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">{sshTestResult.message}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[10.5px]" style={{ color: t.textMuted }}>
                        Uses key-based SSH (BatchMode) and ControlMaster multiplexing.
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={machineBusy !== null || !newMachineSsh.trim()}
                          onClick={async () => {
                            setMachineBusy('test');
                            setSshTestResult(null);
                            try {
                              const res = await hubFetch<{
                                ok: boolean;
                                hostname?: string;
                                discoveredProjects: Array<{ domain: DomainName; name: string; path: string }>;
                                error?: string;
                              }>('/api/workspaces/machines/test', {
                                method: 'POST',
                                body: JSON.stringify({
                                  sshAlias: newMachineSsh.trim(),
                                  workspaceRoot: newMachineRoot.trim() || '~/WORKSPACE',
                                }),
                              });
                              if (res.ok) {
                                setSshTestResult({
                                  ok: true,
                                  message: `Connected to ${res.hostname || newMachineSsh.trim()} · ${res.discoveredProjects.length} project(s) found`,
                                });
                              } else {
                                setSshTestResult({
                                  ok: false,
                                  message: res.error || 'SSH connection failed',
                                });
                              }
                            } catch (err: unknown) {
                              setSshTestResult({
                                ok: false,
                                message: err instanceof Error ? err.message : String(err),
                              });
                            } finally {
                              setMachineBusy(null);
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-45 hover:opacity-90"
                          style={{
                            backgroundColor: t.bgElevated,
                            color: t.textPrimary,
                            border: `1px solid ${t.borderSubtle}`,
                          }}
                        >
                          {machineBusy === 'test' ? 'Testing…' : 'Test SSH'}
                        </button>
                        <button
                          type="submit"
                          disabled={machineBusy !== null || !newMachineName.trim() || !newMachineSsh.trim()}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-45 hover:opacity-90"
                          style={{
                            backgroundColor: `${t.blue}28`,
                            color: t.blue,
                            border: `1px solid ${t.blue}66`,
                          }}
                        >
                          {machineBusy === 'save' ? 'Adding…' : 'Add Machine'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                <div className="space-y-2">
                  {machines.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-xl p-3.5 flex items-center justify-between gap-3"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {m.type === 'ssh' ? (
                          <Server className="w-4 h-4 shrink-0" style={{ color: t.blue }} />
                        ) : (
                          <Monitor className="w-4 h-4 shrink-0" style={{ color: t.green }} />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate" style={{ color: t.textPrimary }}>
                            {m.name}
                          </div>
                          <div className="text-[11px] truncate" style={{ color: t.textMuted }}>
                            {m.domains.reduce((sum, d) => sum + d.projects.length, 0)} projects ·{' '}
                            {m.type === 'ssh' ? `SSH (${m.sshAlias || m.host})` : 'Local hub'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.green }} />
                        <button
                          type="button"
                          disabled={machineBusy !== null}
                          onClick={async () => {
                            setMachineBusy(`refresh-${m.id}`);
                            setSettingsError(null);
                            try {
                              const res = await hubFetch<{
                                ok: boolean;
                                discoveredCount?: number;
                                addedCount?: number;
                                machines: WorkspaceMachine[];
                                projects: ProjectConfig[];
                              }>(`/api/workspaces/machines/${encodeURIComponent(m.id)}/refresh`, {
                                method: 'POST',
                                body: JSON.stringify({}),
                              });
                              onWorkspacesChange?.(res.machines, res.projects);
                              onNotify(
                                m.type === 'ssh'
                                  ? `Refreshed ${m.name} (${res.discoveredCount ?? 0} projects found)`
                                  : `Refreshed ${m.name}`
                              );
                            } catch (err: unknown) {
                              setSettingsError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setMachineBusy(null);
                            }
                          }}
                          className="p-1 rounded hover:opacity-80 disabled:opacity-40"
                          style={{ color: t.textMuted }}
                          title={`Discover / refresh projects on ${m.name}`}
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${machineBusy === `refresh-${m.id}` ? 'animate-spin' : ''}`}
                          />
                        </button>
                        {m.type === 'ssh' && (
                          <button
                            type="button"
                            disabled={machineBusy !== null}
                            onClick={async () => {
                              if (!window.confirm(`Remove SSH machine "${m.name}" from Spaces?`)) return;
                              setMachineBusy(m.id);
                              setSettingsError(null);
                              try {
                                const res = await hubFetch<{
                                  ok: boolean;
                                  machines: WorkspaceMachine[];
                                  projects: ProjectConfig[];
                                }>(`/api/workspaces/machines/${encodeURIComponent(m.id)}`, {
                                  method: 'DELETE',
                                });
                                onWorkspacesChange?.(res.machines, res.projects);
                                onNotify(`Removed ${m.name}`);
                              } catch (err: unknown) {
                                setSettingsError(err instanceof Error ? err.message : String(err));
                              } finally {
                                setMachineBusy(null);
                              }
                            }}
                            className="p-1 rounded hover:opacity-80 disabled:opacity-40"
                            style={{ color: t.textMuted }}
                            title={`Remove ${m.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Git Worktree Default */}
              <div
                className="rounded-xl p-4 flex items-center justify-between gap-4"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div>
                  <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                    Git Worktree by Default
                  </div>
                  <div className="text-[11px]" style={{ color: t.textSecondary }}>
                    Isolate every new session on a wt/... branch.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={worktreeBusy}
                  aria-pressed={worktreeByDefault}
                  onClick={async () => {
                    setWorktreeBusy(true);
                    setSettingsError(null);
                    try {
                      const res = await hubFetch<{ worktreeByDefault: boolean }>('/api/settings/worktree', {
                        method: 'PUT',
                        body: JSON.stringify({ worktreeByDefault: !worktreeByDefault }),
                      });
                      onWorktreeByDefaultChange(res.worktreeByDefault);
                      onNotify(`Worktree by default: ${res.worktreeByDefault ? 'ON' : 'OFF'}`);
                    } catch (err: unknown) {
                      setSettingsError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setWorktreeBusy(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
                  style={{
                    backgroundColor: worktreeByDefault ? `${t.green}24` : t.bgElevated,
                    color: worktreeByDefault ? t.green : t.textMuted,
                    border: `1px solid ${worktreeByDefault ? `${t.green}55` : t.borderSubtle}`,
                  }}
                >
                  {worktreeByDefault ? 'Worktree: ON' : 'Worktree: OFF'}
                </button>
              </div>
            </div>
          )}

          {/* ======================== MCP TAB ======================== */}
          {activeTab === 'mcp' && (
            <div className="space-y-5 max-w-2xl">
              <div>
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  MCP Connections ({mcpServers.filter((m) => m.enabled).length}/{mcpServers.length} enabled)
                </h2>
                <div className="text-[11px] mt-0.5" style={{ color: t.textMuted }}>
                  Enable or disable MCP servers available to agents. Personal MCPs remain blocked in WORK sessions.
                </div>
              </div>

              <div className="space-y-2">
                {mcpServers.map((mcp) => (
                  <div
                    key={mcp.id}
                    className="rounded-xl p-3.5 flex items-center justify-between gap-3 text-xs"
                    style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold" style={{ color: mcp.enabled ? t.cyan : t.textMuted }}>
                          {mcp.name}
                        </span>
                        <span className="text-[10px]" style={{ color: mcp.workAllowed ? t.green : t.yellow }}>
                          [{mcp.workAllowed ? 'WORK ok' : 'no-WORK'}]
                        </span>
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: t.textSecondary }}>
                        {mcp.description}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={mcp.enabled}
                      aria-label={`Toggle ${mcp.name}`}
                      onClick={() => void onToggleMcp?.(mcp.id, !mcp.enabled)}
                      className="w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                      style={{
                        backgroundColor: mcp.enabled ? t.green : t.bgElevated,
                        justifyContent: mcp.enabled ? 'flex-end' : 'flex-start',
                      }}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
                    </button>
                  </div>
                ))}
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newMcpName.trim() || !newMcpCmd.trim() || mcpBusy) return;
                  setMcpBusy(true);
                  setSettingsError(null);
                  try {
                    const res = await hubFetch<{ servers: McpServerConfig[] }>('/api/mcps', {
                      method: 'POST',
                      body: JSON.stringify({
                        id: `mcp-${Date.now().toString().slice(-4)}`,
                        name: newMcpName.trim(),
                        transport: /^https?:\/\//i.test(newMcpCmd) ? 'http' : 'stdio',
                        scope: 'user',
                        command: newMcpCmd.trim(),
                        workAllowed: false,
                        enabled: true,
                        description: 'Custom MCP server',
                      }),
                    });
                    onMcpServersChange(res.servers);
                    setNewMcpName('');
                    setNewMcpCmd('');
                    onNotify('Added MCP server');
                  } catch (err: unknown) {
                    setSettingsError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setMcpBusy(false);
                  }
                }}
                className="rounded-xl p-3 flex items-center gap-2 flex-wrap text-xs"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <input
                  aria-label="MCP server name"
                  value={newMcpName}
                  onChange={(e) => setNewMcpName(e.target.value)}
                  placeholder="mcp name"
                  className="rounded-lg px-2.5 py-1.5 w-36 outline-none niu-composer-textarea"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
                <input
                  aria-label="MCP command or URL"
                  value={newMcpCmd}
                  onChange={(e) => setNewMcpCmd(e.target.value)}
                  placeholder="npx -y ... or https://..."
                  className="rounded-lg px-2.5 py-1.5 flex-1 outline-none niu-composer-textarea"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
                <button
                  type="submit"
                  disabled={mcpBusy}
                  className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50"
                  style={{ backgroundColor: t.blue, color: '#fff' }}
                >
                  {mcpBusy ? 'Adding...' : '+ Add MCP'}
                </button>
              </form>
            </div>
          )}

          {/* ======================== PLUGINS TAB ======================== */}
          {activeTab === 'plugins' && (
            <div className="space-y-5 max-w-2xl">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                    Right-Sidebar UI Plugins ({plugins.length})
                  </h2>
                  <div className="text-[11px] mt-0.5" style={{ color: t.textMuted }}>
                    Embed external tools and dashboards inside the workspace right panel.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenPluginSpec()}
                  className="text-xs underline shrink-0"
                  style={{ color: t.cyan }}
                >
                  Read Plugin Spec
                </button>
              </div>

              {plugins.length > 0 && (
                <div className="space-y-1.5">
                  {plugins.map((pl) => (
                    <div
                      key={pl.id}
                      className="rounded-xl p-3 flex items-center justify-between gap-3 text-xs"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold flex items-center gap-2" style={{ color: t.purple }}>
                          <span>{pl.title}</span>
                          <span className="text-[10px]" style={{ color: pl.allowInWorkDomain ? t.green : t.yellow }}>
                            [{pl.allowInWorkDomain ? 'WORK ok' : 'no-WORK'}]
                          </span>
                        </div>
                        <div className="text-[11px] truncate" style={{ color: t.textSecondary }}>
                          {pl.url}
                        </div>
                      </div>
                      <a
                        href={pl.url}
                        target="_blank"
                        rel="noreferrer"
                        className="p-1.5 rounded-md niu-hover-surface shrink-0"
                        style={{ color: t.textMuted }}
                        aria-label={`Open ${pl.title} in new tab`}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ))}
                </div>
              )}

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newPluginTitle.trim() || !newPluginUrl.trim() || pluginBusy) return;
                  setPluginBusy(true);
                  setSettingsError(null);
                  try {
                    const res = await hubFetch<{ plugins: UiPluginConfig[] }>('/api/plugins', {
                      method: 'POST',
                      body: JSON.stringify({
                        id: `pl-${Date.now().toString().slice(-4)}`,
                        title: newPluginTitle.trim(),
                        kind: 'iframe',
                        url: newPluginUrl.trim(),
                        observeTitleAlerts: true,
                        allowInWorkDomain: true,
                      }),
                    });
                    onPluginsChange(res.plugins);
                    setNewPluginTitle('');
                    setNewPluginUrl('');
                    onNotify('Registered UI plugin');
                  } catch (err: unknown) {
                    setSettingsError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setPluginBusy(false);
                  }
                }}
                className="rounded-xl p-3 flex items-center gap-2 flex-wrap text-xs"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <input
                  aria-label="Plugin tab title"
                  value={newPluginTitle}
                  onChange={(e) => setNewPluginTitle(e.target.value)}
                  placeholder="Plugin tab title"
                  className="rounded-lg px-2.5 py-1.5 w-44 outline-none niu-composer-textarea"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
                <input
                  aria-label="Plugin URL"
                  value={newPluginUrl}
                  onChange={(e) => setNewPluginUrl(e.target.value)}
                  placeholder="https://... or http://127.0.0.1:..."
                  className="rounded-lg px-2.5 py-1.5 flex-1 outline-none niu-composer-textarea"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                />
                <button
                  type="submit"
                  disabled={pluginBusy}
                  className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50"
                  style={{ backgroundColor: t.purple, color: '#fff' }}
                >
                  {pluginBusy ? 'Saving...' : '+ Register Plugin'}
                </button>
              </form>
            </div>
          )}

          {/* ======================== ALERTS TAB ======================== */}
          {activeTab === 'alerts' && (
            <div className="space-y-4 max-w-2xl">
              <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                Alerts
              </h2>
              <div
                className="rounded-2xl p-4 space-y-3"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                  Agents that block for approval or require your input automatically surface under{' '}
                  <strong style={{ color: t.textPrimary }}>ATTENTION NEEDED</strong> in the workspace sidebar.
                  You can also configure Discord webhook notifications for long-running turns.
                </div>
                {onOpenNotifications && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose?.();
                      onOpenNotifications();
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                    style={{ backgroundColor: t.blue, color: '#fff' }}
                  >
                    <Bell className="w-3.5 h-3.5" />
                    Open Discord Notifications
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ======================== UPDATES TAB ======================== */}
          {activeTab === 'updates' && (
            <div className="space-y-6 max-w-3xl">
              <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                Updates &amp; System Doctor
              </h2>

              <HealthcheckPanel
                report={healthReport}
                busy={healthBusy}
                error={healthError}
                onRunCheck={onRunHealthcheck}
                onRunFix={handleRunFix}
                t={t}
              />

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
                      Dependencies &amp; Self-Update (config/dependencies.json)
                    </div>
                    <div className="text-[11px]" style={{ color: t.textSecondary }}>
                      Manifest-driven installer kept up to date by niu-heimar agents across deployments.
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={Boolean(depsBusy)}
                      onClick={() => void loadDepsStatus()}
                      className="px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 disabled:opacity-50"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.cyan }}
                    >
                      <RefreshCw className={`w-3 h-3 ${depsBusy ? 'animate-spin' : ''}`} /> Recheck
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(depsBusy)}
                      onClick={() =>
                        void runDepsMutation(
                          'all',
                          'Installing missing required dependencies...',
                          '/api/deps/install',
                          { upgrade: false, includeOptional: false },
                          (ok) => (ok ? 'Dependencies installed' : 'Install finished with warnings')
                        )
                      }
                      className="px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-50"
                      style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
                    >
                      Install Missing
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(depsBusy)}
                      onClick={() =>
                        void runDepsMutation(
                          'self-update',
                          'Running self-update (git pull + deps + npm install + build)...',
                          '/api/deps/self-update',
                          {},
                          (ok) => (ok ? 'Self-update complete' : 'Self-update reported issues')
                        )
                      }
                      className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                      style={{ backgroundColor: t.blue, color: '#fff' }}
                    >
                      <Download className="w-3 h-3" /> Self-Update
                    </button>
                  </div>
                </div>

                {depsError && (
                  <div
                    role="alert"
                    className="rounded-xl p-2.5 text-xs flex items-start gap-2"
                    style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{depsError}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  {depsStatus.map((dep) => (
                    <div
                      key={dep.id}
                      className="rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap text-xs"
                      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold" style={{ color: t.textPrimary }}>
                            {dep.name}
                          </span>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: dep.installed ? `${t.green}20` : dep.required ? `${t.red}20` : `${t.yellow}20`,
                              color: dep.installed ? t.green : dep.required ? t.red : t.yellow,
                            }}
                          >
                            {dep.installed ? 'installed' : dep.required ? 'missing (required)' : 'optional'}
                          </span>
                          {dep.authOk === false && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}>
                              auth needed
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] truncate mt-0.5" style={{ color: t.textSecondary }}>
                          {dep.version}
                          {dep.authHint && (!dep.installed || dep.authOk === false) ? ` · ${dep.authHint}` : ''}
                        </div>
                      </div>
                      {(dep.canInstall || dep.canUpdate) && (
                        <button
                          type="button"
                          disabled={Boolean(depsBusy)}
                          onClick={() =>
                            void runDepsMutation(
                              dep.id,
                              `${dep.installed ? 'Updating' : 'Installing'} ${dep.id}...`,
                              '/api/deps/install',
                              { id: dep.id, upgrade: dep.installed },
                              (ok) => `${dep.id}: ${ok ? 'done' : 'failed'}`
                            )
                          }
                          className="px-2.5 py-1 rounded text-[11px] shrink-0 disabled:opacity-40"
                          style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.cyan }}
                        >
                          {depsBusy === dep.id ? 'Running...' : dep.installed ? 'Update' : 'Install'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {depsLog && (
                  <pre
                    className="rounded-xl p-3 text-[11px] max-h-48 overflow-auto whitespace-pre-wrap"
                    style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
                  >
                    {depsLog}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* ======================== PRIVACY TAB ======================== */}
          {activeTab === 'privacy' && (
            <div className="space-y-4 max-w-2xl">
              <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                Privacy &amp; Domain Guards
              </h2>
              <div
                className="rounded-2xl p-4 space-y-3 text-xs"
                style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
              >
                <div className="flex items-start gap-2.5">
                  <Shield className="w-4 h-4 shrink-0 mt-0.5" style={{ color: t.green }} />
                  <div className="space-y-1">
                    <div className="font-semibold" style={{ color: t.textPrimary }}>
                      WORK Domain Isolation Active
                    </div>
                    <div style={{ color: t.textSecondary }}>
                      Personal MCPs (<code>github</code>, <code>notebooklm-mcp</code>) and personal <code>gh</code> CLI actions are automatically blocked inside <code>WORK</code> sessions.
                    </div>
                  </div>
                </div>
                <div
                  className="pt-3 flex items-start gap-2.5"
                  style={{ borderTop: `1px solid ${t.borderSubtle}` }}
                >
                  <Shield className="w-4 h-4 shrink-0 mt-0.5" style={{ color: t.blue }} />
                  <div className="space-y-1">
                    <div className="font-semibold" style={{ color: t.textPrimary }}>
                      Local-Only Storage
                    </div>
                    <div style={{ color: t.textSecondary }}>
                      Appearance preferences (theme, font, font size, pane gaps) are stored locally in your browser; session state and worktrees stay on your self-hosted Hub.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
