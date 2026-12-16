import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';

export interface ToastItem {
  id: string;
  message: string;
  kind?: 'info' | 'success' | 'warning' | 'error';
}

export function StatusToast({ message, t }: { message: string; t: ThemeTokens }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-1.5 rounded-full font-mono text-xs shadow-xl"
      style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.blue}`, color: t.cyan }}
    >
      ✦ {message}
    </div>
  );
}

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  positionClassName?: string;
  t: ThemeTokens;
}

export function ToastStack({
  toasts,
  onDismiss,
  positionClassName = 'fixed bottom-10 right-8',
  t,
}: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className={`${positionClassName} z-50 flex flex-col gap-2 max-w-sm w-[min(24rem,calc(100%-2rem))] pointer-events-none`}
    >
      {toasts.map((toast) => {
        const kind = toast.kind || 'info';
        const accent = kind === 'error' ? t.red : kind === 'success' ? t.green : kind === 'warning' ? t.yellow : t.cyan;
        const Icon = kind === 'error' || kind === 'warning' ? AlertCircle : kind === 'success' ? CheckCircle2 : Info;
        return (
          <div
            key={toast.id}
            role={kind === 'error' ? 'alert' : 'status'}
            aria-live={kind === 'error' ? 'assertive' : 'polite'}
            className="pointer-events-auto rounded-xl px-3.5 py-2.5 shadow-2xl flex items-start gap-2.5 font-mono text-xs"
            style={{
              backgroundColor: t.bgChrome,
              border: `1px solid ${accent}88`,
              color: t.textPrimary,
            }}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" style={{ color: accent }} />
            <span className="flex-1 min-w-0 break-words leading-relaxed">{toast.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="p-0.5 rounded niu-hover-surface shrink-0"
              style={{ color: t.textMuted }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
