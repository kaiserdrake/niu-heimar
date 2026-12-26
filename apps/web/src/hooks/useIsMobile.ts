import { useEffect, useRef, useState } from 'react';

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

/**
 * Tracks whether the viewport width is strictly below `breakpointPx` (default 768px)
 * using `window.matchMedia`.
 */
export function useIsMobile(breakpointPx = 768): boolean {
  // The second clause keeps a phone in landscape (wide but short, touch) on the read-only mobile layout.
  const query = `(max-width: ${Math.max(0, breakpointPx - 1)}px), (pointer: coarse) and (max-height: 500px)`;

  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(query);
    setIsMobile(mql.matches);

    const onChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    // Fallback for older Safari
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [query]);

  return isMobile;
}

export function useMobileViewportHeight(): number | null {
  const isMobile = useIsMobile();
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const viewport = isMobile ? window.visualViewport : null;
    if (!viewport) {
      setHeight(null);
      return;
    }

    const update = () => setHeight(viewport.height);
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [isMobile]);

  return isMobile ? height : null;
}

/**
 * Detects when an on-screen virtual keyboard significantly shrinks `window.visualViewport`,
 * allowing mobile chrome (such as the bottom navigation bar) to hide while typing.
 */
export function useVirtualKeyboardOpen(thresholdPx = 140): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const baselineHeightRef = useRef<number>(0);
  const lastWidthRef = useRef<number>(0);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) {
      return;
    }

    const vv = window.visualViewport;
    baselineHeightRef.current = Math.max(window.innerHeight, vv.height);
    lastWidthRef.current = vv.width;

    const evaluate = () => {
      const currentWidth = vv.width;
      const currentHeight = vv.height;
      const innerHeight = window.innerHeight;

      // Reset baseline on orientation change or significant width change.
      if (Math.abs(currentWidth - lastWidthRef.current) > 40) {
        lastWidthRef.current = currentWidth;
        baselineHeightRef.current = Math.max(innerHeight, currentHeight);
      } else if (currentHeight > baselineHeightRef.current) {
        baselineHeightRef.current = currentHeight;
      }

      const layoutDiff = innerHeight - currentHeight;
      const baselineDiff = baselineHeightRef.current - currentHeight;
      const shrink = Math.max(layoutDiff, baselineDiff);
      const editableFocused = isEditableElementFocused();

      const open = shrink >= thresholdPx && (editableFocused || layoutDiff >= thresholdPx);
      setKeyboardOpen(open);
    };

    let focusTimer: number | null = null;
    const scheduleEvaluate = () => {
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(evaluate, 60);
    };

    vv.addEventListener('resize', evaluate);
    window.addEventListener('resize', evaluate);
    window.addEventListener('focusin', scheduleEvaluate);
    window.addEventListener('focusout', scheduleEvaluate);

    evaluate();

    return () => {
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      vv.removeEventListener('resize', evaluate);
      window.removeEventListener('resize', evaluate);
      window.removeEventListener('focusin', scheduleEvaluate);
      window.removeEventListener('focusout', scheduleEvaluate);
    };
  }, [thresholdPx]);

  return keyboardOpen;
}
