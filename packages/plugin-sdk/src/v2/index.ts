// Protocol v2 and the manifest of installed plugins. No React and no DOM, so both the hub (Node)
// and the web app can use it.

export const SDK_VERSION = '2.0.0';

export * from '../commands.js';
export {
  CAPABILITIES, DOMAINS, isDisplayText, isSemver, PLUGIN_ID, shortcutKey,
  type AdeCardAccent, type AdeCardIcon, type AdeCardPlacement, type AdeCardStatus, type AgentTarget,
  type Capability, type DomainName, type SkillRecord, type ThemeInfo, type ThemeTokens,
} from '../shared.js';
export { isPlainObject, measurePayload, type PayloadSize } from './check.js';
export * from './gate.js';
export * from './host.js';
export * from './limits.js';
export * from './manifest.js';
export * from './protocol.js';
export * from './shortcuts.js';
export type * from './types.js';
