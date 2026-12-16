import type { DomainName } from '../types';
import { ALL_DOMAINS, defaultDomains, effectiveDomains, normalizeView, sameDomains, selectableDomains, VIEW_STATUSES, type NoteGroup, type NoteScope, type NoteType, type ViewContext, type ViewState, type ViewStatus } from './notesView';

// Pure view-model helpers for the Notes toolbar, popover, chips and empty states.

export const SCOPE_LABEL: Record<NoteScope, string> = { session: 'This session', project: 'This project', all: 'Everything' };
export const TYPE_LABEL: Record<NoteType, string> = { both: 'Both', notes: 'Notes', proposals: 'Proposals' };
export const GROUP_LABEL: Record<NoteGroup, string> = { folder: 'Folders', recent: 'Recent' };
export const STATUS_VIEW_LABEL: Record<ViewStatus, string> = {
  review: 'Review', approved: 'Approved', rejected: 'Rejected', changes_requested: 'Changes requested',
};

/** Project membership is derived from the session, so both need one. */
export const membershipContext = (sessionId?: string): ViewContext => ({ hasSession: !!sessionId, hasProject: !!sessionId });

export interface ScopeOption {
  id: NoteScope;
  label: string;
  count: number;
  /** Short explanation when the choice cannot be used here. */
  disabled: string | null;
}

export function scopeOptions(
  ctx: { sessionId?: string; projectId?: string },
  counts: Record<NoteScope, number>
): ScopeOption[] {
  const noProject = ctx.sessionId ? null
    : ctx.projectId ? 'Needs an active session to match project notes' : 'No project in this context';
  return [
    { id: 'project', label: SCOPE_LABEL.project, count: counts.project, disabled: noProject },
    { id: 'session', label: SCOPE_LABEL.session, count: counts.session, disabled: ctx.sessionId ? null : 'No session in this context' },
    { id: 'all', label: SCOPE_LABEL.all, count: counts.all, disabled: null },
  ];
}

export function setType(view: ViewState, type: NoteType): ViewState {
  return normalizeView({ ...view, type, statuses: type === 'proposals' ? view.statuses : [] });
}

/** Picking a status always means proposals; unpicking the last one keeps proposals. */
export function toggleStatus(view: ViewState, status: ViewStatus): ViewState {
  const on = view.statuses.includes(status);
  const statuses = on ? view.statuses.filter((s) => s !== status) : [...view.statuses, status];
  return normalizeView({ ...view, type: 'proposals', statuses: VIEW_STATUSES.filter((s) => statuses.includes(s)) });
}

/** Clears scope, type and statuses and shows every domain this session may select; the layout stays. */
export const showEverything = (view: ViewState, active: DomainName = 'PERSONAL'): ViewState =>
  ({ scope: 'all', type: 'both', statuses: [], group: view.group, domains: selectableDomains(active) });

/** Back to the defaults (scope all, no type or status, the session's default domains); the layout stays. */
export const resetFilters = (view: ViewState, active: DomainName = 'PERSONAL'): ViewState =>
  ({ scope: 'all', type: 'both', statuses: [], group: view.group, domains: defaultDomains(active) });

/** `active` also counts a domain selection that differs from the session default. */
export const isRestricted = (view: ViewState, active?: DomainName) =>
  view.scope !== 'all' || view.type !== 'both' || view.statuses.length > 0 ||
  (!!active && !sameDomains(view.domains, defaultDomains(active)));

export interface DomainOption {
  id: DomainName;
  selected: boolean;
  /** Why this domain cannot be chosen here; null when it can. */
  disabled: string | null;
}

export const WORK_ISOLATED = 'Not available in WORK sessions';

/** One option per domain; a WORK session may only pick WORK. */
export function domainOptions(active: DomainName, view: Pick<ViewState, 'domains'>): DomainOption[] {
  const allowed = selectableDomains(active);
  const picked = effectiveDomains(view.domains, active);
  return ALL_DOMAINS.map((id) => ({ id, selected: picked.includes(id), disabled: allowed.includes(id) ? null : WORK_ISOLATED }));
}

