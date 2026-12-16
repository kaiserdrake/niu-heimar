import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultView, effectiveScope, type ViewState } from '../src/lib/notesView';
import {
  collidingTitles, emptyKind, emptyMessage, isAllowedNote, isRestricted, loadState, membershipContext,
  resultAnnouncement, scopeOptions, secondaryText, setType, showEverything, toggleStatus, viewChips, domainOptions, resetFilters, toggleDomain, WORK_ISOLATED,
} from '../src/lib/notesViewModel';
import {
  archivedLabel, confirmDeletesBody, filterDeleted, deleteAgainBody, noticeText, trashLabel, ARCHIVE_NO_HEARTBEAT,
} from '../src/lib/notesViewModel';
import { noteReadUrl, readSession } from '../src/lib/vaultApi';

const base: ViewState = { scope: 'all', type: 'both', statuses: [], group: 'folder', domains: ['PERSONAL', 'EXTRAS'] };

test('scope options disable unavailable choices with a short reason', () => {
  const counts = { session: 1, project: 2, all: 3 };
  const none = scopeOptions({}, counts);
  assert.equal(none.find((o) => o.id === 'session')!.disabled, 'No session in this context');
  assert.equal(none.find((o) => o.id === 'project')!.disabled, 'No project in this context');
  assert.equal(none.find((o) => o.id === 'all')!.disabled, null);
  // Only a project id: membership comes from the session, so project falls back with an explanation.
  assert.match(scopeOptions({ projectId: 'p' }, counts).find((o) => o.id === 'project')!.disabled!, /active session/);
  assert.deepEqual(scopeOptions({ sessionId: 's', projectId: 'p' }, counts).map((o) => o.disabled), [null, null, null]);
  assert.deepEqual(scopeOptions({ sessionId: 's' }, counts).map((o) => o.count), [2, 1, 3]);
});

test('per-surface defaults: sidebar project > session > all, full view all', () => {
  assert.equal(defaultView('sidebar', membershipContext('s')).scope, 'project');
  assert.equal(defaultView('sidebar', membershipContext()).scope, 'all');
  assert.equal(defaultView('full', membershipContext('s')).scope, 'all');
  // A saved narrow scope falls back for display when the context has no session.
  assert.equal(effectiveScope('project', membershipContext()), 'all');
  assert.equal(effectiveScope('session', membershipContext()), 'all');
});

test('type and status transitions keep the invariants', () => {
  const review = toggleStatus(base, 'review');
  assert.deepEqual([review.type, review.statuses], ['proposals', ['review']]);
  const both = toggleStatus(review, 'approved');
  assert.deepEqual(both.statuses, ['review', 'approved']);
  // Choosing a status while on Notes switches to Proposals.
  assert.equal(toggleStatus({ ...base, type: 'notes' }, 'review').type, 'proposals');
  // Removing the last status keeps Proposals; Notes and Both clear statuses.
  assert.deepEqual([toggleStatus(review, 'review').type, toggleStatus(review, 'review').statuses], ['proposals', []]);
  assert.deepEqual(setType(both, 'notes').statuses, []);
  assert.deepEqual([setType(both, 'both').type, setType(both, 'both').statuses], ['both', []]);
  assert.deepEqual(setType(both, 'proposals').statuses, ['review', 'approved']);
});

test('chips list each constraint and removal follows the spec', () => {
  assert.deepEqual(viewChips(base), []);
  const view: ViewState = { scope: 'project', type: 'proposals', statuses: ['review', 'changes_requested'], group: 'recent', domains: ['PERSONAL', 'EXTRAS'] };
  const chips = viewChips(view);
  assert.deepEqual(chips.map((c) => c.label), ['This project', 'Proposals', 'Review', 'Changes requested']);
  assert.equal(chips[0].remove.scope, 'all');
  // Removing the Proposals chip returns to Both and drops its statuses; removing a status keeps Proposals.
  assert.deepEqual([chips[1].remove.type, chips[1].remove.statuses], ['both', []]);
  assert.deepEqual([chips[2].remove.type, chips[2].remove.statuses], ['proposals', ['changes_requested']]);
  assert.deepEqual(viewChips(chips[2].remove).map((c) => c.id), ['scope', 'type', 'status:changes_requested']);
  assert.equal(chips[0].remove.group, 'recent');
});

