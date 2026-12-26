import { useState, useEffect } from 'react';
import {
  AlertCircle,
  Bell,
  ChevronDown,
  ChevronRight,
  Check,
  Activity,
  BookOpen,
  ExternalLink,
  GitBranch,
  Lock,
  Minus,
  Monitor,
  Palette,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { WorktreeUsage } from '../components/WorktreeUsage';
import { SecuritySettings } from '../components/SecuritySettings';
import { VaultSyncSettings } from '../components/VaultSyncSettings';
import { HealthcheckPanel, type HealthcheckReport } from '../components/HealthcheckPanel';
import { UpdatesSettings } from '../components/UpdatesSettings';
import { DiscordNotificationsSection } from './NotificationsView';
import { hubFetch } from '../api';
import { useConfirm } from '../lib/useConfirm';
import {
  FONT_SIZE_OPTIONS,
  IDE_FONT_OPTIONS,
  THEMES,
  VIEW_SCALE_OPTIONS,
  getAccentTextColor,
  resolveFontStack,
  type ThemeTokens,
} from '../theme';
import type {
  DomainName,
  ProjectConfig,
  SkillsConfigFile,
  SkillsSyncStatus,
  SessionRecord, WorkspaceMachine, IdeLayout } from '../types';

export interface HealthcheckFixOptions {
  installDeps: boolean;
  includeOptional: boolean;
}

export type SettingsTabId = 'look' | 'worktrees' | 'machines' | 'alerts' | 'health' | 'updates' | 'privacy' | 'security';

export interface SettingsViewProps {
  activeTab: SettingsTabId;
  setActiveTab: (tab: SettingsTabId) => void;
  initialAddMachineOpen?: boolean;
  onClose?: () => void;
  machines?: WorkspaceMachine[];
  sessions?: SessionRecord[];
  onWorkspacesChange?: (machines: WorkspaceMachine[], projects: ProjectConfig[]) => void;
  healthReport: HealthcheckReport | null;
  healthBusy: 'check' | 'fix' | null;
  healthError: string | null;
  healthOptional: boolean;
  setHealthOptional: (value: boolean) => void;
  onRunHealthcheck: () => void;
  onRunHealthcheckFix: (opts: HealthcheckFixOptions) => Promise<void>;
  worktreeByDefault: boolean;
  onWorktreeByDefaultChange: (value: boolean) => void;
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
  adeSuggestions: boolean;
  onAdeSuggestionsChange: (value: boolean) => void;
  layout: IdeLayout;
  onLayoutChange: (layout: IdeLayout) => void;
  onRunInTerminal: (command: string) => void;
  onNotify: (message: string) => void;
  t: ThemeTokens;
}

/** Help is not a tab: it opens the static pages in a browser tab. */
// The file is named: neither Vite nor an older hub serves index.html for a folder.
const HELP_URL = `${import.meta.env.BASE_URL}help/index.html`;

const SETTINGS_NAV: Array<{ id: SettingsTabId; label: string; icon: typeof Palette }> = [
  { id: 'look', label: 'Look', icon: Palette },
  { id: 'machines', label: 'Machines', icon: Server },
  { id: 'worktrees', label: 'Git Integration', icon: GitBranch },
  { id: 'alerts', label: 'Alerts', icon: Bell },
  { id: 'health', label: 'Health Check', icon: Activity },
  { id: 'updates', label: 'Updates', icon: RefreshCw },
  { id: 'privacy', label: 'Privacy', icon: Shield },
  { id: 'security', label: 'Security', icon: Lock },
];

const LAYOUT_CHOICES: Array<{ id: IdeLayout; label: string; desc: string }> = [
  { id: 'default', label: 'Default', desc: 'Sidebars for spaces and agents around the chat or split terminals.' },
  { id: 'focus', label: 'Focus', desc: 'Both sidebars hidden. Toggle with Ctrl+Shift+F.' },
];

/** Thumbnail of a layout: the main panes, with or without the sidebars either side. */
function LayoutPreview({ sidebars, paneGaps, t }: { sidebars: boolean; paneGaps: boolean; t: ThemeTokens }) {
  const bar = (width: string, opacity: number) => (
    <div className={`h-1 rounded-sm ${width}`} style={{ backgroundColor: t.textMuted, opacity }} />
  );
  const gap = paneGaps ? 'gap-1' : 'gap-0.5';
  return (
    <div aria-hidden className="w-full h-24 rounded-xl p-2 flex gap-1.5" style={{ backgroundColor: t.bgPty }}>
      {sidebars && (
        <div className="w-8 shrink-0 rounded-sm p-1 space-y-1" style={{ backgroundColor: t.bgElevated }}>
          {bar('w-full', 0.45)}
          {bar('w-4', 0.3)}
          {bar('w-4', 0.25)}
          {bar('w-4', 0.25)}
        </div>
      )}
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <div className="h-2 w-9 rounded-t-sm" style={{ backgroundColor: t.bgElevated }} />
          {bar('w-5', 0.3)}
        </div>
        <div className={`flex-1 grid grid-cols-2 ${gap}`}>
          <div className="rounded-sm p-1.5 space-y-1" style={{ backgroundColor: t.bgElevated }}>
            {bar('w-8', 0.5)}
            {bar('w-6', 0.3)}
            {bar('w-7', 0.3)}
          </div>
          <div className={`flex flex-col ${gap}`}>
            <div className="flex-1 rounded-sm p-1 space-y-1" style={{ backgroundColor: t.bgElevated }}>
              {bar('w-6', 0.4)}
              {bar('w-4', 0.25)}
            </div>
            <div className="flex-1 rounded-sm p-1" style={{ backgroundColor: t.bgElevated }}>
              {bar('w-5', 0.4)}
            </div>
          </div>
        </div>
      </div>
      {sidebars && (
        <div className="w-7 shrink-0 rounded-sm p-1 space-y-1" style={{ backgroundColor: t.bgElevated }}>
          {bar('w-full', 0.45)}
          {bar('w-4', 0.3)}
          {bar('w-full', 0.25)}
        </div>
      )}
    </div>
  );
}

export function SettingsView({
  activeTab,
  setActiveTab,
  initialAddMachineOpen = false,
  onClose,
  machines = [],
  sessions = [],
  onWorkspacesChange,
  healthReport,
  healthBusy,
  healthError,
  healthOptional,
  setHealthOptional,
  onRunHealthcheck,
  onRunHealthcheckFix,
  worktreeByDefault,
  onWorktreeByDefaultChange,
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
  adeSuggestions,
  onAdeSuggestionsChange,
  layout,
  onLayoutChange,
  onRunInTerminal,
  onNotify,
  t,
}: SettingsViewProps) {
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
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
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm(t);

  useEffect(() => {
    if (initialAddMachineOpen) {
      setActiveTab('machines');
      setAddMachineOpen(true);
    }
  }, [initialAddMachineOpen, setActiveTab]);

  const clampFontSize = (next: number) => Math.max(10, Math.min(18, next));

  return (
    <div
      className="flex flex-col lg:flex-row h-full w-full overflow-hidden"
      style={{ backgroundColor: t.bgMain, color: t.textPrimary }}
    >
      {/* Left Settings Navigation (matches reference image) */}
      <aside
        className="w-full lg:w-60 shrink-0 flex flex-col p-2.5 lg:p-3 select-none border-b lg:border-b-0 lg:border-r"
        style={{ backgroundColor: t.bgChrome, borderColor: t.borderSubtle }}
      >
        <h1 className="text-base font-semibold px-2.5 pt-1 mb-2 lg:mb-4" style={{ color: t.textPrimary }}>
          Settings
        </h1>
        <nav aria-label="Settings sections" className="flex lg:flex-col gap-1 lg:gap-0 lg:space-y-1 overflow-x-auto lg:overflow-x-visible">
          {SETTINGS_NAV.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            const hasHealthIssue = id === 'health' && healthReport && healthReport.status !== 'healthy';
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? 'page' : undefined}
                className="shrink-0 lg:w-full px-2.5 py-1.5 lg:py-2 rounded-xl flex items-center gap-2 lg:gap-2.5 text-[13px] transition-colors niu-hover-surface"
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
                {hasHealthIssue && (
                  <span
                    className="ml-auto w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: healthReport.status === 'unhealthy' ? t.red : t.yellow }}
                  />
                )}
              </button>
            );
          })}
          <a
            href={HELP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 lg:w-full px-3 py-1.5 lg:py-2 rounded-xl flex items-center gap-2 lg:gap-3 text-[13px] transition-colors niu-hover-surface"
            style={{ color: t.textSecondary }}
            title="Open the help pages in a new tab"
          >
            <BookOpen className="w-4 h-4 shrink-0" style={{ color: t.textMuted }} />
            <span className="truncate font-medium">Help</span>
            <ExternalLink className="w-3 h-3 ml-auto shrink-0" style={{ color: t.textMuted }} />
          </a>
        </nav>
      </aside>

      {/* Right Settings Content Pane */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {onClose && (
          <div className="flex justify-end px-4 md:px-5 pt-4 shrink-0">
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

        <div className="flex-1 overflow-y-auto px-4 md:px-7 pb-8 pt-2 space-y-6">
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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {LAYOUT_CHOICES.map(({ id, label, desc }) => {
                    const active = layout === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onLayoutChange(id)}
                        className="rounded-2xl p-3 space-y-2.5 text-left niu-hover-surface"
                        style={{ backgroundColor: t.bgChrome, border: `2px solid ${active ? t.blue : t.borderSubtle}` }}
                      >
                        <LayoutPreview sidebars={id === 'default'} paneGaps={paneGaps} t={t} />
                        <div className="text-sm font-semibold" style={{ color: t.textPrimary }}>
                          {label}
                          {active && <span style={{ color: t.blue }}> · selected</span>}
                        </div>
                        <div className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                          {desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div
                  className="rounded-2xl overflow-hidden"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                >
                  <div className="px-4 py-3.5 space-y-3">
                    <div className="flex items-center gap-2 text-[11px]" style={{ color: t.textMuted }}>
                      <span className="font-medium" style={{ color: t.textSecondary }}>
                        Pane options
                      </span>
                      <span>Applies to every layout</span>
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
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-xs font-semibold" style={{ color: t.textPrimary }}>
                          Suggest switching to ADE
                        </div>
                        <div className="text-[11px]" style={{ color: t.textMuted }}>
                          Offer ADE (Ctrl+Space, &gt;) when returning to Workspace or changing sessions in another view
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={adeSuggestions}
                        aria-label="Suggest switching to ADE"
                        onClick={() => onAdeSuggestionsChange(!adeSuggestions)}
                        className="w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                        style={{
                          backgroundColor: adeSuggestions ? t.blue : t.bgElevated,
                          justifyContent: adeSuggestions ? 'flex-end' : 'flex-start',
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
                        Applied across the IDE UI and all agent TUIs
                      </div>
                    </div>
                    <select
                      aria-label="IDE Font"
                      value={fontId}
                      onChange={(e) => onFontChange(e.target.value)}
                      className="rounded-lg px-3 py-1.5 text-xs cursor-pointer min-w-0 sm:min-w-[220px]"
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
                        className="rounded-lg px-2.5 py-1 text-xs cursor-pointer"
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
                  {Object.values(THEMES).map((thm) => {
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
                          placeholder="e.g. SSH Remote"
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs"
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
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono"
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
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono"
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
                            className="px-2 py-1.5 rounded-lg text-xs shrink-0"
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
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono"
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
                          aria-label={`Discover / refresh projects on ${m.name}`}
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
                              const count = sessions.filter(s => s.workspace_mode === 'directory' && s.machine_id === m.id).length;
                              const ok = await askConfirm({
                                title: `Remove SSH machine "${m.name}"?`,
                                detail: `${count} directory session(s) use this machine. Their history will remain available.`,
                                confirmLabel: 'Remove',
                                danger: true,
                              });
                              if (!ok) return;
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
                            aria-label={`Remove ${m.name}`}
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


          {/* ======================== ALERTS TAB ======================== */}
          {activeTab === 'alerts' && (
            <div className="space-y-6 max-w-2xl">
              <section className="space-y-3">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
                  Alerts
                </h2>
                <div
                  className="rounded-2xl p-4"
                  style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
                >
                  <div className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                    Agents that block for approval or require your input automatically surface under{' '}
                    <strong style={{ color: t.textPrimary }}>ATTENTION NEEDED</strong> in the workspace sidebar.
                  </div>
                </div>
              </section>

              <DiscordNotificationsSection t={t} />
            </div>
          )}

          <HealthcheckPanel
            active={activeTab === 'health'}
            report={healthReport}
            busy={healthBusy}
            error={healthError}
            includeOptional={healthOptional}
            setIncludeOptional={setHealthOptional}
            onRunCheck={onRunHealthcheck}
            onRunFix={onRunHealthcheckFix}
            t={t}
          />
          <UpdatesSettings onRunInTerminal={onRunInTerminal} active={activeTab === 'updates'} t={t} onNotify={onNotify} />

          {activeTab === 'worktrees' && (
            <div className="space-y-6">
              <WorktreeUsage machines={machines} t={t} />
              <section className="space-y-3 max-w-2xl">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Commit Message Formats</h2>
                <p className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                  If a repository contains a <code>.gitmessage</code> file, it takes precedence. Otherwise, the domain
                  format below is used (leave blank for Conventional Commits 1.0.0).
                </p>
                <CommitFormatEditors t={t} />
              </section>
              <section className="space-y-3 max-w-2xl">
                <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Skills Repository</h2>
                <p className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
                  Configure the Git repository used to sync shared skills and daily usage metrics.
                </p>
                <SkillsRepositorySettings t={t} onNotify={onNotify} />
              </section>
              <VaultSyncSettings t={t} onNotify={onNotify} />
            </div>
          )}
          {activeTab === 'security' && <SecuritySettings t={t} />}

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
      {confirmDialog}
    </div>
  );
}

type CommitFormat = { label: string; template: string };
type CommitFormats = Record<DomainName, CommitFormat>;
const formatsUrl = '/api/config/commit-formats';
const formatDomains: DomainName[] = ['WORK', 'PERSONAL', 'EXTRAS'];

async function requestFormats(init?: RequestInit): Promise<CommitFormats> {
  const res = await hubFetch<CommitFormats | { formats: CommitFormats }>(formatsUrl, init);
  return 'formats' in res ? res.formats : res;
}

export function CommitFormatEditors({ t, domain, onSaved }: {
  t: ThemeTokens;
  domain?: DomainName;
  onSaved?: () => void;
}) {
  const [formats, setFormats] = useState<CommitFormats | null>(null);
  const [saving, setSaving] = useState<DomainName | null>(null);
  const [saved, setSaved] = useState<Partial<Record<DomainName, boolean>>>({});
  const [expanded, setExpanded] = useState<Partial<Record<DomainName, boolean>>>({});
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    requestFormats().then(
      data => { if (active) setFormats(data); },
      err => { if (active) setError(String(err)); },
    );
    return () => { active = false; };
  }, [retry]);

  function edit(name: DomainName, patch: Partial<CommitFormat>) {
    setFormats(prev => prev && { ...prev, [name]: { ...prev[name], ...patch } });
    setSaved(prev => ({ ...prev, [name]: false }));
  }

  async function save(name: DomainName) {
    if (!formats || saving) return;
    setSaving(name);
    setSaved(prev => ({ ...prev, [name]: false }));
    setError('');
    try {
      // PUT replaces all domains. Keep other drafts local and preserve their latest server values.
      const latest = await requestFormats();
      const result = await requestFormats({
        method: 'PUT',
        body: JSON.stringify({ ...latest, [name]: formats[name] }),
      });
      setFormats(prev => prev && { ...prev, [name]: result[name] });
      setSaved(prev => ({ ...prev, [name]: true }));
      onSaved?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(null);
    }
  }

  const fieldStyle = { backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary };
  return (
    <div className="space-y-2 text-xs" style={{ color: t.textSecondary }}>
      {!formats && !error && <div role="status">Loading commit formats…</div>}
      {formats && (domain ? [domain] : formatDomains).map(name => {
        const isOpen = Boolean(domain) || Boolean(expanded[name]);
        const currentLabel = formats[name].label.trim() || 'Conventional Commits';
        const hasCustom = Boolean(formats[name].template.trim());
        return (
          <fieldset key={name} disabled={saving === name} className="min-w-0 rounded-lg overflow-hidden"
            style={{ border: `1px solid ${t.borderSubtle}`, backgroundColor: t.bgChrome }}>
            {domain ? (
              <legend className="px-3 pt-2 font-semibold" style={{ color: t.textPrimary }}>{name}</legend>
            ) : (
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setExpanded(prev => ({ ...prev, [name]: !prev[name] }))}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left niu-hover-surface transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
                  )}
                  <span className="font-semibold shrink-0" style={{ color: t.textPrimary }}>{name}</span>
                  <span className="truncate font-mono text-[11px]" style={{ color: t.textMuted }}>
                    · {currentLabel}
                  </span>
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  {hasCustom && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{ backgroundColor: `${t.cyan}18`, color: t.cyan }}>
                      Custom
                    </span>
                  )}
                  {saved[name] && <span role="status" style={{ color: t.green }}>Saved</span>}
                </span>
              </button>
            )}
            {isOpen && (
              <div className={domain ? 'p-3 pt-2 space-y-2' : 'px-3 pb-3 pt-2 space-y-2'}
                style={domain ? undefined : { borderTop: `1px solid ${t.borderSubtle}` }}>
                <label className="block">
                  Label
                  <input className="block w-full mt-1 rounded-md px-2 py-1.5" style={fieldStyle}
                    placeholder="Conventional Commits" value={formats[name].label}
                    onChange={e => edit(name, { label: e.target.value })} />
                </label>
                <label className="block">
                  Template / Instructions
                  <textarea rows={domain ? 3 : 5} className="block w-full mt-1 rounded-md p-2 resize-y font-mono"
                    style={fieldStyle} placeholder="Leave blank for Conventional Commits 1.0.0"
                    value={formats[name].template} onChange={e => edit(name, { template: e.target.value })} />
                </label>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={!!saving} onClick={() => void save(name)}
                    className="rounded-md px-3 py-1.5 font-semibold disabled:opacity-50 niu-hover-surface"
                    style={{ color: t.cyan, backgroundColor: `${t.cyan}1f` }}>
                    {saving === name ? 'Saving…' : 'Save'}
                  </button>
                  {saved[name] && <span role="status" style={{ color: t.green }}>Saved</span>}
                </div>
              </div>
            )}
          </fieldset>
        );
      })}
      {error && (
        <div role="alert" style={{ color: t.red }}>
          {error}
          {!formats && <button type="button" className="ml-2 underline" onClick={() => {
            setError('');
            setRetry(n => n + 1);
          }}>Retry</button>}
        </div>
      )}
    </div>
  );
}

function SkillsRepositorySettings({
  t,
  onNotify,
}: {
  t: ThemeTokens;
  onNotify: (message: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, setSaving] = useState<null | 'save' | 'save_sync'>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [autoSyncOnStartup, setAutoSyncOnStartup] = useState(true);
  const [autoPushOnEdit, setAutoPushOnEdit] = useState(true);
  const [metricsEnabled, setMetricsEnabled] = useState(true);
  const [eodLocalTime, setEodLocalTime] = useState('23:55');
  const [catchUpOnStartup, setCatchUpOnStartup] = useState(true);
  const [authorName, setAuthorName] = useState('9hub');
  const [authorEmail, setAuthorEmail] = useState('9hub@local');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    hubFetch<SkillsConfigFile>('/api/skills/config')
      .then((cfg) => {
        if (!active) return;
        setRepoUrl(cfg.repoUrl ?? '');
        setBranch(cfg.branch || 'main');
        setAutoSyncOnStartup(Boolean(cfg.autoSyncOnStartup));
        setAutoPushOnEdit(Boolean(cfg.autoPushOnEdit));
        setMetricsEnabled(Boolean(cfg.metricsSync?.enabled ?? true));
        setEodLocalTime(cfg.metricsSync?.eodLocalTime || '23:55');
        setCatchUpOnStartup(Boolean(cfg.metricsSync?.catchUpOnStartup ?? true));
        setAuthorName(cfg.gitAuthor?.name ?? '9hub');
        setAuthorEmail(cfg.gitAuthor?.email ?? '9hub@local');
        setLoadedOnce(true);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          `Failed to load repository settings: ${err instanceof Error ? err.message : String(err)}`
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [retry]);

  const handleSave = async (syncAfterSave: boolean) => {
    if (loading || saving) return;
    setError(null);
    setStatusMessage(null);
    setSaving(syncAfterSave ? 'save_sync' : 'save');
    try {
      const payload: Partial<SkillsConfigFile> = {
        repoUrl: repoUrl.trim(),
        branch: branch.trim() || 'main',
        autoSyncOnStartup,
        autoPushOnEdit,
        metricsSync: {
          enabled: metricsEnabled,
          eodLocalTime: eodLocalTime.trim(),
          catchUpOnStartup,
        },
        gitAuthor: {
          name: authorName.trim(),
          email: authorEmail.trim(),
        },
      };
      await hubFetch<{ config: SkillsConfigFile; sync: SkillsSyncStatus }>('/api/skills/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });

      if (syncAfterSave) {
        const syncRes = await hubFetch<{ sync?: SkillsSyncStatus }>('/api/skills/sync', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        if (
          syncRes.sync?.state === 'error' ||
          syncRes.sync?.state === 'offline' ||
          syncRes.sync?.state === 'conflict'
        ) {
          setError(
            syncRes.sync.lastError || `Settings saved, but sync failed (${syncRes.sync.state})`
          );
          return;
        }
        setStatusMessage('Saved & synced');
        onNotify('Skills repository settings saved & synced');
      } else {
        setStatusMessage('Saved');
        onNotify('Skills repository settings saved');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const fieldStyle = {
    backgroundColor: t.bgMain,
    border: `1px solid ${t.border}`,
    color: t.textPrimary,
  };

  return (
    <div
      className="rounded-xl p-4 space-y-4 text-xs"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
    >
      {error && (
        <div
          role="alert"
          className="rounded-lg px-3 py-2 text-[11px] flex items-center justify-between gap-2 break-all"
          style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
        >
          <span>{error}</span>
          {!loadedOnce && (
            <button
              type="button"
              onClick={() => setRetry((n) => n + 1)}
              className="underline shrink-0"
              style={{ color: t.red }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div role="status" className="py-3" style={{ color: t.textMuted }}>
          Loading repository settings…
        </div>
      ) : (
        <>
          {/* Repository URL & Branch */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <label htmlFor="skills-cfg-repo-url" className="block text-[11px]" style={{ color: t.textSecondary }}>
                Repository URL
              </label>
              <input
                id="skills-cfg-repo-url"
                type="text"
                value={repoUrl}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  setStatusMessage(null);
                }}
                placeholder="git@github.com:user/niu-skills.git"
                className="w-full rounded-md px-2.5 py-1.5 font-mono"
                style={fieldStyle}
              />
              <p className="text-[10.5px] leading-snug" style={{ color: t.textMuted }}>
                Use an SSH URL (git@github.com:...) or a configured git credential helper for non-interactive push.
              </p>
            </div>
            <div className="space-y-1">
              <label htmlFor="skills-cfg-branch" className="block text-[11px]" style={{ color: t.textSecondary }}>
                Branch
              </label>
              <input
                id="skills-cfg-branch"
                type="text"
                value={branch}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setStatusMessage(null);
                }}
                placeholder="main"
                className="w-full rounded-md px-2.5 py-1.5 font-mono"
                style={fieldStyle}
              />
            </div>
          </div>

          {/* Sync Behavior */}
          <div className="pt-3 space-y-2.5" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <div className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>
              Sync Behavior
            </div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span style={{ color: t.textSecondary }}>Auto-sync on startup</span>
              <button
                type="button"
                role="switch"
                aria-checked={autoSyncOnStartup}
                onClick={() => {
                  setAutoSyncOnStartup((v) => !v);
                  setStatusMessage(null);
                }}
                className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                style={{
                  backgroundColor: autoSyncOnStartup ? t.blue : t.bgElevated,
                  justifyContent: autoSyncOnStartup ? 'flex-end' : 'flex-start',
                }}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
              </button>
            </label>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span style={{ color: t.textSecondary }}>Auto-push on create/edit/delete</span>
              <button
                type="button"
                role="switch"
                aria-checked={autoPushOnEdit}
                onClick={() => {
                  setAutoPushOnEdit((v) => !v);
                  setStatusMessage(null);
                }}
                className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                style={{
                  backgroundColor: autoPushOnEdit ? t.blue : t.bgElevated,
                  justifyContent: autoPushOnEdit ? 'flex-end' : 'flex-start',
                }}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
              </button>
            </label>
          </div>

          {/* Daily Usage Metrics Sync */}
          <div className="pt-3 space-y-2.5" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <div className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>
              Daily Usage Metrics Sync
            </div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span style={{ color: t.textSecondary }}>Enable daily usage metrics sync</span>
              <button
                type="button"
                role="switch"
                aria-checked={metricsEnabled}
                onClick={() => {
                  setMetricsEnabled((v) => !v);
                  setStatusMessage(null);
                }}
                className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                style={{
                  backgroundColor: metricsEnabled ? t.blue : t.bgElevated,
                  justifyContent: metricsEnabled ? 'flex-end' : 'flex-start',
                }}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
              </button>
            </label>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="skills-cfg-eod-time" style={{ color: t.textSecondary }}>
                EOD local flush time (HH:MM)
              </label>
              <input
                id="skills-cfg-eod-time"
                type="text"
                value={eodLocalTime}
                onChange={(e) => {
                  setEodLocalTime(e.target.value);
                  setStatusMessage(null);
                }}
                placeholder="23:55"
                disabled={!metricsEnabled}
                className="w-24 rounded-md px-2 py-1 font-mono text-center disabled:opacity-50"
                style={fieldStyle}
              />
            </div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span style={{ color: t.textSecondary }}>Catch up missed flush on startup</span>
              <button
                type="button"
                role="switch"
                aria-checked={catchUpOnStartup}
                disabled={!metricsEnabled}
                onClick={() => {
                  setCatchUpOnStartup((v) => !v);
                  setStatusMessage(null);
                }}
                className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center disabled:opacity-50"
                style={{
                  backgroundColor: catchUpOnStartup ? t.blue : t.bgElevated,
                  justifyContent: catchUpOnStartup ? 'flex-end' : 'flex-start',
                }}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
              </button>
            </label>
          </div>

          {/* Git Author */}
          <div className="pt-3 space-y-2.5" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <div className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>
              Git Author
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="skills-cfg-author-name" className="block text-[11px]" style={{ color: t.textSecondary }}>
                  Name
                </label>
                <input
                  id="skills-cfg-author-name"
                  type="text"
                  value={authorName}
                  onChange={(e) => {
                    setAuthorName(e.target.value);
                    setStatusMessage(null);
                  }}
                  placeholder="9hub"
                  className="w-full rounded-md px-2.5 py-1.5"
                  style={fieldStyle}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="skills-cfg-author-email" className="block text-[11px]" style={{ color: t.textSecondary }}>
                  Email
                </label>
                <input
                  id="skills-cfg-author-email"
                  type="text"
                  value={authorEmail}
                  onChange={(e) => {
                    setAuthorEmail(e.target.value);
                    setStatusMessage(null);
                  }}
                  placeholder="9hub@local"
                  className="w-full rounded-md px-2.5 py-1.5"
                  style={fieldStyle}
                />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div
            className="pt-3 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: `1px solid ${t.borderSubtle}` }}
          >
            <div className="min-h-[1rem]">
              {statusMessage && (
                <span role="status" className="text-[11px] font-medium" style={{ color: t.green }}>
                  {statusMessage}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={loading || Boolean(saving) || !repoUrl.trim()}
                onClick={() => void handleSave(false)}
                className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50 niu-hover-surface"
                style={{
                  backgroundColor: t.bgMain,
                  color: t.textPrimary,
                  border: `1px solid ${t.border}`,
                }}
              >
                {saving === 'save' ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                disabled={loading || Boolean(saving) || !repoUrl.trim()}
                onClick={() => void handleSave(true)}
                className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${saving === 'save_sync' ? 'animate-spin' : ''}`} />
                {saving === 'save_sync' ? 'Saving & Syncing…' : 'Save & Sync'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
