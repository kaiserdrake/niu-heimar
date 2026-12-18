import type { DomainName, PluginManifest, PluginPanel } from '@9hub/plugin-sdk';

export interface PluginState {
  enabled?: boolean;
  domains?: DomainName[];
  allowedInWork?: boolean;
}
export interface PluginConfig {
  state: Record<string, PluginState>;
}
export interface PluginRow {
  manifest: PluginManifest & { sourceRevision?: string; source?: { repository: string; commit: string; version: string } };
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
  panel: { type: 'react'; render: Extract<PluginPanel, { type: 'component' }>['render'] };
}