/** Toggles one domain. The last selected domain cannot be turned off, and unavailable ones are ignored. */
export function toggleDomain(view: ViewState, domain: DomainName, active: DomainName): ViewState {
  if (!selectableDomains(active).includes(domain)) return view;
  const picked = effectiveDomains(view.domains, active);
  const next = picked.includes(domain) ? picked.filter((d) => d !== domain) : [...picked, domain];
  return next.length ? normalizeView({ ...view, domains: next }, active) : view;
}

export interface ViewChip {
  id: string;
  label: string;
  /** The view after removing this chip. */
  remove: ViewState;
}

/**
 * One chip per constraint narrower than "everything"; scope first, then type, then statuses, then (only
 * when the selection differs from the session default, and `active` is known) one per selected domain.
 * Removing the last domain chip returns to the default selection.
 */
export function viewChips(view: ViewState, active?: DomainName): ViewChip[] {
  const chips: ViewChip[] = [];
  if (view.scope !== 'all') chips.push({ id: 'scope', label: SCOPE_LABEL[view.scope], remove: { ...view, scope: 'all' } });
  if (view.type !== 'both') chips.push({ id: 'type', label: TYPE_LABEL[view.type], remove: setType(view, 'both') });
  for (const status of view.statuses) {
    chips.push({ id: `status:${status}`, label: STATUS_VIEW_LABEL[status], remove: toggleStatus(view, status) });
  }
  if (active && !sameDomains(view.domains, defaultDomains(active))) {
    for (const domain of view.domains) {
      const rest = view.domains.filter((d) => d !== domain);
      chips.push({
        id: `domain:${domain}`, label: domain,
        remove: normalizeView({ ...view, domains: rest.length ? rest : defaultDomains(active) }, active),
      });
    }
  }
  return chips;
}

export const domainSummary = (domains: DomainName[]) =>
  domains.length === 1 && domains[0] === 'WORK' ? 'WORK only' : `${domains.join(' + ')} + Unsorted`;

export type EmptyKind = 'vault' | 'scope' | 'filter';

/** Why the list has no live notes; null when it has some. `total` counts every permitted live note. */
export function emptyKind(input: { live: number; total: number; view: ViewState; query: string }): EmptyKind | null {
  if (input.live > 0) return null;
  if (input.total === 0) return 'vault';
  if (input.query.trim() || input.view.type !== 'both' || input.view.statuses.length) return 'filter';
  return input.view.scope !== 'all' ? 'scope' : 'vault';
}

export function emptyMessage(kind: EmptyKind, scope: NoteScope): string {
  if (kind === 'vault') return 'No notes yet.';
  if (kind === 'filter') return 'No matches.';
  return `No notes in this ${scope === 'session' ? 'session' : 'project'}.`;
}

export type LoadState = 'loading' | 'ready' | 'error' | 'partial';

/** Every permitted domain failing is an error; some failing leaves a usable, partial list. */
export function loadState(loaded: boolean, failed: DomainName[], permitted: DomainName[]): LoadState {
  if (!loaded) return 'loading';
  if (!failed.length) return 'ready';
  return failed.length >= permitted.length ? 'error' : 'partial';
}

export const resultAnnouncement = (live: number) => `${live} ${live === 1 ? 'note' : 'notes'} shown`;

/** Lower-cased titles that more than one note shares. */
export function collidingTitles(notes: Array<{ title: string }>): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const { title } of notes) {
    const key = title.trim().toLowerCase();
    if (seen.has(key)) dup.add(key);
    seen.add(key);
  }
  return dup;
}

/** Secondary text for the Recent layout: the folder, plus the domain when titles collide or domains mix. */
export function secondaryText(note: { domain: string }, folder: string, collides: boolean, multiDomain: boolean): string {
  const domain = collides || multiDomain ? (note.domain === 'UNASSIGNED' ? 'Unsorted' : note.domain) : '';
  return [domain, folder].filter(Boolean).join(' · ');
}

