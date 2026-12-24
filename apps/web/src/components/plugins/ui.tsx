import type { ReactNode } from 'react';
import type { DomainName } from '@9hub/plugin-sdk';
import type { ThemeTokens } from '../../theme';

export type Theme = { t: ThemeTokens };

export function Button({ t, color, children, onClick, disabled, type = 'button' }: Theme & {
  color?: string; children: ReactNode; onClick?(): void; disabled?: boolean; type?: 'button' | 'submit';
}) {
  return <button type={type} onClick={onClick} disabled={disabled}
    className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-40"
    style={{
      backgroundColor: color ?? t.bgElevated,
      color: color ? '#ffffff' : t.textPrimary,
      border: `1px solid ${color ?? t.border}`,
    }}>
    {children}
  </button>;
}

export function DomainButtons({ t, choices, selected, allowed, disabled, onToggle }: Theme & {
  choices: readonly DomainName[]; selected: readonly DomainName[]; allowed: readonly DomainName[];
  disabled?: boolean; onToggle(domain: DomainName): void;
}) {
  return <div className="flex flex-wrap items-center gap-1.5 text-xs">
    <span style={{ color: t.textMuted }}>Allowed domains</span>
    {choices.map(domain => {
      const active = selected.includes(domain);
      return <button key={domain} type="button" aria-pressed={active}
        disabled={disabled || !allowed.includes(domain)}
        onClick={() => onToggle(domain)}
        className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-40"
        style={{
          backgroundColor: active ? t.blue : t.bgMain,
          color: active ? '#ffffff' : t.textSecondary,
          border: `1px solid ${active ? t.blue : t.border}`,
        }}>
        {domain}
      </button>;
    })}
  </div>;
}

/** The separate WORK switch of an installed plugin. */
export function WorkSwitch({ t, checked, disabled, onChange }: Theme & {
  checked: boolean; disabled?: boolean; onChange(value: boolean): void;
}) {
  return <label className="flex items-start gap-2 text-xs">
    <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
    <span>
      Allow in WORK
      <span className="block" style={{ color: t.textSecondary }}>
        A separate choice. The plugin's network hosts are removed in WORK, which is not an airtight block.
      </span>
    </span>
  </label>;
}
