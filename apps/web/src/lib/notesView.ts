import type { DomainName } from '../types';

export type NoteScope = 'session' | 'project' | 'all';
export type NoteType = 'both' | 'notes' | 'proposals';
export type NoteGroup = 'folder' | 'recent';
export type ViewStatus = 'review' | 'approved' | 'rejected' | 'changes_requested';
export type NotesSurface = 'sidebar' | 'full';

export interface ViewState {
  scope: NoteScope;
  type: NoteType;
  /** Statuses OR together; non-empty only when type is `proposals`. */
  statuses: ViewStatus[];
  group: NoteGroup;
  /** Domains shown, in canonical order; never empty. Only domains `selectableDomains` allows are honoured. */
  domains: DomainName[];
}

export const ALL_DOMAINS: DomainName[] = ['PERSONAL', 'EXTRAS', 'WORK'];

/**
 * What a session may pick from. Every session may pick every domain. A WORK session is still isolated:
 * for PERSONAL and EXTRAS the hub returns only their Wiki, never their notes or proposals.
 */
export const selectableDomains = (_active: DomainName): DomainName[] => [...ALL_DOMAINS];

/** What a session shows until the user chooses otherwise (unsorted notes arrive with PERSONAL and EXTRAS; a WORK session gets only their Wiki). */
export const defaultDomains = (active: DomainName): DomainName[] => active === 'WORK' ? [...ALL_DOMAINS] : ['PERSONAL', 'EXTRAS'];

/**
 * A proposal awaiting review, as counted by the Notes badge and listed under "For review". It spans every
 * domain, except that a WORK session stays isolated to WORK.
 */
export const isPendingReview = (isProposal: boolean, status: string, domain: string, active: DomainName) =>
  isProposal && status === 'review' && (active !== 'WORK' || domain === 'WORK');

export const sameDomains = (a: DomainName[], b: DomainName[]) => a.length === b.length && a.every((d) => b.includes(d));

/** Canonical order, deduplicated, limited to what this session may select; empty falls back to the default. */
export function effectiveDomains(selected: DomainName[] | undefined, active: DomainName): DomainName[] {
  const allowed = selectableDomains(active);
  const picked = ALL_DOMAINS.filter((d) => allowed.includes(d) && selected?.includes(d));
  return picked.length ? picked : defaultDomains(active);
}

export const VIEW_STATUSES: ViewStatus[] = ['review', 'approved', 'rejected', 'changes_requested'];

export const LEGACY_SCOPE_KEY = 'niu:notes:scope';
export const viewKey = (surface: NotesSurface, domain: DomainName) => `niu:notes:view:v1:${surface}:${domain}`;

export interface ViewContext {
  hasSession?: boolean;
  hasProject?: boolean;
  /** The session's domain; decides the default domain selection. Defaults to PERSONAL. */
  domain?: DomainName;
}

/** Sidebar: narrowest available context first. Full view: a browsing surface, so everything. */
export function defaultView(surface: NotesSurface, ctx: ViewContext = {}): ViewState {
  const scope: NoteScope = surface === 'full' ? 'all' : ctx.hasProject ? 'project' : ctx.hasSession ? 'session' : 'all';
  return { scope, type: 'both', statuses: [], group: 'folder', domains: defaultDomains(ctx.domain ?? 'PERSONAL') };
}

/** A saved scope that this context cannot honour is shown as the best available one; saved data is untouched. */
export function effectiveScope(scope: NoteScope, ctx: ViewContext): NoteScope {
  if (scope === 'session') return ctx.hasSession ? 'session' : 'all';
  if (scope === 'project') return ctx.hasProject || ctx.hasSession ? 'project' : 'all';
  return 'all';
}

/**
 * Enforces the invariants: statuses only with proposals; a status implies proposals; domains are
 * canonical and never empty (an empty or missing selection becomes the default for `active`).
 */
export function normalizeView(view: ViewState, active: DomainName = 'PERSONAL'): ViewState {
  const statuses = VIEW_STATUSES.filter((s) => view.statuses.includes(s));
  const picked = ALL_DOMAINS.filter((d) => view.domains?.includes(d));
  const domains = picked.length ? picked : defaultDomains(active);
  if (view.type === 'notes') return { ...view, statuses: [], domains };
  return { ...view, type: statuses.length ? 'proposals' : view.type, statuses, domains };
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

/** Returns undefined for anything that is not a well-formed record. A record without `domains` (saved before the Domain filter) gets the default for `active`. */
export function parseView(raw: unknown, active: DomainName = 'PERSONAL'): ViewState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const scope = oneOf(r.scope, ['session', 'project', 'all'] as const);
  const type = oneOf(r.type, ['both', 'notes', 'proposals'] as const);
  const group = oneOf(r.group, ['folder', 'recent'] as const);
  if (!scope || !type || !group || !Array.isArray(r.statuses)) return undefined;
  const statuses = r.statuses.filter((s): s is ViewStatus => !!oneOf(s, VIEW_STATUSES));
  const domains = Array.isArray(r.domains) ? r.domains.filter((d): d is DomainName => !!oneOf(d, ALL_DOMAINS)) : [];
  return normalizeView({ scope, type, group, statuses, domains }, active);
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage may be denied
  }
}

/** Loads the saved view; seeds scope from the legacy global key when no v1 record exists. */
export function loadView(surface: NotesSurface, domain: DomainName, ctx: ViewContext = {}): ViewState {
  const base = defaultView(surface, { ...ctx, domain });
  const saved = read(viewKey(surface, domain));
  if (saved !== null) {
    try {
      const parsed = parseView(JSON.parse(saved), domain);
      // Before wikis were shared, a WORK view was always saved as WORK only; show the shared wikis once.
      if (parsed) return domain === 'WORK' && sameDomains(parsed.domains, ['WORK']) ? { ...parsed, domains: defaultDomains('WORK') } : parsed;
    } catch {
      // Malformed JSON falls through to defaults.
    }
  }
  const legacy = read(LEGACY_SCOPE_KEY);
  if (surface === 'sidebar' && (legacy === 'session' || legacy === 'project' || legacy === 'all')) {
    return { ...base, scope: legacy };
  }
  return base;
}

/** The legacy key is intentionally never removed (rollback safety). */
export function saveView(surface: NotesSurface, domain: DomainName, view: ViewState): void {
  try {
    localStorage.setItem(viewKey(surface, domain), JSON.stringify(normalizeView(view, domain)));
  } catch {
    // Keep the in-memory preference.
  }
}
