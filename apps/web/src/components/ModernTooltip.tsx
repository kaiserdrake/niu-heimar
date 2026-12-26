import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ThemeTokens } from '../theme';

export interface TooltipAnchor {
  x: number;
  top: number;
  bottom: number;
}

/**
 * Portal-rendered, viewport-clamped tooltip styled with 9hub ThemeTokens.
 * Never clipped by overflow-hidden / scrollable card containers.
 */
export function TooltipPopover({
  anchor,
  t,
  id,
  children,
}: {
  anchor: TooltipAnchor;
  t: ThemeTokens;
  id?: string;
  children: ReactNode;
}) {
  const tipRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'top' | 'bottom' } | null>(null);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const vw = window.innerWidth / zoom;
    const vh = window.innerHeight / zoom;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const ax = anchor.x / zoom;
    const atop = anchor.top / zoom;
    const abottom = anchor.bottom / zoom;
    const gap = 8;
    const pad = 8;

    const fitsTop = atop - gap - height >= pad;
    const placement: 'top' | 'bottom' = fitsTop || vh - abottom - gap < height ? 'top' : 'bottom';
    const rawTop = placement === 'top' ? atop - gap : abottom + gap;
    const clampedTop =
      placement === 'top'
        ? Math.max(pad + height, Math.min(vh - pad, rawTop))
        : Math.max(pad, Math.min(vh - pad - height, rawTop));
    const left = Math.max(pad, Math.min(vw - width - pad, ax - width / 2));

    setPos(prev =>
      prev && prev.left === left && prev.top === clampedTop && prev.placement === placement
        ? prev
        : { left, top: clampedTop, placement },
    );
  }, [anchor.x, anchor.top, anchor.bottom]);

  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const fallbackLeft = Math.max(8, anchor.x / zoom);
  const fallbackTop = anchor.top / zoom - 8;

  return createPortal(
    <div
      ref={tipRef}
      id={id}
      role="tooltip"
      className="fixed z-[100] pointer-events-none px-2.5 py-2 rounded-lg text-[11px] leading-snug w-max max-w-[280px] shadow-lg"
      style={{
        left: pos ? pos.left : fallbackLeft,
        top: pos ? pos.top : fallbackTop,
        transform: (pos ? pos.placement : 'top') === 'top' ? 'translateY(-100%)' : undefined,
        visibility: pos ? 'visible' : 'hidden',
        backgroundColor: t.bgElevated,
        color: t.textPrimary,
        border: `1px solid ${t.border}`,
        backdropFilter: 'blur(8px)',
        boxShadow: t.isLight
          ? '0 8px 24px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.08)'
          : '0 8px 24px rgba(0, 0, 0, 0.42), 0 2px 6px rgba(0, 0, 0, 0.24)',
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

interface TooltipState {
  text: string;
  anchorX: number;
  y: number;
  placement: 'top' | 'bottom';
  side: 'right' | 'left';
}

/**
 * Replaces native browser `title="..."` tooltips with a modern borderless dark-gray rounded tooltip
 * positioned to the right of the pointer on the left side of the viewport and to the left of the
 * pointer when near the right edge so it never wraps narrowly.
 */
export function ModernTooltip() {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [clampedPos, setClampedPos] = useState<{ left?: number; right?: number } | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let activeEl: HTMLElement | null = null;
    let showTimer: number | null = null;
    let lastPointer = { x: 0, y: 0 };

    const clearTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };

    const hide = () => {
      clearTimer();
      activeEl = null;
      setTip(null);
      setClampedPos(null);
    };

    const resolveTarget = (raw: EventTarget | null): HTMLElement | null => {
      if (!(raw instanceof Element)) return null;
      const found = raw.closest<HTMLElement>('[title], [data-tooltip]');
      if (!found) return null;
      const nativeTitle = found.getAttribute('title');
      if (nativeTitle && nativeTitle.trim()) {
        const trimmed = nativeTitle.trim();
        found.setAttribute('data-tooltip', trimmed);
        if (
          !found.getAttribute('aria-label') &&
          !found.getAttribute('aria-labelledby') &&
          !found.textContent?.trim()
        ) {
          found.setAttribute('aria-label', trimmed);
        }
        found.removeAttribute('title');
      }
      const text = found.getAttribute('data-tooltip')?.trim();
      return text ? found : null;
    };

    const showFor = (el: HTMLElement, delayMs: number, usePointer: boolean) => {
      const text = el.getAttribute('data-tooltip')?.trim();
      if (!text) return;
      clearTimer();
      activeEl = el;
      const computeAndShow = () => {
        if (activeEl !== el || !document.contains(el)) return;
        const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
        const vw = window.innerWidth / zoom;
        const rect = el.getBoundingClientRect();
        const preferTop = rect.top / zoom > 48;
        const anchorX =
          usePointer && lastPointer.x > 0
            ? lastPointer.x / zoom
            : (rect.left + rect.width / 2) / zoom;
        // Show to the left of the cursor when on the right side of the viewport (or < 320px from right edge)
        const side: 'right' | 'left' = vw - anchorX < 320 || anchorX > vw * 0.65 ? 'left' : 'right';
        const y = preferTop ? rect.top / zoom - 8 : rect.bottom / zoom + 8;
        setClampedPos(null);
        setTip({ text, anchorX, y, placement: preferTop ? 'top' : 'bottom', side });
      };
      if (delayMs <= 0) {
        computeAndShow();
      } else {
        showTimer = window.setTimeout(computeAndShow, delayMs);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      lastPointer = { x: e.clientX, y: e.clientY };
    };

    const onPointerOver = (e: PointerEvent) => {
      lastPointer = { x: e.clientX, y: e.clientY };
      const el = resolveTarget(e.target);
      if (!el) {
        if (activeEl) hide();
        return;
      }
      if (el === activeEl) return;
      showFor(el, 220, true);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (!activeEl) return;
      const next = resolveTarget(e.relatedTarget);
      if (next !== activeEl) hide();
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = resolveTarget(e.target);
      if (el) showFor(el, 300, false);
    };

    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('keydown', hide, true);

    return () => {
      clearTimer();
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', hide, true);
    };
  }, []);

  // Clamp within viewport after measuring natural tooltip width.
  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    const vw = window.innerWidth / zoom;
    const width = tipRef.current.offsetWidth;
    if (tip.side === 'left') {
      const rightEdge = Math.max(8, vw - (tip.anchorX - 10));
      const maxRight = Math.max(8, vw - width - 8);
      if (rightEdge > maxRight) {
        setClampedPos({ right: maxRight });
      }
    } else {
      const leftEdge = Math.max(8, tip.anchorX + 10);
      const maxLeft = Math.max(8, vw - width - 8);
      if (leftEdge > maxLeft) {
        setClampedPos({ left: maxLeft });
      }
    }
  }, [tip]);

  if (!tip) return null;

  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const vw = window.innerWidth / zoom;
  const horizontalStyle =
    clampedPos ??
    (tip.side === 'left'
      ? { right: Math.max(8, vw - (tip.anchorX - 10)) }
      : { left: Math.max(8, tip.anchorX + 10) });

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className="fixed z-[100] pointer-events-none px-2.5 py-1.5 rounded-lg text-[11px] leading-snug w-max max-w-[300px] whitespace-pre-line break-words shadow-lg"
      style={{
        ...horizontalStyle,
        top: tip.y,
        transform: tip.placement === 'top' ? 'translateY(-100%)' : undefined,
        backgroundColor: 'var(--niu-bg-elevated)',
        color: 'var(--niu-text-primary)',
        border: '1px solid var(--niu-border)',
        backdropFilter: 'blur(8px)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.24), 0 2px 6px rgba(0, 0, 0, 0.12)',
      }}
    >
      {tip.text}
    </div>
  );
}