/** Only ids present in the permitted tree may be loaded as note detail. */
export const isAllowedNote = (id: string, notes: Array<{ id: string }>, archived: Array<{ id: string }>) =>
  !!id && (notes.some((n) => n.id === id) || archived.some((n) => n.id === id));

// ----------------------------------------------------------------------------
// Recovery footer and notice (phase 4)
// ----------------------------------------------------------------------------

export const ARCHIVE_NO_HEARTBEAT = 'LiveSync has no recent heartbeat. An old copy may come back. Archive anyway?';

export const archivedLabel = (count: number) => `Archived (${count})`;

/** The fields of a tombstone that filters read; all optional because an older hub omits them. */
export interface TrashScoped {
  cameBack: boolean;
  inSession?: boolean;
  inProject?: boolean;
  isProposal?: boolean;
  status?: string;
}

/**
 * Splits tombstones into those the view shows and those it hides. A returned file (`cameBack`) needs a
 * decision, so it is never hidden. A tombstone with no scope data (older hub) cannot be judged and stays
 * visible. `showAll` is the escape hatch that makes the hidden ones reachable.
 */
export function filterDeleted<T extends TrashScoped>(deleted: T[], view: ViewState, showAll = false): { shown: T[]; hidden: T[] } {
  const shown: T[] = [];
  const hidden: T[] = [];
  for (const n of deleted) {
    let keep = showAll || n.cameBack;
    if (!keep) {
      const scopeOk = view.scope === 'all' ? true : view.scope === 'session'
        ? n.inSession ?? true : n.inProject ?? true;
      const typeOk = view.type === 'both' || n.isProposal === undefined
        || (view.type === 'proposals' ? n.isProposal : !n.isProposal);
      const statusOk = !view.statuses.length || n.isProposal === undefined || n.status === undefined
        || (n.isProposal && (view.statuses as string[]).includes(n.status));
      keep = scopeOk && typeOk && statusOk;
    }
    (keep ? shown : hidden).push(n);
  }
  return { shown, hidden };
}

const TRASH_SCOPE: Record<NoteScope, string> = { session: 'this session', project: 'this project', all: 'all scopes' };

/**
 * Footer label. Without `view` (or while everything is shown) it reads "all scopes". `shown` is what
 * the list below holds; `hidden` is how many the filters hold back, and is always stated.
 */
export function trashLabel(shown: number, view?: ViewState, hidden = 0) {
  // Domain-less: the list merges the Trash of every domain this session may see.
  const parts = [`Trash${shown ? ` (${shown})` : ''}`, TRASH_SCOPE[view?.scope ?? 'all']];
  if (view && view.type !== 'both') parts.push(TYPE_LABEL[view.type].toLowerCase());
  if (view?.statuses.length) parts.push(view.statuses.map((s) => STATUS_VIEW_LABEL[s].toLowerCase()).join('/'));
  if (hidden) parts.push(`${hidden} hidden by filters`);
  return parts.join(' · ');
}