test('Show everything resets scope, type and statuses together but keeps the layout', () => {
  const view: ViewState = { scope: 'session', type: 'proposals', statuses: ['approved'], group: 'recent', domains: ['PERSONAL', 'EXTRAS'] };
  assert.equal(isRestricted(view), true);
  const reset = showEverything(view);
  assert.deepEqual(reset, { scope: 'all', type: 'both', statuses: [], group: 'recent', domains: ['PERSONAL', 'EXTRAS', 'WORK'] });
  assert.equal(isRestricted(reset), false);
  // Show everything selects every selectable domain; Reset filters returns to the session default.
  assert.deepEqual(showEverything(view, 'WORK').domains, ['WORK']);
  const back = resetFilters(view, 'PERSONAL');
  assert.deepEqual(back, { scope: 'all', type: 'both', statuses: [], group: 'recent', domains: ['PERSONAL', 'EXTRAS'] });
  assert.equal(isRestricted(back, 'PERSONAL'), false);
  assert.equal(isRestricted(reset, 'PERSONAL'), true); // WORK selected differs from the default
});

test('empty states are distinguished by cause', () => {
  const view = (patch: Partial<ViewState> = {}): ViewState => ({ ...base, ...patch });
  assert.equal(emptyKind({ live: 2, total: 5, view: view(), query: '' }), null);
  assert.equal(emptyKind({ live: 0, total: 0, view: view({ scope: 'project' }), query: '' }), 'vault');
  assert.equal(emptyKind({ live: 0, total: 4, view: view({ scope: 'project' }), query: '' }), 'scope');
  assert.equal(emptyKind({ live: 0, total: 4, view: view({ scope: 'project' }), query: 'x' }), 'filter');
  assert.equal(emptyKind({ live: 0, total: 4, view: view({ type: 'proposals' }), query: '' }), 'filter');
  assert.equal(emptyKind({ live: 0, total: 4, view: view(), query: '  ' }), 'vault');
  assert.equal(emptyMessage('scope', 'project'), 'No notes in this project.');
  assert.equal(emptyMessage('scope', 'session'), 'No notes in this session.');
  assert.equal(emptyMessage('filter', 'all'), 'No matches.');
  assert.equal(emptyMessage('vault', 'all'), 'No notes yet.');
});

test('load states: loading, ready, partial and total failure', () => {
  const permitted = ['PERSONAL', 'EXTRAS'] as const;
  assert.equal(loadState(false, [], [...permitted]), 'loading');
  assert.equal(loadState(true, [], [...permitted]), 'ready');
  assert.equal(loadState(true, ['EXTRAS'], [...permitted]), 'partial');
  assert.equal(loadState(true, ['PERSONAL', 'EXTRAS'], [...permitted]), 'error');
  assert.equal(loadState(true, ['WORK'], ['WORK']), 'error');
});

test('result announcement pluralises', () => {
  assert.equal(resultAnnouncement(1), '1 note shown');
  assert.equal(resultAnnouncement(0), '0 notes shown');
  assert.equal(resultAnnouncement(7), '7 notes shown');
});

test('Recent shows the domain only when titles collide or domains mix', () => {
  const dup = collidingTitles([{ title: 'Plan' }, { title: ' plan ' }, { title: 'Other' }]);
  assert.deepEqual([...dup], ['plan']);
  assert.equal(secondaryText({ domain: 'PERSONAL' }, 'Notes', false, false), 'Notes');
  assert.equal(secondaryText({ domain: 'PERSONAL' }, 'Notes', true, false), 'PERSONAL · Notes');
  assert.equal(secondaryText({ domain: 'EXTRAS' }, 'Ideas', false, true), 'EXTRAS · Ideas');
  assert.equal(secondaryText({ domain: 'UNASSIGNED' }, 'Unsorted', true, false), 'Unsorted · Unsorted');
});

