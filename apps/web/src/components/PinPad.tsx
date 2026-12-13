import { Delete } from 'lucide-react';

export const PIN_LENGTH = 4;

export interface PinPadProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/** Applies one key press to a PIN buffer; returns null for keys the pad ignores. */
export function applyPinKey(value: string, key: string): string | null {
  if (/^\d$/.test(key)) return value.length < PIN_LENGTH ? value + key : value;
  if (key === 'Backspace') return value.slice(0, -1);
  return null;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'Backspace'];

/** Dots plus an on-screen number pad. Physical keys are handled by the owner (see setLockKeyHandler). */
export function PinPad({ value, onChange, disabled }: PinPadProps) {
  return (
    <div className="flex flex-col items-center gap-5">
      <div
        className="flex gap-3"
        role="status"
        aria-label={`${value.length} of ${PIN_LENGTH} digits entered`}
      >
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            className="w-3.5 h-3.5 rounded-full"
            style={{
              border: '1.5px solid var(--niu-text-secondary)',
              backgroundColor: i < value.length ? 'var(--niu-text-primary)' : 'transparent',
            }}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        {KEYS.map((key) =>
          key === '' ? (
            <span key="blank" />
          ) : (
            <button
              key={key}
              type="button"
              disabled={disabled}
              onClick={() => {
                const next = applyPinKey(value, key);
                if (next !== null) onChange(next);
              }}
              aria-label={key === 'Backspace' ? 'Delete last digit' : key}
              className="w-16 h-14 rounded-xl text-lg font-mono flex items-center justify-center select-none disabled:opacity-35"
              style={{
                backgroundColor: 'var(--niu-bg-elevated)',
                color: 'var(--niu-text-primary)',
                touchAction: 'manipulation',
              }}
            >
              {key === 'Backspace' ? <Delete className="w-5 h-5" /> : key}
            </button>
          )
        )}
      </div>
    </div>
  );
}
