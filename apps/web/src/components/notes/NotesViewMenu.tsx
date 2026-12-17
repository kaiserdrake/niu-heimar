import { useId } from 'react';
import { SidebarViewMenu, RadioPill, FilterGroup as Group, PILL, pill } from '../SidebarViewMenu';
import type { ThemeTokens } from '../../theme';
import type { DomainName } from '../../types';
import { VIEW_STATUSES, type NoteGroup, type NoteScope, type NoteType, type ViewState } from '../../lib/notesView';
import {
  GROUP_LABEL,
  toggleDomain,
  setType,
  STATUS_VIEW_LABEL,
  toggleStatus,
  TYPE_LABEL,
  type DomainOption,
  type ScopeOption,
} from '../../lib/notesViewModel';

export function NotesViewMenu({
  t, view, scopes, domainOptions, active, narrow, open, onOpenChange, triggerRef, onChange, onShowEverything,
}: {
  t: ThemeTokens;
  /** The effective view (a saved scope the context cannot honour is already substituted). */
  view: ViewState;
  scopes: ScopeOption[];
  domainOptions: DomainOption[];
  /** The session's domain, which decides what may be selected. */
  active: DomainName;
  /** Collapse the trigger to a sliders icon. */
  narrow: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: React.MutableRefObject<HTMLButtonElement | null>;
  onChange: (next: ViewState) => void;
  onShowEverything: () => void;
}) {
  const id = useId();
  return (
    <SidebarViewMenu
      {...{ t, narrow, open, onOpenChange, triggerRef }}
      footer={
        <button type="button" onClick={onShowEverything} className="mr-auto underline text-[11px] pt-1.5" style={{ color: t.textSecondary }}>
          Show everything
        </button>
      }
    >
      <Group t={t} label="Show">
        {scopes.map((s) => (
          <RadioPill
            key={s.id} t={t} name={`${id}-scope`} label={`${s.label} ${s.count}`}
            checked={view.scope === s.id} disabled={!!s.disabled} hint={s.disabled ?? undefined}
            onChange={() => onChange({ ...view, scope: s.id as NoteScope })}
          />
        ))}
      </Group>
      {scopes.filter((s) => s.disabled).map((s) => (
        <div key={s.id} className="text-[10.5px] -mt-1.5" style={{ color: t.textSecondary }}>{s.label}: {s.disabled}.</div>
      ))}
      <Group t={t} label="Type">
        {(['both', 'notes', 'proposals'] as NoteType[]).map((type) => (
          <RadioPill
            key={type} t={t} name={`${id}-type`} label={TYPE_LABEL[type]}
            checked={view.type === type} onChange={() => onChange(setType(view, type))}
          />
        ))}
      </Group>
      <Group t={t} label="Status" note="Choosing a status shows proposals only.">
        {VIEW_STATUSES.map((status) => {
          const on = view.statuses.includes(status);
          return (
            <button
              key={status} type="button" aria-pressed={on} className={PILL} style={pill(t, on)}
              onClick={() => onChange(toggleStatus(view, status))}
            >
              {STATUS_VIEW_LABEL[status]}
            </button>
          );
        })}
      </Group>
      <Group t={t} label="Domain" note="At least one domain stays selected. Unsorted notes come with PERSONAL and EXTRAS. In WORK sessions, PERSONAL and EXTRAS show only their Wiki.">
        {domainOptions.map((d) => (
          <button
            key={d.id} type="button" aria-pressed={d.selected} disabled={!!d.disabled} title={d.disabled ?? undefined}
            className={`${PILL} ${d.disabled ? 'opacity-40 cursor-not-allowed' : ''}`} style={pill(t, d.selected)}
            onClick={() => onChange(toggleDomain(view, d.id, active))}
          >
            {d.id}
          </button>
        ))}
      </Group>
      {domainOptions.filter((d) => d.disabled).length > 0 && (
        <div className="text-[10.5px] -mt-1.5" style={{ color: t.textSecondary }}>
          {domainOptions.filter((d) => d.disabled).map((d) => d.id).join(', ')}: {domainOptions.find((d) => d.disabled)!.disabled}.
        </div>
      )}
      <Group t={t} label="Layout">
        {(['folder', 'recent'] as NoteGroup[]).map((group) => (
          <RadioPill
            key={group} t={t} name={`${id}-group`} label={GROUP_LABEL[group]}
            checked={view.group === group} onChange={() => onChange({ ...view, group })}
          />
        ))}
      </Group>
    </SidebarViewMenu>
  );
}