export interface RecoveryCounts {
  pending: number;
  returned: number;
  conflicts: number;
  /** Conflicted notes the current filters hide; always a subset of `conflicts`. */
  hiddenConflicts: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The single amber line; null when nothing needs attention. Never lists files. */
export function noticeText(c: RecoveryCounts): string | null {
  const parts: string[] = [];
  if (c.pending) parts.push(`${plural(c.pending, 'delete', 'deletes')} paused`);
  if (c.returned) parts.push(`${c.returned} came back`);
  if (c.conflicts) {
    parts.push(plural(c.conflicts, 'conflict', 'conflicts') + (c.hiddenConflicts ? ` (${c.hiddenConflicts} hidden by filters)` : ''));
  }
  return parts.length ? parts.join(' · ') : null;
}

/** One permitted domain's LiveSync state; `null` when its tree did not load (or an older hub omits it). */
export interface SyncEntry { domain: DomainName; running: boolean | null }

export type SyncTone = 'ok' | 'warn' | 'idle';

/**
 * The status bar summary over the permitted domains only. All running: "LiveSync running"; none running:
 * "LiveSync stopped"; a mix is stated as a count; nothing known is "Not syncing".
 */
export function syncSummary(entries: SyncEntry[]): { text: string; tone: SyncTone } {
  const known = entries.filter((e) => e.running !== null);
  if (!known.length) return { text: 'Not syncing', tone: 'idle' };
  const running = known.filter((e) => e.running).length;
  if (running === known.length && known.length === entries.length) return { text: 'LiveSync running', tone: 'ok' };
  if (running === 0) return { text: 'LiveSync stopped', tone: 'warn' };
  return { text: `LiveSync running in ${running} of ${entries.length}`, tone: 'warn' };
}

/** Per-domain lines for the tooltip and the expanded detail. */
export const syncDetail = (entries: SyncEntry[]) => entries.map((e) =>
  `${e.domain}: ${e.running === null ? 'status unavailable' : e.running ? 'running' : 'no recent heartbeat'}`);

export const confirmDeletesBody = (paths: string[]) => ({
  title: `Confirm ${plural(paths.length, 'missing note', 'missing notes')} as deleted?`,
  paths,
  detail: 'They move to the vault trash. You can restore them later.',
});

export const deleteAgainBody = (path: string) => ({
  title: 'Move the returned file to trash?',
  paths: [path],
  detail: 'The file came back after it was deleted. It moves to the vault trash again.',
});

/** The last path segment: what a Trash row shows. */
export const fileName = (relPath: string) => relPath.split('/').pop() || relPath;

/**
 * Trash row labels. Rows sharing a filename become `name (1).md`, `name (2).md`..., counted in deletion
 * order (then path, then id) over the whole list, so a filter never renumbers them. Unique names stay as is.
 */
export function trashRowLabels(deleted: Array<{ id: string; relPath: string; deletedAt?: number | null }>): Record<string, string> {
  const groups = new Map<string, typeof deleted>();
  for (const n of deleted) {
    const key = fileName(n.relPath).toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const labels: Record<string, string> = {};
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => (a.deletedAt ?? 0) - (b.deletedAt ?? 0)
      || a.relPath.localeCompare(b.relPath) || a.id.localeCompare(b.id));
    ordered.forEach((n, i) => {
      const name = fileName(n.relPath);
      if (group.length === 1) { labels[n.id] = name; return; }
      const dot = name.lastIndexOf('.');
      labels[n.id] = dot > 0 ? `${name.slice(0, dot)} (${i + 1})${name.slice(dot)}` : `${name} (${i + 1})`;
    });
  }
  return labels;
}

/** The Restore confirmation. `renamed` means the original path is taken and the hub picks `relPath`. */
export const restoreBody = (p: { name: string; domain: DomainName; relPath: string; original: string; renamed: boolean }) => ({
  title: `Restore ${p.name}?`,
  facts: [{ label: 'Domain', value: p.domain }, { label: 'Restores to', value: p.relPath }],
  detail: p.renamed ? `${p.original} already exists, so the note is restored under a new name. Nothing is overwritten.` : undefined,
  confirmLabel: 'Restore',
  danger: false,
});

/** Shift+F10 and the ContextMenu key open a row's menu from the keyboard. */
export const isMenuKey = (e: { key: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }) =>
  !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'ContextMenu' || (!!e.shiftKey && e.key === 'F10'));

/** Deleting moves a note to Trash. A proposal's decision history is kept in the decision log. */
export const deleteNoteBody = (n: { title: string; relPath: string; isProposal: boolean; syncRunning?: boolean }) => ({
  title: `Delete “${n.title}”?`,
  paths: [n.relPath],
  detail: [
    !n.syncRunning && 'LiveSync has no recent heartbeat. The file may come back.',
    'The note moves to Trash. You can restore it from there.',
    n.isProposal && 'Its decision history is kept in the decision log.',
  ].filter(Boolean).join(' '),
  confirmLabel: 'Delete',
  danger: true,
});

