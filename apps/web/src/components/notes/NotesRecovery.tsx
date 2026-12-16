import { useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { DomainName } from '../../types';
import type { ThemeTokens } from '../../theme';
import { confirmDeletes, dismissReturn, readSession, fetchRestorePreview, purgeNote, purgeNoteChecked, restoreNote, type NoteTree } from '../../lib/vaultApi';
import { confirmDeletesBody, deleteAgainBody, fileName, filterDeleted, isMenuKey, isPurgeable, purgeAllBody, purgeAllRun, purgeAllSummary, purgeBody, restoreBody, trashActions, trashLabel, trashRowLabels } from '../../lib/notesViewModel';
import type { ViewState } from '../../lib/notesView';
import type { AskConfirm } from '../../lib/useConfirm';
import { TerminalContextMenu } from '../TerminalContextMenu';

/**
 * Footer disclosure for deleted files, merged over the selected domains. LiveSync state lives
 * in the status bar (NotesSyncStatus). Closed on every entry (the owner holds
 * `open`), including when a returned file exists; the notice above it is the only prompt.
 */
export function NotesRecovery({ tree, domain, sessionId, view, open, onToggle, ask, onDone, notify, t }: {
  tree: Pick<NoteTree, 'pendingDeletes' | 'deleted'>;
  /** The active domain; each item's own domain is used for its actions. */
  domain: DomainName;
  /** Sent only for WORK items in a WORK session (the hub's domain guard); never from a PERSONAL/EXTRAS session. */
  sessionId?: string;
  /** The effective view: Trash follows its scope, type and status. Paused deletes ignore it. */
  view: ViewState;
  open: boolean;
  onToggle: () => void;
  ask: AskConfirm;
  /** Called after any recovery action settles, to reload the tree. */
  onDone: () => void;
  notify: (message: string, kind?: 'error' | 'success' | 'info') => void;
  t: ThemeTokens;
}) {
  const pending = tree.pendingDeletes ?? [];
  const mixedPending = new Set(pending.map((n) => n.sourceDomain ?? domain)).size > 1;
  const [showAll, setShowAll] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string; name: string; relPath: string; domain: DomainName; cameBack: boolean; isProposal: boolean } | null>(null);
  /** The row a keyboard-opened menu came from, so Escape or a chosen action hands focus back. */
  const origin = useRef<HTMLElement | null>(null);
  const { shown: deleted, hidden } = filterDeleted(tree.deleted ?? [], view, showAll);
  const hiddenCount = hidden.length;
  const narrowed = showAll || hiddenCount > 0;
  const sidFor = (d: DomainName) => readSession(d, sessionId, domain);
  const busy = useRef(false);
  const allDomains = new Set((tree.deleted ?? []).map((n) => n.domain ?? domain));
  const mixed = allDomains.size > 1;
  const run = (task: Promise<unknown>) => {
    void task.catch((err) => notify(String(err), 'error')).finally(onDone);
  };
  // Numbered over every tombstone, so a filter never renumbers a row.
  const labels = trashRowLabels(tree.deleted ?? []);
  const restore = async (id: string, name: string, d: DomainName) => {
    const sid = sidFor(d);
    try {
      const p = await fetchRestorePreview(id, d, sid);
      const ok = await ask({ ...restoreBody({ name, ...p }) });
      if (ok) run(restoreNote(id, sid, d));
    } catch (err) {
      notify(`Could not restore: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };
  const purge = async (n: { id: string; name: string; relPath: string; domain: DomainName; isProposal: boolean }) => {
    const ok = await ask(purgeBody({ name: n.name, domain: n.domain, relPath: n.relPath, isProposal: n.isProposal }));
    if (ok) {
      run(purgeNote(n.id, n.domain, sidFor(n.domain)).then((r) => r.trash === 'left'
        ? notify(`Permanently deleted ${n.name}. A copy was left in the vault trash because it could not be identified safely.`, 'info')
        : notify(`Permanently deleted ${n.name}`, 'success')));
    }
  };
  const purgeable = deleted.filter(isPurgeable);
  const purgeAll = async () => {
    if (busy.current || !purgeable.length) return;
    const items = purgeable.map((n) => ({ id: n.id, domain: n.domain ?? domain }));
    if (!(await ask(purgeAllBody(items)))) return;
    busy.current = true;
    try {
      const result = await purgeAllRun(items, (i) => purgeNoteChecked(i.id, i.domain, sidFor(i.domain)), deleted.length - purgeable.length);
      notify(purgeAllSummary(result), result.stopped || result.failed ? 'error' : 'success');
    } finally {
      busy.current = false;
      onDone();
    }
  };
  const Chevron = open ? ChevronDown : ChevronRight;
  const link = 'underline';
  return (
    <section aria-label="Trash" className="border-t mt-1" style={{ borderColor: t.borderSubtle }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full flex items-start gap-1 py-1 px-1.5 text-left uppercase text-[10px] font-semibold niu-hover-surface"
        style={{ color: t.textSecondary }}
      >
        <Chevron className="w-3 h-3 shrink-0 mt-px" aria-hidden />
        <span className="min-w-0 break-words">{trashLabel(deleted.length, showAll ? undefined : view, hiddenCount)}</span>
      </button>
      {open && (
        <div className="px-3 pb-2 text-xs space-y-1" style={{ color: t.textSecondary }}>
          {pending.length > 0 && (
            <div>
              <div className="font-semibold">Paused deletes ({pending.length})</div>
              {pending.map((n) => <div className="break-all" key={n.id}>{mixedPending ? `${n.sourceDomain ?? domain} · ` : ''}{n.relPath}</div>)}
              <button
                type="button"
                className={link}
                onClick={() => void ask({
                  ...confirmDeletesBody(pending.map((n) => (mixedPending ? `${n.sourceDomain ?? domain} · ${n.relPath}` : n.relPath))),
                  confirmLabel: 'Confirm deletes',
                }).then((ok) => {
                  if (!ok) return;
                  // The hub guards each domain on its own, so confirm per source domain.
                  const byDomain = new Map<DomainName, string[]>();
                  for (const n of pending) byDomain.set(n.sourceDomain ?? domain, [...(byDomain.get(n.sourceDomain ?? domain) ?? []), n.id]);
                  run(Promise.all([...byDomain].map(([d, ids]) => confirmDeletes(d, ids))));
                })}
              >
                Confirm deletes
              </button>
            </div>
          )}
          {deleted.length > 0 && (
            <div>
              <div className="font-semibold">Deleted notes ({deleted.length})</div>
              {deleted.map((n) => {
                const name = labels[n.id] ?? fileName(n.relPath);
                const nd = n.domain ?? domain;
                const target = { id: n.id, name, relPath: n.relPath, domain: nd, cameBack: !!n.cameBack, isProposal: !!n.isProposal };
                const openMenu = (el: HTMLElement, at?: { x: number; y: number }, keyboard = false) => {
                  const rect = el.getBoundingClientRect();
                  origin.current = keyboard ? el : null;
                  setMenu({ ...target, x: at?.x ?? rect.left + 24, y: at?.y ?? rect.bottom });
                };
                return (
                  <button
                    key={n.id}
                    type="button"
                    aria-haspopup="menu"
                    aria-label={`${name}${mixed ? `, ${nd}` : ''}${n.cameBack ? ' (came back)' : ''}. Actions`}
                    className="w-full flex items-center gap-1 py-0.5 pl-3 text-left rounded niu-hover-surface"
                    onClick={(e) => openMenu(e.currentTarget, undefined, e.detail === 0)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenu(e.currentTarget, { x: e.clientX, y: e.clientY });
                    }}
                    onKeyDown={(e) => {
                      if (!isMenuKey(e)) return;
                      e.preventDefault();
                      openMenu(e.currentTarget, undefined, true);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate" title={`${mixed ? `${nd} · ` : ''}${n.relPath}${n.cameBack ? ' (came back)' : ''}`}>{name}</span>
                    {n.cameBack && <span className="shrink-0 text-[10px]" style={{ color: t.textMuted }}>came back</span>}
                  </button>
                );
              })}
            </div>
          )}
          {narrowed && (
            <button type="button" className={link} aria-pressed={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Narrow to the current view' : `Show ${hiddenCount} hidden by filters`}
            </button>
          )}
          {!pending.length && !deleted.length && (
            <div style={{ color: t.textMuted }}>{hiddenCount ? 'Nothing deleted in this view.' : 'Nothing deleted.'}</div>
          )}
        </div>
      )}
      {menu && (
        <TerminalContextMenu
          x={menu.x}
          y={menu.y}
          ariaLabel={`Actions for ${menu.name}`}
          groups={[{
            id: 'trash',
            items: trashActions(menu.cameBack, purgeable.length).map((a) => ({
              id: a.id,
              label: a.label,
              accentColor: a.danger ? t.red : undefined,
              disabled: a.disabled,
              onSelect: () => {
                if (a.id === 'restore') void restore(menu.id, menu.name, menu.domain);
                else if (a.id === 'purge') void purge(menu);
                else if (a.id === 'purge-all') void purgeAll();
                else {
                  void ask({ ...deleteAgainBody(menu.relPath), confirmLabel: 'Delete again' })
                    .then((ok) => { if (ok) run(dismissReturn(menu.domain, menu.id)); });
                }
              },
            })),
          }]}
          onClose={() => {
            setMenu(null);
            const el = origin.current;
            origin.current = null;
            if (el?.isConnected) el.focus();
          }}
          bgElevated={t.bgElevated}
          border={t.border}
          borderSubtle={t.borderSubtle}
          textPrimary={t.textPrimary}
          textSecondary={t.textSecondary}
          textMuted={t.textMuted}
          accentBlue={t.blue}
        />
      )}
    </section>
  );
}
