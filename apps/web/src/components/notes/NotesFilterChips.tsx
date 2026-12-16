import { useRef } from 'react';
import { X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { DomainName } from '../../types';
import type { ViewState } from '../../lib/notesView';
import { viewChips } from '../../lib/notesViewModel';

/**
 * The scope above the first result: a plain "All" label when nothing narrows the list, otherwise one
 * removable chip per constraint. Removing a chip moves focus to the next chip, else to the View button.
 */
export function NotesFilterChips({ t, view, domain, onChange, triggerRef }: {
  t: ThemeTokens;
  /** The effective view. */
  view: ViewState;
  /** The session's domain: chips show only when the domain selection differs from its default. */
  domain: DomainName;
  onChange: (next: ViewState) => void;
  triggerRef: React.MutableRefObject<HTMLButtonElement | null>;
}) {
  const chips = viewChips(view, domain);
  const rowRef = useRef<HTMLDivElement | null>(null);

  const remove = (index: number, next: ViewState) => {
    onChange(next);
    // Focus lands on whatever chip now occupies this slot once React has re-rendered.
    window.setTimeout(() => {
      const left = rowRef.current?.querySelectorAll<HTMLElement>('[data-chip]');
      (left && left.length ? left[Math.min(index, left.length - 1)] : triggerRef.current)?.focus();
    }, 0);
  };

  return (
    <div ref={rowRef} className="flex items-center gap-1 flex-wrap text-[10.5px]" aria-label="Active filters" role="group">
      {chips.length === 0 && (
        <span className="px-1 py-0.5 font-medium" style={{ color: t.textSecondary }}>All</span>
      )}
      {chips.map((chip, index) => (
        <button
          key={chip.id}
          type="button"
          data-chip
          onClick={() => remove(index, chip.remove)}
          aria-label={`Remove filter: ${chip.label}`}
          className="flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-md font-medium"
          style={{ backgroundColor: t.bgElevated, color: t.textPrimary, border: `1px solid ${t.border}` }}
        >
          {chip.label}
          <X className="w-2.5 h-2.5" aria-hidden />
        </button>
      ))}
      <span className="ml-auto font-mono text-[10px]" style={{ color: t.textSecondary }}>{view.domains.join(' + ')}</span>
    </div>
  );
}