/** Purge cannot be undone, so it names everything that goes. */
export const purgeBody = (p: { name: string; domain: DomainName; relPath: string; isProposal?: boolean }) => ({
  title: `Permanently delete ${p.name}?`,
  facts: [{ label: 'Domain', value: p.domain }, { label: 'Path', value: p.relPath }],
  detail: 'This is permanent and cannot be undone. The note, its revision history and its attachment records are removed from the hub, and the deletion syncs to your devices.'
    + (p.isProposal ? ' Decision log entries are kept.' : ''),
  confirmLabel: 'Purge',
  danger: true,
});

export type TrashAction = 'restore' | 'delete-again' | 'purge' | 'purge-all';

/**
 * The Trash row menu, in order, with plain labels (the file name lives in the aria label and the
 * confirmations). "Delete again" only exists for a file that came back, and such a row cannot be purged
 * until it is deleted again (the hub refuses it). "Purge all" needs at least one purgeable item.
 */
export const trashActions = (cameBack: boolean, purgeable = 0): Array<{ id: TrashAction; label: string; danger?: boolean; disabled?: boolean }> => [
  { id: 'restore', label: 'Restore' },
  ...(cameBack ? [{ id: 'delete-again' as const, label: 'Delete again' }] : []),
  { id: 'purge', label: 'Purge', danger: true, disabled: cameBack },
  { id: 'purge-all', label: 'Purge all', danger: true, disabled: purgeable === 0 },
];

/** A returned file needs a decision and is never purged by "Purge all". */
export const isPurgeable = (n: { cameBack: boolean }) => !n.cameBack;

/** The "Purge all" confirmation: the count, per-domain counts when several, and that it is permanent. */
export function purgeAllBody(items: Array<{ domain: DomainName }>) {
  const byDomain = new Map<DomainName, number>();
  for (const i of items) byDomain.set(i.domain, (byDomain.get(i.domain) ?? 0) + 1);
  return {
    title: `Permanently delete ${plural(items.length, 'note', 'notes')} from Trash?`,
    facts: byDomain.size > 1 ? [...byDomain].map(([domain, n]) => ({ label: domain, value: String(n) })) : undefined,
    detail: 'This is permanent and cannot be undone. Each note, its revision history and its attachment records are removed from the hub, and the deletions sync to your devices. Notes that cannot be purged are skipped.',
    confirmLabel: 'Purge all',
    danger: true,
  };
}

export type PurgeOutcome = 'purged' | 'skipped' | 'forbidden' | 'failed';
/** A failure may carry the hub's reason so it can be shown. */
export type PurgeResult = PurgeOutcome | { outcome: 'failed'; error: string };

/**
 * Runs `purge` one note at a time. A refusal (409) skips that note; a 403 stops the run, since every
 * later request would be refused too. Notes after a stop are not attempted and not counted as skipped.
 */
export async function purgeAllRun<T>(
  items: T[],
  purge: (item: T) => Promise<PurgeResult>,
  alreadySkipped = 0
): Promise<{ purged: number; skipped: number; failed: number; stopped: boolean; firstError?: string }> {
  const r: { purged: number; skipped: number; failed: number; stopped: boolean; firstError?: string } =
    { purged: 0, skipped: alreadySkipped, failed: 0, stopped: false };
  for (const item of items) {
    const raw = await purge(item).catch((err): PurgeResult => ({ outcome: 'failed', error: err instanceof Error ? err.message : String(err) }));
    const outcome = typeof raw === 'string' ? raw : raw.outcome;
    if (typeof raw !== 'string' && !r.firstError) r.firstError = raw.error;
    if (outcome === 'purged') r.purged++;
    else if (outcome === 'skipped') r.skipped++;
    else if (outcome === 'failed') r.failed++;
    else { r.stopped = true; break; }
  }
  return r;
}

export function purgeAllSummary(r: { purged: number; skipped: number; failed: number; stopped: boolean; firstError?: string }): string {
  const parts = [`Purged ${r.purged}`];
  if (r.skipped) parts.push(`skipped ${r.skipped}`);
  if (r.failed) parts.push(`${r.failed} failed${r.firstError ? `: ${r.firstError}` : ''}`);
  return parts.join(', ') + (r.stopped ? '. Stopped: the hub refused access (403).' : '');
}