test('only ids in the permitted tree may load as note detail', () => {
  const live = [{ id: 'a' }];
  const archived = [{ id: 'b' }];
  assert.equal(isAllowedNote('a', live, archived), true);
  assert.equal(isAllowedNote('b', live, archived), true);
  assert.equal(isAllowedNote('personal-only', live, archived), false);
  assert.equal(isAllowedNote('', live, archived), false);
});

test('reads carry the session so the hub enforces WORK, without breaking PERSONAL/EXTRAS browsing', () => {
  assert.equal(readSession('WORK', 's1'), 's1');
  // The session id is sent only when the ACTIVE session's domain is WORK and the item is WORK.
  assert.equal(readSession('WORK', 's1', 'WORK'), 's1');
  assert.equal(readSession('WORK', 's1', 'PERSONAL'), undefined); // WORK item viewed from a PERSONAL session
  assert.equal(readSession('WORK', 's1', 'EXTRAS'), undefined);
  assert.equal(readSession('PERSONAL', 's1', 'WORK'), undefined);
  assert.equal(readSession('WORK', undefined, 'WORK'), undefined);
  assert.equal(readSession('WORK', undefined), undefined);
  assert.equal(readSession('PERSONAL', 's1'), undefined);
  assert.equal(readSession('EXTRAS', 's1'), undefined);
  assert.equal(noteReadUrl('a b', 's/1'), '/api/vault/notes/a%20b?sessionId=s%2F1');
  assert.equal(noteReadUrl('a', undefined), '/api/vault/notes/a');
  assert.equal(noteReadUrl('a', 's', '/revisions/3'), '/api/vault/notes/a/revisions/3?sessionId=s');
});

const none = { pending: 0, returned: 0, conflicts: 0, hiddenConflicts: 0 };

test('recovery notice is one line, absent when quiet, and counts hidden conflicts', () => {
  assert.equal(noticeText(none), null);
  assert.equal(noticeText({ ...none, pending: 1 }), '1 delete paused');
  assert.equal(noticeText({ ...none, pending: 2, returned: 1 }), '2 deletes paused · 1 came back');
  assert.equal(noticeText({ ...none, conflicts: 1 }), '1 conflict');
  const full = noticeText({ pending: 2, returned: 1, conflicts: 3, hiddenConflicts: 1 })!;
  assert.equal(full, '2 deletes paused · 1 came back · 3 conflicts (1 hidden by filters)');
  assert.ok(!full.includes('\n') && !full.includes('.md'), 'never lists files');
});

test('footer labels name the domain, all scopes, and the archive count', () => {
  assert.equal(archivedLabel(3), 'Archived (3)');
  assert.equal(trashLabel(2), 'Trash (2) · all scopes');
  assert.equal(trashLabel(0), 'Trash · all scopes');
  assert.match(ARCHIVE_NO_HEARTBEAT, /no recent heartbeat/);
});

test('destructive confirmations show exactly the paths they act on', () => {
  const paths = ['Notes/a.md', 'Proposals/b.md'];
  const c = confirmDeletesBody(paths);
  assert.deepEqual(c.paths, paths);
  assert.equal(c.title, 'Confirm 2 missing notes as deleted?');
  assert.equal(confirmDeletesBody(['x.md']).title, 'Confirm 1 missing note as deleted?');
  assert.deepEqual(deleteAgainBody('Notes/a.md').paths, ['Notes/a.md']);
});

