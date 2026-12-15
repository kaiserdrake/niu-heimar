import type { DomainName, PluginManifest, PluginPanel } from '@9hub/plugin-sdk';

export interface PluginState {
  enabled?: boolean;
  domains?: DomainName[];
  allowedInWork?: boolean;
  allowSiteStorage?: boolean;
}
export type AddPlugin = Omit<PluginState, 'enabled'> & { name: string; url: string };
export interface PluginConfig {
  plugins: Array<Omit<PluginManifest, 'panels' | 'commands' | 'imageActions' | 'settings'> & {
    panels: { type: 'iframe'; id: string; url: string; title?: string }[];
  }>;
  state: Record<string, PluginState>;
}
export interface PluginRow {
  manifest: PluginManifest & { sourceRevision?: string; source?: { repository: string; commit: string; version: string } };
  source: 'builtin' | 'user';
  state: PluginState;
  enabled: boolean;
  active: boolean;
  incompatible?: string;
  version: string;
  capabilities: PluginManifest['capabilities'];
  domains: DomainName[];
}
export interface RegisteredPanel {
  id: string;
  title: string;
  row: PluginRow;
  panel: PluginPanel;
}
