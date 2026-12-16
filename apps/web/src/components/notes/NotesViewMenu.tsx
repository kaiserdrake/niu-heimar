import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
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

/**
 * Active = blue-tinted with a blue border and primary text; inactive = bgMain with a border. White text on
 * the solid blue token measured 2.4:1 on the dark themes, so the state is carried by tint, border and weight.
 */
const pill = (t: ThemeTokens, active: boolean) => ({
  backgroundColor: active ? `${t.blue}26` : t.bgMain,
  color: active ? t.textPrimary : t.textSecondary,
  border: `1px solid ${active ? t.blue : t.border}`,
  fontWeight: active ? 700 : undefined,
});

const PILL = 'px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors';

function RadioPill({ t, name, label, checked, disabled, hint, onChange }: {
  t: ThemeTokens; name: string; label: string; checked: boolean; disabled?: boolean; hint?: string; onChange: () => void;
}) {
  return (
    <label
      className={`${PILL} cursor-pointer focus-within:ring-2 ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
      style={{ ...pill(t, checked), ['--tw-ring-color' as string]: t.blue }}
      title={hint}
    >
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {label}
    </label>
  );
}

function Group({ t, label, children, note }: { t: ThemeTokens; label: string; children: React.ReactNode; note?: string }) {
  return (
    <div role="group" aria-label={label} className="space-y-1">
      <div className="text-[10px] uppercase font-semibold" style={{ color: t.textSecondary }}>{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
      {note && <div className="text-[10.5px]" style={{ color: t.textSecondary }}>{note}</div>}
    </div>
  );
}

/**
 * The "View" trigger and its popover. The popover anchors to the nearest positioned ancestor
 * (the toolbar), so it always spans the panel width, and scrolls on its own when space is tight.
 */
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
  const popRef = useRef<HTMLDivElement | null>(null);
  const [maxHeight, setMaxHeight] = useState<number | null>(null);

  // Bound the popover to the viewport. The app zooms the document root (View Scale): rects are in zoomed
  // pixels while this element's CSS pixels are not, so divide by the same factor other popovers use.
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const el = popRef.current;
      if (!el) return;
      const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
      const room = window.innerHeight / zoom - el.getBoundingClientRect().top / zoom - 8;
      setMaxHeight(Math.max(160, Math.min(480, Math.floor(room))));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);

  // Move focus to the checked scope on open; a closed popover hands focus back to the trigger.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) popRef.current?.querySelector<HTMLInputElement>('input[name$="-scope"]:checked')?.focus();
    else if (wasOpen.current && popRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open, triggerRef]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as Node;
      if (!popRef.current?.contains(el) && !triggerRef.current?.contains(el)) onOpenChange(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onOpenChange, triggerRef]);

  const close = () => {
    onOpenChange(false);
    triggerRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    // Keep Tab inside the dialog.
    const items = [...(popRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? [])]
      .filter((el) => !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked && popRef.current?.querySelector(`input[name="${el.name}"]:checked`)));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const popId = `${id}-view`;
  return (
    <div className="shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-label="View filters"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        title="View filters (Alt+A)"
        className={`flex items-center gap-1 rounded-lg text-[11px] font-medium niu-hover-surface ${narrow ? 'p-1.5' : 'px-2 py-1.5'}`}
        style={{ color: t.textSecondary, border: `1px solid ${open ? t.blue : t.border}` }}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        {!narrow && <span>View</span>}
      </button>
      {open && (
        <div
          ref={popRef}
          id={popId}
          role="dialog"
          aria-label="View filters"
          onKeyDown={onKeyDown}
          className="absolute left-2 right-2 top-full mt-1 z-50 rounded-lg shadow-2xl p-3 space-y-3 overflow-y-auto text-xs"
          style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, maxHeight: maxHeight ?? 480, overscrollBehavior: 'contain' }}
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
          <Group t={t} label="Domain" note="At least one domain stays selected. Unsorted notes come with PERSONAL and EXTRAS.">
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
          <div className="flex items-center justify-between gap-2 pt-1" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
            <button type="button" onClick={onShowEverything} className="underline text-[11px] pt-1.5" style={{ color: t.textSecondary }}>
              Show everything
            </button>
            <button
              type="button" onClick={close} className="px-3 py-1.5 mt-1.5 rounded-lg text-[11px] font-semibold"
              style={{ backgroundColor: t.blue, color: t.bgPty }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