test('trash follows scope, type and status; returned files are never hidden', () => {
  const row = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, cameBack: false, inSession: false, inProject: false, isProposal: false, status: 'approved', ...extra });
  const rows = [
    row('mine', { inSession: true, inProject: true, isProposal: true, status: 'rejected' }),
    row('proj', { inProject: true }),
    row('other', { isProposal: true, status: 'review' }),
    row('back', { cameBack: true }),
  ];
  const ids = (list: Array<{ id: string }>) => list.map((n) => n.id);
  assert.deepEqual(ids(filterDeleted(rows, base).shown), ['mine', 'proj', 'other', 'back']);
  const project = filterDeleted(rows, { ...base, scope: 'project' });
  assert.deepEqual(ids(project.shown), ['mine', 'proj', 'back']);
  assert.deepEqual(ids(project.hidden), ['other']);
  assert.deepEqual(ids(filterDeleted(rows, { ...base, scope: 'session' }).shown), ['mine', 'back']);
  assert.deepEqual(ids(filterDeleted(rows, { ...base, type: 'proposals' }).shown), ['mine', 'other', 'back']);
  assert.deepEqual(ids(filterDeleted(rows, { ...base, type: 'notes' }).shown), ['proj', 'back']);
  assert.deepEqual(ids(filterDeleted(rows, toggleStatus(base, 'review')).shown), ['other', 'back']);
  // The escape hatch shows everything, and nothing is ever lost between shown and hidden.
  const narrow = { ...base, scope: 'session' as const };
  assert.equal(filterDeleted(rows, narrow, true).hidden.length, 0);
  const split = filterDeleted(rows, narrow);
  assert.equal(split.shown.length + split.hidden.length, rows.length);
});

test('trash tolerates tombstones from an older hub that carry no scope data', () => {
  const old = [{ id: 'a', cameBack: false }, { id: 'b', cameBack: true }];
  const view = { ...base, scope: 'session' as const, type: 'proposals' as const, statuses: ['review' as const] };
  assert.equal(filterDeleted(old, view).hidden.length, 0);
});

test('trash label names the scope, filters and the hidden count', () => {
  const project = { ...base, scope: 'project' as const };
  assert.equal(trashLabel(1, project), 'Trash (1) · this project');
  assert.equal(trashLabel(0, { ...base, scope: 'session' }, 3), 'Trash · this session · 3 hidden by filters');
  assert.equal(trashLabel(2, toggleStatus(project, 'review')), 'Trash (2) · this project · proposals · review');
  assert.equal(trashLabel(2, base), 'Trash (2) · all scopes');
});

import { fileName, restoreBody, trashRowLabels } from '../src/lib/notesViewModel';

test('fileName keeps only the last path segment', () => {
  assert.equal(fileName('PERSONAL/Notes/Deep/plan.md'), 'plan.md');
  assert.equal(fileName('plan.md'), 'plan.md');
});

test('trashRowLabels leaves unique names and numbers duplicates by deletion time, path, id', () => {
  const labels = trashRowLabels([
    { id: 'c', relPath: 'PERSONAL/Notes/plan.md', deletedAt: 300 },
    { id: 'a', relPath: 'PERSONAL/Other/plan.md', deletedAt: 100 },
    { id: 'u', relPath: 'PERSONAL/Notes/unique.md', deletedAt: 50 },
    { id: 'b', relPath: 'PERSONAL/Notes/Plan.md', deletedAt: 100 },
  ]);
  assert.equal(labels.u, 'unique.md');
  assert.equal(labels.b, 'Plan (1).md'); // same time: path order ('Notes' before 'Other')
  assert.equal(labels.a, 'plan (2).md');
  assert.equal(labels.c, 'plan (3).md');
});

test('trashRowLabels is stable regardless of input order and handles no extension', () => {
  const rows = [
    { id: 'x', relPath: 'D/a/n', deletedAt: 2 },
    { id: 'y', relPath: 'D/b/n', deletedAt: 1 },
  ];
  assert.deepEqual(trashRowLabels(rows), trashRowLabels([...rows].reverse()));
  assert.equal(trashRowLabels(rows).y, 'n (1)');
  assert.equal(trashRowLabels(rows).x, 'n (2)');
});

