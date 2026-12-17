import type { ProviderModelOption } from './types.js';

export interface ModelFamilyInfo {
  family: string;
  version: number[];
  versionFromDate?: boolean;
  qualifier?: ProviderModelOption['qualifier'];
  effortSuffix?: string;
}

export interface ModelFamilyMetadata {
  line?: string | null;
  family?: string;
  version?: number[];
  createdAt?: string;
}

const EFFORTS = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const PREVIEWS = new Set(['preview', 'exp', 'experimental', 'beta', 'alpha', 'rc']);
const VERSION_TOKEN = /^v?\d+(?:\.\d+)*$/;
const DATE_TOKEN = /^\d{8}$/;
const ISO_DATE_TOKENS = /-(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?=-|$)/g;
const MODEL_ID = /^([a-z][a-z0-9._-]*\/)?[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/;

function comparableVersion(version: number[]): boolean {
  return version.length > 0 && version.every((part) => Number.isSafeInteger(part) && part >= 0);
}

export function parseModelFamily(providerId: string, id: string, meta?: ModelFamilyMetadata): ModelFamilyInfo | undefined {
  if (providerId === 'ollama') return undefined;
  const normalized = id.toLowerCase();
  const declaredFamily = (providerId === 'claude' ? meta?.line?.trim() : undefined) || meta?.family?.trim();
  const canParseId = MODEL_ID.test(normalized);
  if (!canParseId && !declaredFamily) return undefined;

  const separator = normalized.indexOf('/') + 1;
  const namespace = normalized.slice(0, separator);
  const tokens = canParseId ? normalized.slice(separator).replace(ISO_DATE_TOKENS, '-$1$2$3').split('-') : [];
  const last = tokens.at(-1);
  const effortSuffix = last && EFFORTS.has(last) ? tokens.pop() : undefined;
  const familyTokens: string[] = [];
  const version: number[] = [];
  let qualifier: ModelFamilyInfo['qualifier'];
  let lastVersionIndex = -1;
  let ambiguous = false;

  for (const [index, token] of tokens.entries()) {
    if (PREVIEWS.has(token)) {
      qualifier = 'preview';
    } else if (DATE_TOKEN.test(token)) {
      qualifier ??= 'dated';
    } else if (token === 'latest') {
      qualifier ??= 'latest';
    } else if (token === 'free') {
      continue;
    } else if (VERSION_TOKEN.test(token)) {
      if (version.length && index !== lastVersionIndex + 1) ambiguous = true;
      // A 4-digit part is a snapshot such as 0613, not a minor version. Never hide models on that guess.
      if (token.split('.').some((part) => part.replace(/^v/, '').length >= 4)) ambiguous = true;
      version.push(...token.replace(/^v/, '').split('.').map(Number));
      lastVersionIndex = index;
    } else {
      familyTokens.push(token);
    }
  }

  const family = declaredFamily || familyTokens.join('-');
  if (!family) return undefined;
  const key = { family: namespace && !family.includes('/') ? namespace + family : family, qualifier, effortSuffix };
  if (meta?.version && comparableVersion(meta.version)) return { ...key, version: meta.version };
  if (!ambiguous && comparableVersion(version)) return { ...key, version };
  if (!canParseId || version.length || !declaredFamily || !meta?.createdAt) return undefined;
  const timestamp = Date.parse(meta.createdAt);
  if (!Number.isFinite(timestamp) || timestamp < 0) return undefined;
  return { ...key, version: [timestamp], versionFromDate: true };
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

type VersionedModel = ProviderModelOption & { version: number[] };

function isVersioned(model: ProviderModelOption): model is VersionedModel {
  return Boolean(model.family && model.version && comparableVersion(model.version));
}

function effortGroup(model: ProviderModelOption): string {
  return model.effortSuffix ? model.value.slice(0, -model.effortSuffix.length - 1) : model.value;
}

function hideOlderTies(models: VersionedModel[], hidden: Set<ProviderModelOption>): void {
  if (models.length < 2) return;
  const groups = new Map<string, { models: VersionedModel[]; dates: number[] }>();
  for (const model of models) {
    const group = effortGroup(model);
    const entry = groups.get(group) ?? { models: [], dates: [] };
    entry.models.push(model);
    entry.dates.push(Date.parse(model.createdAt ?? ''));
    groups.set(group, entry);
  }
  const datedGroups = [...groups.values()].filter(({ dates }) => dates.every(Number.isFinite))
    .map(({ models, dates }) => ({ models, latest: Math.max(...dates) }));
  const latest = Math.max(...datedGroups.map((group) => group.latest));
  for (const group of datedGroups) {
    if (group.latest < latest) group.models.forEach((model) => hidden.add(model));
  }
}

export function applyLatestOnly(models: readonly ProviderModelOption[]): {
  keep: ProviderModelOption[];
  hidden: ProviderModelOption[];
} {
  const families = new Map<string, VersionedModel[]>();
  for (const model of models) {
    if (!isVersioned(model)) continue;
    const key = JSON.stringify([model.family, model.versionFromDate === true]);
    const members = families.get(key) ?? [];
    members.push(model);
    families.set(key, members);
  }

  const hidden = new Set<ProviderModelOption>();
  for (const members of families.values()) {
    let newestStable: VersionedModel | undefined;
    let newestPreview: VersionedModel | undefined;
    for (const model of members) {
      if (model.qualifier === 'preview') {
        if (!newestPreview || compareVersions(model.version, newestPreview.version) > 0) newestPreview = model;
      } else if (!newestStable || compareVersions(model.version, newestStable.version) > 0) {
        newestStable = model;
      }
    }

    const bestStable: VersionedModel[] = [];
    const previewsByVersion = new Map<string, VersionedModel[]>();
    for (const model of members) {
      if (model.qualifier === 'preview') {
        if ((newestStable && compareVersions(model.version, newestStable.version) <= 0) ||
            (!newestStable && newestPreview && compareVersions(model.version, newestPreview.version) < 0)) {
          hidden.add(model);
        } else {
          const version = model.version.join('.').replace(/(?:\.0)+$/, '');
          const previews = previewsByVersion.get(version) ?? [];
          previews.push(model);
          previewsByVersion.set(version, previews);
        }
      } else if (newestStable && compareVersions(model.version, newestStable.version) < 0) {
        hidden.add(model);
      } else {
        bestStable.push(model);
      }
    }
    hideOlderTies(bestStable, hidden);
    for (const previews of previewsByVersion.values()) hideOlderTies(previews, hidden);
  }

  return {
    keep: models.filter((model) => !hidden.has(model)),
    hidden: models.filter((model) => hidden.has(model)),
  };
}
