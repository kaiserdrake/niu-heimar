import type React from 'react';
import type { ThemeTokens } from '../theme';
import { Modal } from './Modal';

/** Themed replacement for window.confirm. Put the safe action first: it gets the initial focus. */
export function ConfirmDialog({
  title,
  actions,
  onClose,
  children,
  t,
}: {
  title: string;
  actions: Array<{ label: string; onClick: () => void; color?: string }>;
  onClose: () => void;
  children: React.ReactNode;
  t: ThemeTokens;
}) {
  return (
    <Modal onClose={onClose} ariaLabel={title}>
      <div
        className="w-full max-w-sm rounded-2xl p-4 space-y-3 text-xs font-mono shadow-2xl"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
      >
        <div className="text-[13px] font-semibold break-all" style={{ color: t.textPrimary }}>
          {title}
        </div>
        {children}
        <div className="flex justify-end gap-2">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className="px-3 py-1.5 rounded-lg font-semibold"
              style={{
                backgroundColor: a.color ? `${a.color}22` : t.bgElevated,
                color: a.color ?? t.textPrimary,
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