test('restoreBody shows domain and target path, and explains a renamed target', () => {
  const free = restoreBody({ name: 'a.md', domain: 'WORK', relPath: 'WORK/Notes/a.md', original: 'WORK/Notes/a.md', renamed: false });
  assert.deepEqual(free.facts, [{ label: 'Domain', value: 'WORK' }, { label: 'Restores to', value: 'WORK/Notes/a.md' }]);
  assert.equal(free.detail, undefined);
  assert.equal(free.confirmLabel, 'Restore');
  assert.equal(free.danger, false);
  const taken = restoreBody({ name: 'a.md', domain: 'WORK', relPath: 'WORK/Notes/a (1).md', original: 'WORK/Notes/a.md', renamed: true });
  assert.equal(taken.facts[1].value, 'WORK/Notes/a (1).md');
  assert.match(taken.detail ?? '', /already exists/);
});

test('Shift+F10 and the ContextMenu key open a row menu; modified or plain keys do not', async () => {
  const { isMenuKey } = await import('../src/lib/notesViewModel');
  assert.equal(isMenuKey({ key: 'ContextMenu' }), true);
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true }), true);
  assert.equal(isMenuKey({ key: 'F10' }), false);
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true, ctrlKey: true }), false);
  assert.equal(isMenuKey({ key: 'Enter' }), false);
});

test('delete names the note and keeps the proposal decision history in the log', async () => {
  const { deleteNoteBody } = await import('../src/lib/notesViewModel');
  const note = { title: 'Plan', relPath: 'PERSONAL/Notes/Plan.md', isProposal: false, syncRunning: true };
  const plain = deleteNoteBody(note);
  assert.equal(plain.title, 'Delete “Plan”?');
  assert.deepEqual(plain.paths, ['PERSONAL/Notes/Plan.md']);
  assert.match(plain.detail, /moves to Trash/);
  assert.doesNotMatch(plain.detail, /decision/);
  assert.match(deleteNoteBody({ ...note, isProposal: true }).detail, /decision history is kept in the decision log/);
  assert.match(deleteNoteBody({ ...note, syncRunning: false }).detail, /no recent heartbeat/);
});

test('purge says it is permanent, names domain and path, and is drawn red', async () => {
  const { purgeBody } = await import('../src/lib/notesViewModel');
  const body = purgeBody({ name: 'Plan.md', domain: 'WORK', relPath: 'WORK/Plan.md', isProposal: true });
  assert.equal(body.confirmLabel, 'Purge');
  assert.equal(body.danger, true);
  assert.deepEqual(body.facts, [{ label: 'Domain', value: 'WORK' }, { label: 'Path', value: 'WORK/Plan.md' }]);
  assert.match(body.detail, /permanent and cannot be undone/);
  assert.match(body.detail, /Decision log entries are kept/);
  assert.doesNotMatch(purgeBody({ name: 'a', domain: 'WORK', relPath: 'WORK/a.md' }).detail, /Decision log/);
});

test('Trash menu: plain labels; Delete again only for came-back rows, which cannot be purged', async () => {
  const { trashActions } = await import('../src/lib/notesViewModel');
  assert.deepEqual(trashActions(false, 3).map((a) => [a.label, !!a.disabled]), [['Restore', false], ['Purge', false], ['Purge all', false]]);
  assert.deepEqual(trashActions(true, 3).map((a) => [a.id, !!a.disabled]), [['restore', false], ['delete-again', false], ['purge', true], ['purge-all', false]]);
  assert.equal(trashActions(true, 3)[1].label, 'Delete again');
  assert.equal(trashActions(false, 0)[2].disabled, true);
  assert.equal(trashActions(false, 1)[1].danger, true);
});

test('Purge all body: count, per-domain counts only when several, permanent', async () => {
  const { purgeAllBody } = await import('../src/lib/notesViewModel');
  const one = purgeAllBody([{ domain: 'WORK' }, { domain: 'WORK' }]);
  assert.match(one.title, /2 notes/);
  assert.equal(one.facts, undefined);
  assert.match(one.detail, /permanent and cannot be undone/);
  assert.equal(one.danger, true);
  const two = purgeAllBody([{ domain: 'PERSONAL' }, { domain: 'EXTRAS' }, { domain: 'PERSONAL' }]);
  assert.deepEqual(two.facts, [{ label: 'PERSONAL', value: '2' }, { label: 'EXTRAS', value: '1' }]);
});

