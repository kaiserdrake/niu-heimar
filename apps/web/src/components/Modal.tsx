import React, { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared dialog keyboard handling: Escape dismissal (deferring to open inner menus),
 * Tab focus trapping inside `containerRef`, and focus restoration on close/unmount.
 */
export function useDialogFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  active = true,
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;

    if (container && !container.contains(document.activeElement)) {
      const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable || container).focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Let an open dropdown menu inside the dialog take Escape first.
        if (container?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab' && container) {
        const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null
        );
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !container.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !container.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [active, containerRef]);
}

export interface ModalProps {
  onClose: () => void;
  labelledBy?: string;
  ariaLabel?: string;
  align?: 'center' | 'top' | 'lower';
  children: React.ReactNode;
}

/**
 * Accessible modal shell with role="dialog", aria-modal, Escape handling,
 * Tab focus trap, and focus restoration on unmount.
 */
export function Modal({
  onClose,
  labelledBy,
  ariaLabel,
  align = 'center',
  children,
}: ModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  useDialogFocusTrap(containerRef, onClose, true);

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-black/55 backdrop-blur-[1px] p-4 ${
        align === 'top' ? 'items-start pt-16 sm:pt-20'
          // Phones stay near the top so the on-screen keyboard does not cover the list.
          : align === 'lower' ? 'items-start pt-16 sm:pt-[calc(50vh_/_var(--niu-view-scale,1))]' : 'items-center'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={ariaLabel}
        tabIndex={-1}
        className="w-full flex justify-center outline-none"
      >
        {children}
      </div>
    </div>
  );
}
