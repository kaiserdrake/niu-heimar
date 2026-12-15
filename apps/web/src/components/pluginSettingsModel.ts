import type { DomainName } from '@9hub/plugin-sdk';
import type { SettingsTabId } from '../views/SettingsView';

export const VALID_SETTINGS_TABS: ReadonlySet<SettingsTabId> = new Set([
  'look', 'machines', 'worktrees', 'plugins', 'alerts', 'health', 'updates', 'privacy', 'security',
]);

export function parseSettingsHash(hash: string, fallback: SettingsTabId = 'look') {
  const [head, tab] = hash.replace(/^#\/?/, '').trim().split('/');
  if (head !== 'settings') return null;
  return { tab: VALID_SETTINGS_TABS.has(tab as SettingsTabId) ? tab as SettingsTabId : fallback };
}

export function settingsHash(tab: SettingsTabId) {
  return '#/settings/' + tab;
}

export function toggleDomain(domains: DomainName[], domain: DomainName) {
  return domains.includes(domain) ? domains.filter(d => d !== domain) : [...domains, domain];
}

export function urlPluginForm(name: string, url: string, domains: DomainName[], allowSiteStorage: boolean) {
  return { name: name.trim(), url: url.trim(), domains, allowedInWork: domains.includes('WORK'), allowSiteStorage };
}