test('Purge all runs sequentially, skips refusals, stops on a 403 and reports', async () => {
  const { purgeAllRun, purgeAllSummary, isPurgeable } = await import('../src/lib/notesViewModel');
  assert.equal(isPurgeable({ cameBack: true }), false);
  const calls: string[] = [];
  const outcomes: Record<string, 'purged' | 'skipped' | 'forbidden' | 'failed'> = { a: 'purged', b: 'skipped', c: 'purged', d: 'forbidden', e: 'purged' };
  const r = await purgeAllRun(['a', 'b', 'c', 'd', 'e'], async (id) => { calls.push(id); return outcomes[id]; }, 1);
  assert.deepEqual(calls, ['a', 'b', 'c', 'd']);
  assert.deepEqual(r, { purged: 2, skipped: 2, failed: 0, stopped: true });
  assert.match(purgeAllSummary(r), /^Purged 2, skipped 2\. Stopped/);
  const ok = await purgeAllRun(['a', 'x'], async (id) => { if (id === 'x') throw new Error('net'); return 'purged'; });
  assert.equal(purgeAllSummary(ok), 'Purged 1, 1 failed: net');
  assert.equal(purgeAllSummary({ purged: 5, skipped: 2, failed: 0, stopped: false }), 'Purged 5, skipped 2');
  // A refusal reason (e.g. a 400) is kept and shown, first one only.
  const bad = await purgeAllRun(['a', 'b', 'c'], async (id) => id === 'c' ? 'purged' : { outcome: 'failed', error: `err-${id}` });
  assert.deepEqual(bad, { purged: 1, skipped: 0, failed: 2, stopped: false, firstError: 'err-a' });
  assert.equal(purgeAllSummary(bad), 'Purged 1, 2 failed: err-a');
  assert.equal(purgeAllSummary({ ...bad, purged: 0, failed: 5, firstError: 'Session domain mismatch' }), 'Purged 0, 5 failed: Session domain mismatch');
});

test('sync status summarizes only the permitted domains', async () => {
  const { syncSummary, syncDetail } = await import('../src/lib/notesViewModel');
  assert.deepEqual(syncSummary([{ domain: 'WORK', running: true }]), { text: 'LiveSync running', tone: 'ok' });
  assert.equal(syncSummary([{ domain: 'WORK', running: false }]).text, 'LiveSync stopped');
  assert.equal(syncSummary([{ domain: 'WORK', running: null }]).text, 'Not syncing');
  assert.equal(syncSummary([]).text, 'Not syncing');
  assert.equal(syncSummary([{ domain: 'PERSONAL', running: true }, { domain: 'EXTRAS', running: false }]).text, 'LiveSync running in 1 of 2');
  assert.equal(syncSummary([{ domain: 'PERSONAL', running: true }, { domain: 'EXTRAS', running: null }]).tone, 'warn');
  assert.deepEqual(syncDetail([{ domain: 'PERSONAL', running: true }, { domain: 'EXTRAS', running: null }]), ['PERSONAL: running', 'EXTRAS: status unavailable']);
});

