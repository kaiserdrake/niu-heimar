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
/** A sidebar panel: of a built-in plugin, or a surface frame of an installed one. */
export type RegisteredPanel = { id: string; title: string } & (
  | { row: PluginRow; panel: { type: 'react'; render: Extract<PluginPanel, { type: 'component' }>['render'] } }
  | { pluginId: string; pluginName: string; surfaceId: string }
);
