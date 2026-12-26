import type { DomainName } from '@9hub/plugin-sdk';
import type { SettingsTabId } from '../views/SettingsView';

export const VALID_SETTINGS_TABS: ReadonlySet<SettingsTabId> = new Set([
  'look', 'machines', 'worktrees', 'alerts', 'health', 'updates', 'privacy', 'security',
]);

export function parseSettingsHash(hash: string, fallback: SettingsTabId = 'look') {
  const [head, tab] = hash.replace(/^#\/?/, '').trim().split('/');
  if (head !== 'settings') return null;
  // Vault Sync moved into Git Integration; old bookmarks still land on it.
  if (tab === 'vaultsync') return { tab: 'worktrees' as SettingsTabId };
  return { tab: VALID_SETTINGS_TABS.has(tab as SettingsTabId) ? tab as SettingsTabId : fallback };
}

export function settingsHash(tab: SettingsTabId) {
  return '#/settings/' + tab;
}

export function toggleDomain(domains: DomainName[], domain: DomainName) {
  return domains.includes(domain) ? domains.filter(d => d !== domain) : [...domains, domain];
}