test('WORK sends its session id on delete, purge, restore and restore-preview; other domains send none', async () => {
  const api = await import('../src/lib/vaultApi');
  const seen: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ note: { id: 'n' }, id: 'n', assets: [], trash: 'none', trashPath: 'x', relPath: 'p' }), { status: 200 });
  }) as typeof fetch;
  try {
    const note = { id: 'n', domain: 'WORK', version: 3, textHash: 'h' } as never;
    for (const domain of ['WORK', 'PERSONAL'] as const) {
      seen.length = 0;
      const sid = api.readSession(domain, 's-1', domain);
      await api.deleteNoteToTrash(note, sid);
      await api.purgeNote('n', domain, sid);
      await api.restoreNote('n', sid, domain);
      await api.fetchRestorePreview('n', domain, sid);
      const expected = domain === 'WORK' ? 's-1' : undefined;
      assert.equal(seen.length, 4);
      for (const r of seen.slice(0, 3)) assert.equal(r.body?.sessionId, expected, r.url);
      assert.equal(new URL(seen[3].url, 'http://x').searchParams.get('sessionId'), expected ?? null);
      assert.equal(seen[1].url, '/api/vault/notes/n/purge');
      assert.equal(seen[1].body?.domain, domain);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test('domain options, toggling and chips', () => {
  const opts = domainOptions('PERSONAL', base);
  assert.deepEqual(opts.map((o) => [o.id, o.selected, o.disabled]), [['PERSONAL', true, null], ['EXTRAS', true, null], ['WORK', false, null]]);
  // A WORK session may only pick WORK; the rest say why.
  const work = domainOptions('WORK', { domains: ['WORK'] });
  assert.deepEqual(work.map((o) => [o.id, o.selected, o.disabled]), [['PERSONAL', false, WORK_ISOLATED], ['EXTRAS', false, WORK_ISOLATED], ['WORK', true, null]]);
  assert.equal(WORK_ISOLATED, 'Not available in WORK sessions');
  assert.deepEqual(toggleDomain(base, 'PERSONAL', 'WORK'), base);
  assert.deepEqual(toggleDomain({ ...base, domains: ['WORK'] }, 'PERSONAL', 'WORK').domains, ['WORK']);

  const withWork = toggleDomain(base, 'WORK', 'PERSONAL');
  assert.deepEqual(withWork.domains, ['PERSONAL', 'EXTRAS', 'WORK']);
  const onlyWork = toggleDomain(toggleDomain(withWork, 'PERSONAL', 'PERSONAL'), 'EXTRAS', 'PERSONAL');
  assert.deepEqual(onlyWork.domains, ['WORK']);
  assert.equal(toggleDomain(onlyWork, 'WORK', 'PERSONAL'), onlyWork); // the last one stays selected

  // The default selection has no chips; any other has one per selected domain, removable.
  assert.deepEqual(viewChips(base, 'PERSONAL'), []);
  assert.deepEqual(viewChips(withWork, 'PERSONAL').map((c) => c.id), ['domain:PERSONAL', 'domain:EXTRAS', 'domain:WORK']);
  assert.deepEqual(viewChips(withWork, 'PERSONAL')[2].remove.domains, ['PERSONAL', 'EXTRAS']);
  assert.deepEqual(viewChips(onlyWork, 'PERSONAL')[0].remove.domains, ['PERSONAL', 'EXTRAS']);
  assert.deepEqual(viewChips({ ...base, domains: ['WORK'] }, 'WORK'), []);
  assert.deepEqual(viewChips(withWork), []); // without a session domain, nothing to compare to
});

test('purgeNoteChecked reports the hub reason for a 400 and keeps 403/409 distinct', async () => {
  const api = await import('../src/lib/vaultApi');
  const real = globalThis.fetch;
  const reply = (status: number, error?: string) => (async () => new Response(JSON.stringify(error ? { error } : {}), { status })) as typeof fetch;
  try {
    globalThis.fetch = reply(400, 'Session domain mismatch');
    assert.deepEqual(await api.purgeNoteChecked('n', 'WORK', 's'), { outcome: 'failed', error: 'Session domain mismatch' });
    globalThis.fetch = reply(404);
    assert.deepEqual(await api.purgeNoteChecked('n', 'WORK'), { outcome: 'failed', error: 'HTTP 404' });
    globalThis.fetch = reply(403);
    assert.equal(await api.purgeNoteChecked('n', 'WORK'), 'forbidden');
    globalThis.fetch = reply(409);
    assert.equal(await api.purgeNoteChecked('n', 'WORK'), 'skipped');
    globalThis.fetch = reply(200);
    assert.equal(await api.purgeNoteChecked('n', 'WORK'), 'purged');
  } finally {
    globalThis.fetch = real;
  }
});
