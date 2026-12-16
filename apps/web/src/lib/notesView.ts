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
}

export const VIEW_STATUSES: ViewStatus[] = ['review', 'approved', 'rejected', 'changes_requested'];

export const LEGACY_SCOPE_KEY = 'niu:notes:scope';
export const viewKey = (surface: NotesSurface, domain: DomainName) => `niu:notes:view:v1:${surface}:${domain}`;

export interface ViewContext {
  hasSession?: boolean;
  hasProject?: boolean;
}

/** Sidebar: narrowest available context first. Full view: a browsing surface, so everything. */
export function defaultView(surface: NotesSurface, ctx: ViewContext = {}): ViewState {
  const scope: NoteScope = surface === 'full' ? 'all' : ctx.hasProject ? 'project' : ctx.hasSession ? 'session' : 'all';
  return { scope, type: 'both', statuses: [], group: 'folder' };
}

/** A saved scope that this context cannot honour is shown as the best available one; saved data is untouched. */
export function effectiveScope(scope: NoteScope, ctx: ViewContext): NoteScope {
  if (scope === 'session') return ctx.hasSession ? 'session' : 'all';
  if (scope === 'project') return ctx.hasProject || ctx.hasSession ? 'project' : 'all';
  return 'all';
}

/** Enforces the invariants: statuses only with proposals; a status implies proposals. */
export function normalizeView(view: ViewState): ViewState {
  const statuses = VIEW_STATUSES.filter((s) => view.statuses.includes(s));
  if (view.type === 'notes') return { ...view, statuses: [] };
  return { ...view, type: statuses.length ? 'proposals' : view.type, statuses };
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

/** Returns undefined for anything that is not a well-formed record. */
export function parseView(raw: unknown): ViewState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const scope = oneOf(r.scope, ['session', 'project', 'all'] as const);
  const type = oneOf(r.type, ['both', 'notes', 'proposals'] as const);
  const group = oneOf(r.group, ['folder', 'recent'] as const);
  if (!scope || !type || !group || !Array.isArray(r.statuses)) return undefined;
  const statuses = r.statuses.filter((s): s is ViewStatus => !!oneOf(s, VIEW_STATUSES));
  return normalizeView({ scope, type, group, statuses });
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
  const base = defaultView(surface, ctx);
  const saved = read(viewKey(surface, domain));
  if (saved !== null) {
    try {
      const parsed = parseView(JSON.parse(saved));
      if (parsed) return parsed;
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
    localStorage.setItem(viewKey(surface, domain), JSON.stringify(normalizeView(view)));
  } catch {
    // Keep the in-memory preference.
  }
}
